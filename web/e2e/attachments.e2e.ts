import { expect, test } from "@playwright/test";

/** A tiny valid PNG so the browser can decode it without a fixture file. */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function openComposer(page: import("@playwright/test").Page) {
  await page.goto("/");
  const composer = page.locator("textarea").first();
  await expect(composer).toBeVisible();
  return composer;
}

test("the composer accepts eight files and reports the ninth instead of dropping it", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await openComposer(page);

  // Uploads go through the real endpoint so the counter reflects stored files.
  await page.route("**/api/upload", async (route) => {
    const body = route.request().postDataJSON() as { name: string };
    await route.fulfill({
      json: {
        name: body.name,
        size: PNG_1X1.length,
        path: `C:\\uploads\\${body.name}`,
        url: "/api/uploads/x.png",
      },
    });
  });

  const input = page.locator('input[type="file"]');
  const files = Array.from({ length: 8 }, (_, index) => ({
    name: `drawing-${index + 1}.png`,
    mimeType: "image/png",
    buffer: PNG_1X1,
  }));
  await input.setInputFiles(files);

  const list = page.getByTestId("attachments-list");
  await expect(list).toBeVisible();
  await expect(list.locator(".attachment-chip")).toHaveCount(8);
  await expect(page.getByTestId("attachments-count")).toContainText("/8");

  // The attach button is disabled at the cap: the ninth file cannot even be picked.
  await expect(page.locator(".attach")).toBeDisabled();

  // Programmatic paste of a ninth image is refused with a visible message.
  await page.evaluate(async (bytes) => {
    const data = new Uint8Array(bytes);
    const file = new File([data], "extra.png", { type: "image/png" });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const textarea = document.querySelector("textarea") as HTMLTextAreaElement;
    textarea.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
    );
  }, Array.from(PNG_1X1));

  await expect(page.locator(".msg-agent.msg-warn, .msg-agent.msg-error").last()).toContainText(
    "tối đa 8 tệp",
  );
  await expect(list.locator(".attachment-chip")).toHaveCount(8);
});
