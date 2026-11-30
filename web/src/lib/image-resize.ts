/**
 * Downscale an uploaded image before it leaves the browser.
 *
 * Providers reject images around 5 MB and every pixel costs tokens, so a phone photo
 * (up to 20 MB) is resized so its long edge is ~1600 px. Small images, SVG and
 * non-image files are returned untouched — re-encoding them would only lose quality.
 */

export const IMAGE_MAX_EDGE = 1600;
/** Only re-encode when the file is both large in pixels and heavy on disk. */
export const IMAGE_RESIZE_MIN_BYTES = 1.2 * 1024 * 1024;

export function isResizableImage(file: File): boolean {
  if (!file.type.startsWith("image/")) return false;
  // Vector and animated formats are left alone; re-encoding them breaks them.
  if (/svg|gif/i.test(file.type)) return false;
  return /^image\/(png|jpeg|jpg|webp)$/i.test(file.type);
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Could not decode ${file.name}`));
    };
    image.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Canvas encoding failed"))),
      type,
      quality,
    );
  });
}

function renameForType(name: string, type: string): string {
  const base = name.replace(/\.[^.]+$/, "") || "drawing";
  const extension = type === "image/jpeg" ? "jpg" : type.split("/")[1] || "png";
  return `${base}.${extension}`;
}

/**
 * Returns the original file when it is already small enough, otherwise a resized copy.
 * Any failure (unsupported decoder, canvas limits) falls back to the original upload.
 */
export async function shrinkImageForUpload(
  file: File,
  { maxEdge = IMAGE_MAX_EDGE, minBytes = IMAGE_RESIZE_MIN_BYTES } = {},
): Promise<File> {
  if (!isResizableImage(file) || file.size < minBytes) return file;

  try {
    const image = await loadImage(file);
    const longest = Math.max(image.naturalWidth, image.naturalHeight);
    if (longest <= maxEdge) return file;

    const scale = maxEdge / longest;
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, width, height);

    // Photos stay JPEG; transparency keeps WebP. PNG of a photo is enormous.
    const type = file.type === "image/png" ? "image/webp" : "image/jpeg";
    const blob = await canvasToBlob(canvas, type, 0.86);
    if (blob.size >= file.size) return file;

    return new File([blob], renameForType(file.name, type), {
      type,
      lastModified: file.lastModified,
    });
  } catch {
    return file;
  }
}
