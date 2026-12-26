import { create } from "zustand";
import { File as FSFile, Paths } from "expo-file-system";
import * as LegacyFileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import type { HostProfile } from "@/types/host-connection";
import { buildDaemonWebSocketUrl } from "@/utils/daemon-endpoints";
import { isWeb } from "@/constants/platform";
import { i18n } from "@/i18n/i18next";
import { paseoFiles } from "../../modules/paseo-files";
import { parseDataUrl } from "@/attachments/utils";

interface DownloadProgress {
  percent: number;
  bytesWritten: number;
  totalBytes: number;
  speed: number;
  eta: number;
}

// The session path holds the file in memory two to three times over (client chunks, the
// concatenated result, then the Blob or native write). Lift once the client streams chunks to disk.
export const MAX_SESSION_DOWNLOAD_BYTES = 64 * 1024 * 1024;

export interface DownloadedBytes {
  bytes: Uint8Array;
  fileName: string;
  mimeType: string | null;
}

export interface Download {
  id: string;
  serverId: string;
  scopeId: string;
  fileName: string;
  status: "downloading" | "complete" | "error";
  message?: string;
  progress?: DownloadProgress;
  startedAt: number;
}

interface DownloadState {
  downloads: Map<string, Download>;
  activeDownloadId: string | null;

  startDownload: (params: {
    serverId: string;
    scopeId: string;
    fileName: string;
    path: string;
    daemonProfile: HostProfile | undefined;
    /** Connection the host runtime is using right now; `null` while disconnected. */
    activeConnectionId: string | null;
    requestFileDownloadToken: (path: string) => Promise<{
      token: string | null;
      fileName: string | null;
      mimeType: string | null;
      size: number | null;
      error: string | null;
    }>;
    /** Reads the whole file over the session socket; used when no direct HTTP endpoint is active. */
    readFile: (path: string, maxBytes: number) => Promise<{ bytes: Uint8Array; size: number }>;
    saveFile?: typeof saveDownloadedBytes;
    fetchFile?: typeof fetch;
  }) => Promise<void>;

  updateProgress: (id: string, progress: DownloadProgress) => void;
  completeDownload: (id: string) => void;
  failDownload: (id: string, message: string) => void;
  dismissDownload: (id: string) => void;
  dismissAllCompleted: () => void;
}

function generateDownloadId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export const useDownloadStore = create<DownloadState>()((set, get) => ({
  downloads: new Map(),
  activeDownloadId: null,

  startDownload: async ({
    serverId,
    scopeId,
    fileName,
    path,
    daemonProfile,
    activeConnectionId,
    requestFileDownloadToken,
    readFile,
    saveFile = saveDownloadedBytes,
    fetchFile = fetch,
  }) => {
    const id = generateDownloadId();
    const download: Download = {
      id,
      serverId,
      scopeId,
      fileName,
      status: "downloading",
      startedAt: Date.now(),
    };

    set((state) => ({
      downloads: new Map(state.downloads).set(id, download),
      activeDownloadId: id,
    }));

    try {
      const tokenResponse = await requestFileDownloadToken(path);
      if (tokenResponse.error || !tokenResponse.token) {
        throw new Error(tokenResponse.error ?? i18n.t("downloads.requestTokenFailed"));
      }

      const resolvedFileName = tokenResponse.fileName ?? fileName;
      const downloadTarget = resolveDaemonDownloadTarget(daemonProfile, activeConnectionId);
      if (!downloadTarget) {
        // Relay, SSH, socket and pipe hosts have no HTTP endpoint: read the file over the
        // session socket that is already connected (#543).
        if (
          typeof tokenResponse.size === "number" &&
          tokenResponse.size > MAX_SESSION_DOWNLOAD_BYTES
        ) {
          throw new Error(
            i18n.t("composer.errors.fileTooLarge", { fileName: resolvedFileName, size: "64 MB" }),
          );
        }
        const { bytes, size } = await readFile(path, MAX_SESSION_DOWNLOAD_BYTES);
        // A daemon without a binary channel answers `encoding: "none"` for a binary file: no
        // content, real size. Never save that as a complete download.
        if (bytes.byteLength !== size) {
          throw new Error(
            `File transfer incomplete: expected ${size} bytes, received ${bytes.byteLength}.`,
          );
        }
        const savedUri = await saveFile({
          bytes,
          fileName: resolvedFileName,
          mimeType: tokenResponse.mimeType,
        });
        if (savedUri === null) {
          get().completeDownload(id);
          return;
        }
        await finishNativeDownload(id, savedUri, tokenResponse.mimeType, resolvedFileName);
        return;
      }
      if (!downloadTarget.baseUrl) {
        throw new Error(i18n.t("downloads.hostUnavailable"));
      }

      const downloadUrl = buildDownloadUrl(downloadTarget.baseUrl, tokenResponse.token);

      if (isWeb) {
        const file = await fetchDownload(fetchFile, downloadUrl);
        saveBrowserFile(file, resolvedFileName);
        get().completeDownload(id);
        return;
      }

      const downloadStartTime = Date.now();
      const targetFile = resolveDownloadTargetFile(resolvedFileName);
      const downloadResumable = LegacyFileSystem.createDownloadResumable(
        downloadUrl,
        targetFile.uri,
        downloadTarget.authHeader
          ? { headers: { Authorization: downloadTarget.authHeader } }
          : undefined,
        (data) => {
          const now = Date.now();
          const { totalBytesWritten, totalBytesExpectedToWrite } = data;

          if (totalBytesExpectedToWrite <= 0) {
            return;
          }

          const percent = totalBytesWritten / totalBytesExpectedToWrite;
          const elapsed = (now - downloadStartTime) / 1000;
          const speed = elapsed > 0 ? totalBytesWritten / elapsed : 0;
          const remaining = totalBytesExpectedToWrite - totalBytesWritten;
          const eta = speed > 0 ? remaining / speed : 0;

          get().updateProgress(id, {
            percent,
            bytesWritten: totalBytesWritten,
            totalBytes: totalBytesExpectedToWrite,
            speed,
            eta,
          });
        },
      );

      const result = await downloadResumable.downloadAsync();
      if (!result) {
        throw new Error(i18n.t("downloads.cancelled"));
      }

      await finishNativeDownload(id, result.uri, tokenResponse.mimeType, resolvedFileName);
    } catch (error) {
      const message = error instanceof Error ? error.message : i18n.t("downloads.failed");
      get().failDownload(id, message);
    }
  },

  updateProgress: (id, progress) => {
    set((state) => {
      const download = state.downloads.get(id);
      if (!download || download.status !== "downloading") {
        return state;
      }
      const updated = new Map(state.downloads);
      updated.set(id, { ...download, progress });
      return { downloads: updated };
    });
  },

  completeDownload: (id) => {
    set((state) => {
      const download = state.downloads.get(id);
      if (!download) {
        return state;
      }
      const updated = new Map(state.downloads);
      updated.set(id, { ...download, status: "complete" });
      return { downloads: updated };
    });
  },

  failDownload: (id, message) => {
    set((state) => {
      const download = state.downloads.get(id);
      if (!download) {
        return state;
      }
      const updated = new Map(state.downloads);
      updated.set(id, { ...download, status: "error", message });
      return { downloads: updated };
    });
  },

  dismissDownload: (id) => {
    set((state) => {
      const updated = new Map(state.downloads);
      updated.delete(id);
      const newActiveId =
        state.activeDownloadId === id ? findMostRecentDownloadId(updated) : state.activeDownloadId;
      return { downloads: updated, activeDownloadId: newActiveId };
    });
  },

  dismissAllCompleted: () => {
    set((state) => {
      const updated = new Map(state.downloads);
      for (const [id, download] of updated) {
        if (download.status !== "downloading") {
          updated.delete(id);
        }
      }
      let newActiveId: string | null;
      if (!state.activeDownloadId) newActiveId = null;
      else if (updated.has(state.activeDownloadId)) newActiveId = state.activeDownloadId;
      else newActiveId = findMostRecentDownloadId(updated);
      return { downloads: updated, activeDownloadId: newActiveId };
    });
  },
}));

function findMostRecentDownloadId(downloads: Map<string, Download>): string | null {
  let mostRecent: Download | null = null;
  for (const download of downloads.values()) {
    if (!mostRecent || download.startedAt > mostRecent.startedAt) {
      mostRecent = download;
    }
  }
  return mostRecent?.id ?? null;
}

interface DownloadTarget {
  baseUrl: string | null;
  authHeader: string | null;
}

/**
 * The HTTP download route is only reachable over a direct TCP connection. Returns `null` when
 * the connection in use is anything else (relay, SSH, socket, pipe, or none yet), so the caller
 * reads the file over the session socket instead.
 */
function resolveDaemonDownloadTarget(
  daemon: HostProfile | undefined,
  activeConnectionId: string | null,
): DownloadTarget | null {
  const connection = daemon?.connections.find((conn) => conn.id === activeConnectionId);
  if (connection?.type !== "directTcp") {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(
      buildDaemonWebSocketUrl(connection.endpoint, { useTls: connection.useTls ?? false }),
    );
  } catch {
    return { baseUrl: null, authHeader: null };
  }

  if (parsed.protocol === "ws:") {
    parsed.protocol = "http:";
  } else if (parsed.protocol === "wss:") {
    parsed.protocol = "https:";
  }

  let authCredentials: { username: string; password: string } | null = null;
  if (parsed.username || parsed.password) {
    authCredentials = {
      username: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
    };
    parsed.username = "";
    parsed.password = "";
  }

  parsed.pathname = parsed.pathname.replace(/\/ws\/?$/, "/");

  const baseUrl = parsed.origin;
  const authHeader = authCredentials
    ? `Basic ${btoa(`${authCredentials.username}:${authCredentials.password}`)}`
    : null;

  return { baseUrl, authHeader };
}

function buildDownloadUrl(baseUrl: string, token: string): string {
  const url = new URL("/api/files/download", baseUrl);
  url.searchParams.set("token", token);
  return url.toString();
}

/**
 * Fetches the file instead of navigating to it. The app runs on another origin than the host
 * (paseo://app on desktop), so a link to the download URL navigates the whole window, and any
 * response that is not the file (a proxy's 401 page, a 404) replaces the app.
 */
async function fetchDownload(fetchFile: typeof fetch, url: string): Promise<Blob> {
  let response: Response;
  try {
    // Send the same cookies the host's WebSocket handshake sends, so a proxy in front of the
    // host lets the download through. Refuse redirects: a proxy that redirects to a login page
    // would otherwise be saved as the file.
    response = await fetchFile(url, { credentials: "include", redirect: "error" });
  } catch {
    throw new Error(i18n.t("downloads.failed"));
  }
  if (!response.ok) {
    throw new Error(i18n.t("downloads.httpFailed", { status: response.status }));
  }
  try {
    // The body streams after the headers, so the connection can still drop here.
    return await response.blob();
  } catch {
    throw new Error(i18n.t("downloads.failed"));
  }
}

/**
 * Saves bytes read over the session. Web and Electron hand them to the browser's download
 * manager and return `null`; native writes the file and returns its URI for the share sheet.
 */
async function saveDownloadedBytes({
  bytes,
  fileName,
  mimeType,
}: DownloadedBytes): Promise<string | null> {
  if (isWeb) {
    const buffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buffer).set(bytes);
    saveBrowserFile(new Blob([buffer], { type: mimeType ?? "application/octet-stream" }), fileName);
    return null;
  }
  // Resolve and write in one tick so two downloads of the same name cannot pick the same path.
  const targetFile = resolveDownloadTargetFile(fileName);
  targetFile.write(bytes);
  return targetFile.uri;
}

/**
 * Android first copies the file into the shared Downloads folder, so the copy is committed before
 * the share sheet hands control to another app. The download is marked done or failed before the
 * sheet opens; the sheet opens either way.
 */
async function finishNativeDownload(
  id: string,
  uri: string,
  mimeType: string | null,
  fileName: string,
): Promise<void> {
  const store = useDownloadStore.getState();
  try {
    await paseoFiles?.saveToDownloads(uri, sanitizeDownloadFileName(fileName), mimeType);
    store.completeDownload(id);
  } catch (error) {
    store.failDownload(id, error instanceof Error ? error.message : i18n.t("downloads.failed"));
  }
  await shareSavedFile(uri, mimeType, fileName);
}

/**
 * Saves a file the app is already showing, such as an image in the lightbox: the browser's
 * download on web; on native the share sheet, after Android copies it into Downloads. Failures
 * reject with a readable message.
 */
export async function saveViewedFile(input: {
  url: string;
  fileName: string;
  mimeType: string | null;
}): Promise<void> {
  const fileName = sanitizeDownloadFileName(input.fileName);
  try {
    if (isWeb) {
      await saveViewedFileInBrowser(input.url, fileName);
      return;
    }
    const mimeType = input.mimeType ?? dataUrlMimeType(input.url);
    const uri = await stageViewedFile(input.url, fileName);
    let saveError: unknown = null;
    try {
      await paseoFiles?.saveToDownloads(uri, fileName, mimeType);
    } catch (error) {
      saveError = error;
    }
    try {
      await shareSavedFile(uri, mimeType, fileName);
    } catch (error) {
      throw saveError ?? error;
    }
    if (saveError) throw saveError;
  } catch (error) {
    console.warn("[downloads] saving a shown file failed", error);
    throw new Error(i18n.t("downloads.failed"), { cause: error });
  }
}

async function saveViewedFileInBrowser(url: string, fileName: string): Promise<void> {
  let blob: Blob | null = null;
  try {
    const response = await fetch(url);
    if (response.ok) blob = await response.blob();
  } catch {
    // A cross-origin image without CORS: let the browser fetch it as a link instead.
  }
  if (blob) {
    saveBrowserFile(blob, fileName);
    return;
  }
  if (typeof document === "undefined") throw new Error("No document to download from.");
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.target = "_blank";
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** A local file named `fileName` holding the shown file, so the share sheet shows that name. */
async function stageViewedFile(url: string, fileName: string): Promise<string> {
  if (/^data:/i.test(url)) {
    const target = resolveDownloadTargetFile(fileName);
    target.write(parseDataUrl(url).base64, { encoding: "base64" });
    return target.uri;
  }
  if (/^https?:/i.test(url)) {
    const target = resolveDownloadTargetFile(fileName);
    // createDownloadResumable, not downloadAsync: the desktop adapter only provides this one.
    const result = await LegacyFileSystem.createDownloadResumable(url, target.uri).downloadAsync();
    if (!result || result.status < 200 || result.status >= 300) {
      if (target.exists) target.delete();
      throw new Error(`HTTP ${result?.status ?? "error"}`);
    }
    return result.uri;
  }
  if (/^file:/i.test(url)) {
    const source = new FSFile(url);
    if (source.name === fileName) return url;
    const target = resolveDownloadTargetFile(fileName);
    await source.copy(target);
    return target.uri;
  }
  throw new Error(`Unsupported URL: ${url.slice(0, 16)}`);
}

function dataUrlMimeType(url: string): string | null {
  return /^data:([^;,]+)/i.exec(url)?.[1] ?? null;
}

async function shareSavedFile(
  uri: string,
  mimeType: string | null,
  fileName: string,
): Promise<void> {
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(uri, {
      mimeType: mimeType ?? undefined,
      dialogTitle: fileName
        ? i18n.t("downloads.shareFileNamed", { fileName })
        : i18n.t("downloads.shareFile"),
    });
  }
}

function saveBrowserFile(file: Blob, fileName: string) {
  if (typeof document === "undefined") {
    return;
  }

  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // The browser may still be reading the blob while its save prompt is open.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function resolveDownloadTargetFile(fileName: string): FSFile {
  const directory = Paths.cache ?? Paths.document;
  if (!directory) {
    throw new Error("No download directory available.");
  }

  const safeName = sanitizeDownloadFileName(fileName);
  const split = splitFileName(safeName);
  let targetFile = new FSFile(directory, safeName);
  let suffix = 1;

  while (targetFile.exists) {
    targetFile = new FSFile(directory, `${split.base} (${suffix})${split.ext}`);
    suffix += 1;
  }

  return targetFile;
}

function sanitizeDownloadFileName(fileName: string): string {
  const trimmed = fileName.trim();
  if (!trimmed) {
    return "download";
  }
  return trimmed.replace(/[\\/:*?"<>|]+/g, "_");
}

function splitFileName(fileName: string): { base: string; ext: string } {
  const lastDot = fileName.lastIndexOf(".");
  if (lastDot <= 0) {
    return { base: fileName, ext: "" };
  }
  return {
    base: fileName.slice(0, lastDot),
    ext: fileName.slice(lastDot),
  };
}

export function formatSpeed(bytesPerSecond: number): string {
  if (bytesPerSecond < 1024) {
    return `${Math.round(bytesPerSecond)} B/s`;
  }
  if (bytesPerSecond < 1024 * 1024) {
    return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`;
  }
  return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`;
}

export function formatEta(seconds: number): string {
  if (seconds < 1) {
    return "< 1s";
  }
  if (seconds < 60) {
    return `${Math.round(seconds)}s`;
  }
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${mins}m ${secs}s`;
}
