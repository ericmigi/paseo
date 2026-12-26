/**
 * A file name for something shown from a URL: the URL's last path segment for file and web URLs,
 * otherwise "image" with an extension from the MIME type (blob: and data: URLs name nothing).
 */
export function viewedFileName(url: string, mimeType: string | null): string {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();
  if (scheme === "file" || scheme === "http" || scheme === "https") {
    const path = url.replace(/^[a-z]+:\/\/[^/]*/i, "").split(/[?#]/)[0] ?? "";
    const segment = path.slice(path.lastIndexOf("/") + 1);
    const name = safeDecode(segment).trim();
    if (name && name.length <= 200) return name;
  }
  const extension = mimeExtension(mimeType ?? dataUrlMimeType(url));
  return extension ? `image.${extension}` : "image";
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function dataUrlMimeType(url: string): string | null {
  return /^data:([^;,]+)/i.exec(url)?.[1] ?? null;
}

function mimeExtension(mimeType: string | null): string | null {
  const subtype = mimeType?.split(";")[0]?.trim().toLowerCase().split("/")[1];
  if (!subtype) return null;
  if (subtype === "jpeg") return "jpg";
  return subtype.replace(/\+xml$/, "").replace(/[^a-z0-9]/g, "") || null;
}
