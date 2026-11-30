import { describe, expect, it } from "vitest";
import { IMAGE_MAX_EDGE, isResizableImage, shrinkImageForUpload } from "./image-resize";

function file(type: string, bytes: number, name = "x"): File {
  const size = Math.max(1, Math.round(bytes));
  return new File([new Uint8Array(size)], name, { type });
}

describe("attachment limits", () => {
  it("resizes only raster images that are worth re-encoding", () => {
    expect(isResizableImage(file("image/jpeg", 10))).toBe(true);
    expect(isResizableImage(file("image/png", 10))).toBe(true);
    expect(isResizableImage(file("image/webp", 10))).toBe(true);
    expect(isResizableImage(file("image/svg+xml", 10))).toBe(false);
    expect(isResizableImage(file("image/gif", 10))).toBe(false);
    expect(isResizableImage(file("application/pdf", 10))).toBe(false);
  });

  it("keeps small images and non-images untouched", async () => {
    const small = file("image/jpeg", 200 * 1024);
    await expect(shrinkImageForUpload(small)).resolves.toBe(small);

    const pdf = file("application/pdf", 8 * 1024 * 1024);
    await expect(shrinkImageForUpload(pdf)).resolves.toBe(pdf);
  });

  it("falls back to the original file when the browser cannot decode it", async () => {
    // jsdom has no real Image decoder, so a large image must not throw.
    const large = file("image/jpeg", 4 * 1024 * 1024);
    const result = await shrinkImageForUpload(large);
    expect(result).toBe(large);
  });

  it("uses a 1600 px long edge by default", () => {
    expect(IMAGE_MAX_EDGE).toBe(1600);
  });
});
