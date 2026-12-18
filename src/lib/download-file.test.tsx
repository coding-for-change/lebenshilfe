import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { downloadFile } from "./download-file";

// A .tsx test so that it runs in jsdom (see vitest.config.mts). jsdom has no
// object URLs, so the test supplies them.
const createObjectURL = vi.fn<(blob: Blob) => string>(() => "blob:test-url");
const revokeObjectURL = vi.fn<(url: string) => void>();

const FILE = {
  filename: "datenauskunft.zip",
  mimeType: "application/zip",
  // "PK\x03\x04", the first bytes of a ZIP file.
  base64: "UEsDBA==",
};

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("saves the decoded bytes under the file name through a temporary link", async () => {
  let clicked: Record<string, unknown> | undefined;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicked = {
      href: this.href,
      download: this.download,
      rel: this.rel,
      inDocument: document.body.contains(this),
    };
  });

  downloadFile(FILE);

  const [blob] = createObjectURL.mock.calls[0];
  expect(blob.type).toBe("application/zip");
  expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([
    0x50, 0x4b, 0x03, 0x04,
  ]);
  expect(clicked).toEqual({
    href: "blob:test-url",
    download: "datenauskunft.zip",
    rel: "noopener",
    inDocument: true,
  });
  // The link is gone again.
  expect(document.querySelector("a")).toBeNull();
});

it("releases the object URL only after a minute, for mobile browsers that read it late", () => {
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

  downloadFile(FILE);

  vi.advanceTimersByTime(59_999);
  expect(revokeObjectURL).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:test-url");
});
