import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MAX_CHAT_ATTACHMENTS } from "@family/spec-core";

import { commandCodeTurnBudget } from "../src/agents.js";
import { normalizeAttachments } from "../src/attachments.js";
import { designRequest, uploadRequest } from "../src/schemas.js";

test("one message accepts eight files and no more", () => {
  assert.equal(MAX_CHAT_ATTACHMENTS, 8);

  const files = Array.from({ length: 9 }, (_, index) => ({
    path: path.join(os.tmpdir(), `file-${index}.png`),
  }));
  assert.equal(
    designRequest.safeParse({ prompt: "x", attachments: files.slice(0, 8) }).success,
    true,
  );
  assert.equal(designRequest.safeParse({ prompt: "x", attachments: files }).success, false);

  // Uploads stay the single-file endpoint; the cap lives on the message, not a file.
  assert.equal(uploadRequest.safeParse({ name: "a.png", data: "AA==" }).success, true);
});

test("the Command Code turn budget grows with the attachment count", () => {
  assert.equal(commandCodeTurnBudget({}), 2);
  assert.equal(commandCodeTurnBudget({ attachmentCount: 1 }), 3);
  assert.equal(commandCodeTurnBudget({ attachmentCount: 3 }), 5);
  // Eight images still leave a turn for the answer.
  assert.equal(commandCodeTurnBudget({ attachmentCount: MAX_CHAT_ATTACHMENTS }), 10);
  // A retry after MAX_TURNS adds one more turn, and the cap keeps it sane.
  assert.equal(commandCodeTurnBudget({ attachmentCount: 2, extraTurns: 1 }), 5);
  assert.equal(commandCodeTurnBudget({ attachmentCount: 40, extraTurns: 5 }), 16);
  assert.equal(commandCodeTurnBudget({ attachmentCount: -3 }), 2);
});

test("normalizeAttachments keeps every file the web sent", () => {
  // The endpoint drops paths outside the upload root; the old `.slice(0, 4)` is what
  // this guards, so all eight files of one message must survive.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "attach-limit-"));
  const names = Array.from({ length: MAX_CHAT_ATTACHMENTS }, (_, index) => `${index}-doc.pdf`);
  for (const name of names) fs.writeFileSync(path.join(root, name), "x");

  try {
    const kept = normalizeAttachments(
      names.map((name) => ({ path: path.join(root, name) })),
      root,
    );
    assert.equal(kept.length, MAX_CHAT_ATTACHMENTS);
    assert.deepEqual(
      kept.map((entry) => entry.name),
      names.map((name) => name.replace(/^\d+-/, "")),
    );

    // A path outside the uploads root is still dropped rather than read.
    const outside = path.join(os.tmpdir(), "not-an-upload.png");
    fs.writeFileSync(outside, "x");
    assert.equal(normalizeAttachments([{ path: outside }], root).length, 0);
    fs.rmSync(outside, { force: true });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
