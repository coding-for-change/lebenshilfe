import { strToU8, zipSync, type Zippable } from "fflate";

/**
 * Packs files into a ZIP (fflate, deflate). `files` maps the path in the ZIP
 * to its content; text is stored as UTF-8. PNG images are stored without
 * compression, they are compressed already. Every file gets `modifiedAt` as
 * its time, so the same content at the same time gives the same bytes.
 */
export function buildZip(
  files: Map<string, string | Uint8Array>,
  modifiedAt: Date,
): Buffer {
  const zippable: Zippable = {};
  for (const [path, content] of files) {
    const bytes = typeof content === "string" ? strToU8(content) : content;
    zippable[path] = [
      bytes,
      { level: path.endsWith(".png") ? 0 : 6, mtime: modifiedAt },
    ];
  }
  return Buffer.from(zipSync(zippable));
}
