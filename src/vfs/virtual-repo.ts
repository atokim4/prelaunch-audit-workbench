export type VirtualSourceKind = "sample" | "folder" | "zip" | "github" | "paste";

export const MAX_TEXT_FILE_BYTES = 1_000_000;
export const MAX_REPO_FILES = 4_000;

export const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  ".nuxt",
  ".output",
  ".vercel",
  ".netlify",
  ".turbo",
  ".cache",
  ".expo",
  "dist",
  "build",
  "out",
  "coverage",
  ".svelte-kit",
  ".pnpm-store",
  "playwright-report",
  "test-results",
  "__MACOSX",
]);

const BINARY_EXT =
  /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|tiff?|pdf|zip|tar|gz|tgz|bz2|7z|rar|wasm|woff2?|ttf|otf|eot|mp[34]|mov|avi|webm|ogg|wav|sqlite3?|db|exe|dll|so|dylib|bin|pyc|class|jar|lockb)$/i;

export interface VirtualRepoSnapshot {
  name: string;
  sourceKind: VirtualSourceKind;
  files: Record<string, string>;
  byteSize: number;
  skippedCount: number;
  outboundRequests: number;
  truncated: boolean;
  commitSha?: string;
  githubRepo?: string;
}

export interface VirtualFileEntry {
  path: string;
  text: string;
}

/** Normalize any relative path to forward-slash POSIX form without leading slash or `./`. */
export function normalizeVirtualPath(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/|\/)+/, "")
    .replace(/\/+/g, "/")
    .trim();
}

/** True when any directory segment belongs to a skipped vendor/build/metadata directory. */
export function isSkippedPath(rawPath: string): boolean {
  const clean = normalizeVirtualPath(rawPath);
  if (!clean || clean === "." || clean.endsWith("/")) return true;
  const parts = clean.split("/");
  if (parts.some((segment) => segment === ".." || SKIP_DIRS.has(segment))) return true;
  const base = parts[parts.length - 1] ?? "";
  if (base === ".DS_Store" || base === "Thumbs.db") return true;
  return BINARY_EXT.test(base);
}

/** Detect binary content by checking for NUL bytes in the first 8 KB. */
export function looksBinaryText(text: string): boolean {
  const limit = Math.min(text.length, 8192);
  for (let i = 0; i < limit; i += 1) {
    if (text.charCodeAt(i) === 0) return true;
  }
  return false;
}

/**
 * Strip a single shared top-level wrapper folder (such as `my-app/` from webkitdirectory or `repo-main/` from a zip)
 * when every path shares that first segment and there are nested paths underneath it.
 */
export function stripCommonRoot(entries: readonly VirtualFileEntry[]): {
  rootName?: string;
  entries: VirtualFileEntry[];
} {
  if (entries.length === 0) return { entries: [] };
  const normalized = entries
    .map((e) => ({ path: normalizeVirtualPath(e.path), text: e.text }))
    .filter((e) => Boolean(e.path));
  if (normalized.length === 0) return { entries: [] };

  const firstSlash = normalized[0]!.path.indexOf("/");
  if (firstSlash <= 0) return { entries: normalized };
  const candidate = normalized[0]!.path.slice(0, firstSlash);
  // Keep top-level project directories like `supabase/` or `src/` intact when someone drops only a subfolder.
  const projectDirs = new Set([
    "supabase",
    "src",
    "app",
    "pages",
    "server",
    "api",
    "migrations",
    "prisma",
    "drizzle",
  ]);
  if (projectDirs.has(candidate.toLowerCase())) {
    return { entries: normalized };
  }
  const prefix = `${candidate}/`;
  if (normalized.every((e) => e.path.startsWith(prefix) && e.path.length > prefix.length)) {
    return {
      rootName: candidate,
      entries: normalized.map((e) => ({ path: e.path.slice(prefix.length), text: e.text })),
    };
  }
  return { entries: normalized };
}

const encoder = new TextEncoder();

export class VirtualRepo {
  readonly name: string;
  readonly sourceKind: VirtualSourceKind;
  readonly files: string[];
  readonly byteSize: number;
  readonly skippedCount: number;
  readonly outboundRequests: number;
  readonly truncated: boolean;
  readonly commitSha?: string;
  readonly githubRepo?: string;
  private readonly map: Map<string, string>;

  constructor(snapshot: VirtualRepoSnapshot) {
    this.name = snapshot.name || "workspace";
    this.sourceKind = snapshot.sourceKind;
    this.map = new Map(Object.entries(snapshot.files));
    this.files = [...this.map.keys()].sort((a, b) => a.localeCompare(b));
    this.byteSize = snapshot.byteSize;
    this.skippedCount = snapshot.skippedCount;
    this.outboundRequests = snapshot.outboundRequests;
    this.truncated = snapshot.truncated;
    this.commitSha = snapshot.commitSha;
    this.githubRepo = snapshot.githubRepo;
  }

  static fromEntries(options: {
    name: string;
    sourceKind: VirtualSourceKind;
    entries: readonly VirtualFileEntry[];
    stripRoot?: boolean;
    skippedCount?: number;
    outboundRequests?: number;
    truncated?: boolean;
    commitSha?: string;
    githubRepo?: string;
  }): VirtualRepo {
    const stripped =
      options.stripRoot !== false ? stripCommonRoot(options.entries) : { entries: [...options.entries] };
    const files: Record<string, string> = {};
    let byteSize = 0;
    let skipped = options.skippedCount ?? 0;
    let truncated = options.truncated ?? false;

    for (const raw of stripped.entries) {
      const path = normalizeVirtualPath(raw.path);
      if (!path || isSkippedPath(path)) {
        skipped += 1;
        continue;
      }
      if (looksBinaryText(raw.text)) {
        skipped += 1;
        continue;
      }
      const bytes = encoder.encode(raw.text).byteLength;
      if (bytes > MAX_TEXT_FILE_BYTES) {
        skipped += 1;
        continue;
      }
      if (Object.keys(files).length >= MAX_REPO_FILES && !(path in files)) {
        truncated = true;
        skipped += 1;
        continue;
      }
      files[path] = raw.text.replace(/\r\n/g, "\n");
      byteSize += bytes;
    }

    const inferredName = options.name || stripped.rootName || "workspace";
    return new VirtualRepo({
      name: inferredName,
      sourceKind: options.sourceKind,
      files,
      byteSize,
      skippedCount: skipped,
      outboundRequests: options.outboundRequests ?? 0,
      truncated,
      commitSha: options.commitSha,
      githubRepo: options.githubRepo,
    });
  }

  static fromSnapshot(snapshot: VirtualRepoSnapshot): VirtualRepo {
    return new VirtualRepo(snapshot);
  }

  has(path: string): boolean {
    return this.map.has(normalizeVirtualPath(path));
  }

  readSync(path: string): string | undefined {
    return this.map.get(normalizeVirtualPath(path));
  }

  read = (path: string): Promise<string | undefined> => {
    return Promise.resolve(this.readSync(path));
  };

  /** Return a new VirtualRepo with file edits or new files applied in memory. */
  withEdits(edits: readonly { path: string; after: string }[]): VirtualRepo {
    const nextFiles: Record<string, string> = Object.fromEntries(this.map.entries());
    for (const edit of edits) {
      const clean = normalizeVirtualPath(edit.path);
      if (clean) nextFiles[clean] = edit.after.replace(/\r\n/g, "\n");
    }
    let byteSize = 0;
    for (const text of Object.values(nextFiles)) {
      byteSize += encoder.encode(text).byteLength;
    }
    return new VirtualRepo({
      name: this.name,
      sourceKind: this.sourceKind,
      files: nextFiles,
      byteSize,
      skippedCount: this.skippedCount,
      outboundRequests: this.outboundRequests,
      truncated: this.truncated,
      commitSha: this.commitSha,
      githubRepo: this.githubRepo,
    });
  }

  toSnapshot(): VirtualRepoSnapshot {
    return {
      name: this.name,
      sourceKind: this.sourceKind,
      files: Object.fromEntries(this.map.entries()),
      byteSize: this.byteSize,
      skippedCount: this.skippedCount,
      outboundRequests: this.outboundRequests,
      truncated: this.truncated,
      commitSha: this.commitSha,
      githubRepo: this.githubRepo,
    };
  }
}
