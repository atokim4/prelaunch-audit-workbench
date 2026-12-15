import { unzipSync } from "fflate";
import {
  isSkippedPath,
  MAX_REPO_FILES,
  MAX_TEXT_FILE_BYTES,
  normalizeVirtualPath,
  VirtualRepo,
  type VirtualFileEntry,
} from "./virtual-repo.ts";

export const MAX_ZIP_ARCHIVE_BYTES = 40_000_000;
export const MAX_ZIP_UNCOMPRESSED_TEXT_BYTES = 25_000_000;

export class ZipIngestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipIngestError";
  }
}

const decoder = new TextDecoder("utf-8", { fatal: false });

function looksBinaryBytes(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.byteLength, 8192);
  for (let i = 0; i < limit; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

/** Extract a `.zip` archive completely inside the browser tab with zero server upload. */
export function ingestZipBytes(data: Uint8Array | ArrayBuffer, archiveName = "archive.zip"): VirtualRepo {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength === 0) {
    throw new ZipIngestError("The .zip archive is empty (0 bytes).");
  }
  if (bytes.byteLength > MAX_ZIP_ARCHIVE_BYTES) {
    throw new ZipIngestError(
      `Archive exceeds the 40 MB in-browser safety limit (${(bytes.byteLength / 1_000_000).toFixed(1)} MB). Exclude node_modules or build artifacts and try again.`,
    );
  }

  let extracted: Record<string, Uint8Array>;
  try {
    extracted = unzipSync(bytes, {
      filter(file) {
        const clean = normalizeVirtualPath(file.name);
        if (!clean || file.name.endsWith("/") || isSkippedPath(clean)) return false;
        if (file.originalSize > MAX_TEXT_FILE_BYTES) return false;
        return true;
      },
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new ZipIngestError(`Could not unpack ${archiveName}: not a valid .zip archive (${detail}).`);
  }

  const entries: VirtualFileEntry[] = [];
  let skippedCount = 0;
  let totalUncompressed = 0;
  let truncated = false;

  for (const [rawPath, fileBytes] of Object.entries(extracted)) {
    const clean = normalizeVirtualPath(rawPath);
    if (!clean || isSkippedPath(clean) || fileBytes.byteLength > MAX_TEXT_FILE_BYTES) {
      skippedCount += 1;
      continue;
    }
    if (looksBinaryBytes(fileBytes)) {
      skippedCount += 1;
      continue;
    }
    if (
      entries.length >= MAX_REPO_FILES ||
      totalUncompressed + fileBytes.byteLength > MAX_ZIP_UNCOMPRESSED_TEXT_BYTES
    ) {
      truncated = true;
      skippedCount += 1;
      continue;
    }
    totalUncompressed += fileBytes.byteLength;
    entries.push({ path: clean, text: decoder.decode(fileBytes) });
  }

  const fallbackName = archiveName.replace(/\.zip$/i, "") || "zip-project";
  const repo = VirtualRepo.fromEntries({
    name: fallbackName,
    sourceKind: "zip",
    entries,
    skippedCount,
    outboundRequests: 0,
    truncated,
  });

  if (repo.files.length === 0) {
    throw new ZipIngestError(
      `Unpacked ${archiveName}, but found 0 readable source or SQL files after skipping node_modules and binaries.`,
    );
  }
  return repo;
}

export async function ingestZipFile(file: {
  name: string;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}): Promise<VirtualRepo> {
  if (file.size > MAX_ZIP_ARCHIVE_BYTES) {
    throw new ZipIngestError(
      `Archive ${file.name} is ${(file.size / 1_000_000).toFixed(1)} MB (limit 40 MB). Zip the project without node_modules or .next.`,
    );
  }
  const buffer = await file.arrayBuffer();
  return ingestZipBytes(buffer, file.name);
}
