import { expect, test } from "@playwright/test";

test("the studio shell loads and the API is alive", async ({ page, request }) => {
  const ping = await request.get("/api/ping");
  expect(ping.ok()).toBeTruthy();
  expect((await ping.json()).ok).toBe(true);

  await page.goto("/");

  // The chat composer and the Three.js canvas are the two things a user needs
  // before any agent run can start.
  await expect(page.locator("textarea").first()).toBeVisible();
  await expect(page.locator("canvas").first()).toBeVisible();
});

test("an empty brief is rejected by the API validation", async ({ request }) => {
  const response = await request.post("/api/design", { data: {} });
  expect(response.status()).toBe(400);
  expect((await response.json()).error).toBe("Hãy mô tả thiết bị bạn cần dựng.");
});

test("Custom API panel recognises AQ. Gemini key, probes models via /api/check-model, falls back on 404, and surfaces 503/429/404", async ({
  page,
}) => {
  await page.route("**/api/verify-api", async (route) => {
    const body = route.request().postDataJSON() as { apiKey?: string; baseUrl?: string };
    expect(body.apiKey).toBe("AQ.test_placeholder_key");
    expect(body.baseUrl).toBe("https://generativelanguage.googleapis.com/v1beta");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        provider: "Google Gemini",
        models: [
          "gemini-4-hydrogen",
          "gemini-3.8-flash",
          "gemini-3.8-flash-lite",
          "gemini-3.8-pro",
          "gemini-2.5-flash",
        ],
      }),
    });
  });

  await page.route("**/api/check-model", async (route) => {
    const body = route.request().postDataJSON() as { model?: string };
    if (body.model === "gemini-4-hydrogen" || body.model === "gemini-2.5-flash") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, status: 404, unavailable: true }),
      });
      return;
    }
    if (body.model === "gemini-3.8-flash") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, provider: "gemini" }),
      });
      return;
    }
    if (body.model === "gemini-3.8-flash-lite") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, status: 503, overloaded: true }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, status: 429, rateLimited: true }),
    });
  });

  await page.goto("/");

  // The header button disappears as soon as the panel opens, and the panel can also open
  // by itself while the studio is still loading. Wait for either, click only if the
  // button is still there, and let the panel assertion decide.
  const panel = page.getByTestId("api-panel");
  const openButton = page.locator(".model-api-button");
  await expect(openButton.or(panel)).toBeVisible();
  if (await openButton.isVisible()) {
    await openButton.click({ timeout: 5_000 }).catch(() => {});
  }
  await expect(panel).toBeVisible();
  await panel.getByLabel("API key").fill("AQ.test_placeholder_key");

  // 404 on gemini-4-hydrogen falls back to gemini-3.8-flash and connects cleanly.
  await expect(panel).toContainText("Đã kết nối · Google Gemini · 5 model");
  const select = panel.locator("select.api-panel-model");
  await expect(select).toHaveValue("gemini-3.8-flash");

  await select.selectOption("gemini-3.8-flash-lite");
  await expect(panel.locator(".api-panel-status.error")).toContainText("503");
  await expect(panel.locator(".api-panel-status.error")).not.toContainText("Key không đúng");
  await expect(select.locator('option[value="gemini-3.8-flash-lite"]')).not.toHaveCount(0);

  await select.selectOption("gemini-3.8-pro");
  await expect(panel.locator(".api-panel-status.error")).toContainText("429");
  await expect(panel.locator(".api-panel-status.error")).not.toContainText("Key không đúng");
  await expect(select.locator('option[value="gemini-3.8-pro"]')).not.toHaveCount(0);

  await select.selectOption("gemini-2.5-flash");
  await expect(panel.locator(".api-panel-status.error")).toContainText("404");
  await expect(select.locator('option[value="gemini-2.5-flash"]')).not.toHaveCount(0);
});
