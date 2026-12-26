import { describe, expect, it } from "vitest";
import { viewedFileName } from "./viewed-file-name";

describe("viewedFileName", () => {
  it.each([
    ["https://example.com/a/photo%20one.png?x=1", null, "photo one.png"],
    ["https://example.com/100%.png", null, "100%.png"],
    ["FILE:///cache/shot.jpg", null, "shot.jpg"],
    ["https://example.com", "image/png", "image.png"],
    ["blob:https://app/1234", "image/jpeg", "image.jpg"],
    ["data:image/svg+xml;base64,PHN2Zy8+", null, "image.svg"],
    ["blob:https://app/1234", null, "image"],
  ])("%s → %s", (url, mimeType, expected) => {
    expect(viewedFileName(url, mimeType)).toBe(expected);
  });
});
