/** A file sent from a Server Action to the browser, base64-encoded. */
export type DownloadableFile = {
  filename: string;
  mimeType: string;
  base64: string;
};

/**
 * Saves a file that a Server Action returned. Works on desktop and phone
 * browsers: the file goes through a temporary object URL and a link with the
 * `download` attribute. The URL is released only after a minute, because some
 * mobile browsers (Safari on iOS) still read it after click() has returned.
 */
export function downloadFile(file: DownloadableFile): void {
  const binary = atob(file.base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: file.mimeType }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
