import fs from "node:fs";
import path from "node:path";

/**
 * Turn the paths the composer sent into upload-root-relative entries.
 *
 * A path outside the uploads folder (or a file that no longer exists) is dropped so
 * the agent can never read arbitrary files. The count is validated by the request
 * schema, so nothing is silently truncated here.
 */
export function normalizeAttachments(raw, uploadsDir) {
  if (!Array.isArray(raw)) return [];
  const uploadsRoot = path.resolve(uploadsDir);

  return raw
    .filter((entry) => entry && typeof entry.path === "string")
    .map((entry) => ({
      path: path.resolve(entry.path),
      name: path.basename(entry.path).replace(/^\d+-/, ""),
    }))
    .filter((entry) => entry.path.startsWith(uploadsRoot + path.sep) && fs.existsSync(entry.path));
}
