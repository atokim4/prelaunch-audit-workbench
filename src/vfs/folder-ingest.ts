import {
  isSkippedPath,
  MAX_REPO_FILES,
  MAX_TEXT_FILE_BYTES,
  normalizeVirtualPath,
  SKIP_DIRS,
  VirtualRepo,
  type VirtualFileEntry,
} from "./virtual-repo.ts";

export class FolderIngestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FolderIngestError";
  }
}

export interface RawBrowserFile {
  name: string;
  webkitRelativePath?: string;
  size: number;
  text(): Promise<string>;
}

/** Build a 100%-local VirtualRepo from `<input type="file" webkitdirectory>` or a file list. */
export async function ingestPickedFiles(
  fileList: Iterable<RawBrowserFile>,
  fallbackName = "local-project",
): Promise<VirtualRepo> {
  const candidates = [...fileList];
  if (candidates.length === 0) {
    throw new FolderIngestError(
      "No files were selected. Choose a project folder with package.json or SQL migrations.",
    );
  }

  const entries: VirtualFileEntry[] = [];
  let skippedCount = 0;
  let truncated = false;
  let rootHint: string | undefined;

  for (const file of candidates) {
    const rawPath = normalizeVirtualPath(file.webkitRelativePath || file.name);
    if (!rootHint && rawPath.includes("/")) {
      rootHint = rawPath.split("/")[0];
    }
    if (!rawPath || isSkippedPath(rawPath) || file.size > MAX_TEXT_FILE_BYTES) {
      skippedCount += 1;
      continue;
    }
    if (entries.length >= MAX_REPO_FILES) {
      truncated = true;
      skippedCount += 1;
      continue;
    }
    const text = await file.text();
    entries.push({ path: rawPath, text });
  }

  const repo = VirtualRepo.fromEntries({
    name: rootHint || fallbackName,
    sourceKind: "folder",
    entries,
    skippedCount,
    outboundRequests: 0,
    truncated,
  });

  if (repo.files.length === 0) {
    throw new FolderIngestError(
      "No readable text, SQL, or source files were found after skipping node_modules, .git, and binary assets.",
    );
  }
  return repo;
}

const readDirectoryBatch = (reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> =>
  new Promise((resolve, reject) => reader.readEntries(resolve, reject));

const entryToFile = (entry: FileSystemFileEntry): Promise<File> =>
  new Promise((resolve, reject) => entry.file(resolve, reject));

export type DroppedPayload = { kind: "zip"; file: File } | { kind: "repo"; repo: VirtualRepo };

/**
 * Inspect a browser drag-and-drop DataTransfer:
 * - If a single `.zip` archive was dropped, return `{ kind: "zip", file }` so the caller extracts it locally.
 * - Otherwise walk any dropped folder(s) / files recursively in memory with zero network uploads.
 */
export async function ingestDataTransfer(data: DataTransfer): Promise<DroppedPayload> {
  const directFiles = [...data.files];
  if (directFiles.length === 1 && directFiles[0]!.name.toLowerCase().endsWith(".zip")) {
    return { kind: "zip", file: directFiles[0]! };
  }

  const items = [...data.items];
  const webkitRoots = items
    .map((item) => (typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null))
    .filter((entry): entry is FileSystemEntry => entry !== null);

  if (webkitRoots.length === 0) {
    if (directFiles.length > 0) {
      return { kind: "repo", repo: await ingestPickedFiles(directFiles, "dropped-files") };
    }
    throw new FolderIngestError(
      "Drop a project folder, a .zip archive, or SQL/TypeScript files to run a local audit.",
    );
  }

  if (webkitRoots.length === 1 && webkitRoots[0]!.isFile && webkitRoots[0]!.name.toLowerCase().endsWith(".zip")) {
    const zipFile = await entryToFile(webkitRoots[0] as FileSystemFileEntry);
    return { kind: "zip", file: zipFile };
  }

  const collected: RawBrowserFile[] = [];
  let truncated = false;

  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (collected.length >= MAX_REPO_FILES) {
      truncated = true;
      return;
    }
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isFile) {
      if (isSkippedPath(relPath)) return;
      const file = await entryToFile(entry as FileSystemFileEntry);
      collected.push({
        name: file.name,
        webkitRelativePath: relPath,
        size: file.size,
        text: () => file.text(),
      });
      return;
    }
    if (!entry.isDirectory || SKIP_DIRS.has(entry.name)) return;
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (
      let batch = await readDirectoryBatch(reader);
      batch.length > 0;
      batch = await readDirectoryBatch(reader)
    ) {
      for (const child of batch) {
        await walk(child, relPath);
      }
    }
  };

  for (const root of webkitRoots) {
    await walk(root, "");
  }

  const singleDirName =
    webkitRoots.length === 1 && webkitRoots[0]!.isDirectory ? webkitRoots[0]!.name : "dropped-project";
  const repo = await ingestPickedFiles(collected, singleDirName);
  if (truncated && !repo.truncated) {
    return {
      kind: "repo",
      repo: VirtualRepo.fromSnapshot({ ...repo.toSnapshot(), truncated: true }),
    };
  }
  return { kind: "repo", repo };
}
