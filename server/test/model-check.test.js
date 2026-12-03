process.env.FAMILY_AGENT_NO_LISTEN = "1";

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

const { app } = await import("../src/index.js");

function listen(application) {
  return new Promise((resolve) => {
    const server = http.createServer(application);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

test("/api/check-model distinguishes 200, 404, 429, 503 and 401/403 for Gemini", async (t) => {
  const server = await listen(app);
  t.after(() => server.close());

  const { port } = server.address();
  const realFetch = globalThis.fetch;
  let nextStatus = 200;
  let nextBody = "{}";

  globalThis.fetch = async (url) => {
    assert.ok(String(url).includes(":generateContent"));
    return new Response(nextBody, {
      status: nextStatus,
      headers: { "content-type": "application/json" },
    });
  };

  const probe = async (model) => {
    const response = await realFetch(`http://127.0.0.1:${port}/api/check-model`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        apiKey: "AQ.test_placeholder_key",
        model,
      }),
    });
    return response.json();
  };

  try {
    nextStatus = 200;
    nextBody = JSON.stringify({ candidates: [] });
    assert.deepEqual(await probe("gemini-4-hydrogen"), { ok: true, provider: "gemini" });

    nextStatus = 404;
    nextBody = "no longer available to new users";
    const retired = await probe("gemini-2.5-flash");
    assert.equal(retired.ok, false);
    assert.equal(retired.status, 404);
    assert.equal(retired.unavailable, true);
    assert.equal(Boolean(retired.invalidKey), false);

    nextStatus = 503;
    nextBody = "Service Unavailable";
    const overloaded = await probe("gemini-4-hydrogen");
    assert.equal(overloaded.ok, false);
    assert.equal(overloaded.status, 503);
    assert.equal(overloaded.overloaded, true);
    assert.equal(Boolean(overloaded.unavailable), false);
    assert.equal(Boolean(overloaded.invalidKey), false);

    nextStatus = 429;
    nextBody = "Quota exceeded";
    const limited = await probe("gemini-4-hydrogen");
    assert.equal(limited.ok, false);
    assert.equal(limited.status, 429);
    assert.equal(limited.rateLimited, true);
    assert.equal(Boolean(limited.invalidKey), false);

    nextStatus = 403;
    nextBody = "Forbidden";
    const forbidden = await probe("gemini-4-hydrogen");
    assert.equal(forbidden.ok, false);
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.invalidKey, true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("/api/verify-api for Gemini preserves 429/503 distinction and accepts AQ. placeholder keys", async (t) => {
  const server = await listen(app);
  t.after(() => server.close());

  const { port } = server.address();
  const realFetch = globalThis.fetch;
  let nextStatus = 200;
  let nextBody = JSON.stringify({
    models: [
      { name: "models/gemini-4-hydrogen", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] },
    ],
  });

  globalThis.fetch = async (url) => {
    assert.ok(String(url).includes("/models?key=AQ.test_placeholder_key"));
    return new Response(nextBody, {
      status: nextStatus,
      headers: { "content-type": "application/json" },
    });
  };

  const verify = async () => {
    const response = await realFetch(`http://127.0.0.1:${port}/api/verify-api`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        apiKey: "AQ.test_placeholder_key",
      }),
    });
    return response.json();
  };

  try {
    const ok = await verify();
    assert.equal(ok.ok, true);
    assert.equal(ok.provider, "Google Gemini");
    assert.deepEqual(ok.models, ["gemini-3.8-flash", "gemini-4-hydrogen"]);

    nextStatus = 503;
    nextBody = "{}";
    const busy = await verify();
    assert.equal(busy.ok, false);
    assert.equal(busy.status, 503);
    assert.match(busy.error, /503/);

    nextStatus = 429;
    const quota = await verify();
    assert.equal(quota.ok, false);
    assert.equal(quota.status, 429);
    assert.match(quota.error, /429/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
