import { requireOptionalNativeModule } from "expo-modules-core";

export interface PdfPageSize {
  width: number;
  height: number;
}

interface PaseoFilesNativeModule {
  saveToDownloads(sourceUri: string, fileName: string, mimeType: string | null): Promise<string>;
  readPdfPages(uri: string): Promise<PdfPageSize[]>;
  renderPdfPage(uri: string, pageIndex: number, widthPx: number): Promise<string>;
}

/** Android only; `null` on iOS, web and binaries built before the module existed. */
export const paseoFiles = requireOptionalNativeModule<PaseoFilesNativeModule>("PaseoFiles");
