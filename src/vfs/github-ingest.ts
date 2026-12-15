import {
  isSkippedPath,
  MAX_TEXT_FILE_BYTES,
  normalizeVirtualPath,
  VirtualRepo,
  type VirtualFileEntry,
} from "./virtual-repo.ts";

export interface GitHubRepoRef {
  owner: string;
  repo: string;
  ref?: string;
}

export interface GitHubRateLimit {
  limit: number;
  remaining: number;
  resetAt: Date;
}

export type GitHubErrorKind = "invalid-input" | "not-found" | "empty" | "rate-limited" | "network" | "http";

export class GitHubIngestError extends Error {
  readonly kind: GitHubErrorKind;
  readonly rateLimit?: GitHubRateLimit;

  constructor(kind: GitHubErrorKind, message: string, rateLimit?: GitHubRateLimit) {
    super(message);
    this.name = "GitHubIngestError";
    this.kind = kind;
    this.rateLimit = rateLimit;
  }
}

export interface GitHubTreeEntry {
  path: string;
  size: number;
  sha?: string;
}

/** Maximum files downloaded per public GitHub repo scan to keep latency under ~3s and avoid throttling. */
export const MAX_GITHUB_FETCH_FILES = 110;

const GITHUB_API = "https://api.github.com";
const GITHUB_RAW = "https://raw.githubusercontent.com";

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * Parse `owner/repo`, `owner/repo@ref`, `github:owner/repo`, or a full `https://github.com/owner/repo(/tree/ref)` URL.
 */
export function parseGitHubInput(rawInput: string): GitHubRepoRef {
  const trimmed = rawInput.trim().replace(/^github:/i, "");
  if (!trimmed) {
    throw new GitHubIngestError(
      "invalid-input",
      "Enter a public GitHub repository such as owner/repo, owner/repo@main, or https://github.com/owner/repo.",
    );
  }

  let pathPart = trimmed;
  if (/^https?:\/\//i.test(trimmed) || /^github\.com\//i.test(trimmed)) {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    let parsed: URL;
    try {
      parsed = new URL(withProto);
    } catch {
      throw new GitHubIngestError("invalid-input", `Invalid GitHub URL: "${rawInput}".`);
    }
    if (parsed.hostname.toLowerCase() !== "github.com" && parsed.hostname.toLowerCase() !== "www.github.com") {
      throw new GitHubIngestError("invalid-input", "Only public github.com repository URLs are supported.");
    }
    pathPart = parsed.pathname.replace(/^\/+|\/+$/g, "");
    const segments = pathPart.split("/");
    if (segments.length < 2) {
      throw new GitHubIngestError("invalid-input", "GitHub URL must include both owner and repository name.");
    }
    const owner = segments[0]!;
    const repo = segments[1]!.replace(/\.git$/i, "");
    let ref: string | undefined;
    if ((segments[2] === "tree" || segments[2] === "commit") && segments[3]) {
      ref = decodeURIComponent(segments.slice(3).join("/"));
    }
    validateOwnerRepo(owner, repo);
    return ref ? { owner, repo, ref } : { owner, repo };
  }

  const atIndex = pathPart.indexOf("@");
  let ref: string | undefined;
  if (atIndex > 0) {
    ref = pathPart.slice(atIndex + 1).trim() || undefined;
    pathPart = pathPart.slice(0, atIndex);
  }
  const parts = pathPart.replace(/^\/+|\/+$/g, "").split("/");
  if (parts.length !== 2) {
    throw new GitHubIngestError(
      "invalid-input",
      `Could not parse "${rawInput}". Use owner/repo, owner/repo@branch, or https://github.com/owner/repo.`,
    );
  }
  const owner = parts[0]!;
  const repo = parts[1]!.replace(/\.git$/i, "");
  validateOwnerRepo(owner, repo);
  return ref ? { owner, repo, ref } : { owner, repo };
}

function validateOwnerRepo(owner: string, repo: string): void {
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo) || repo === "." || repo === "..") {
    throw new GitHubIngestError(
      "invalid-input",
      `"${owner}/${repo}" is not a valid GitHub owner/repository pair.`,
    );
  }
}

function parseRateLimit(headers: Headers): GitHubRateLimit | undefined {
  if (!headers.has("x-ratelimit-remaining")) return undefined;
  const limit = Number(headers.get("x-ratelimit-limit") ?? "60");
  const remaining = Number(headers.get("x-ratelimit-remaining"));
  const reset = Number(headers.get("x-ratelimit-reset") ?? "0");
  if (!Number.isFinite(remaining)) return undefined;
  return {
    limit: Number.isFinite(limit) ? limit : 60,
    remaining,
    resetAt: new Date((Number.isFinite(reset) && reset > 0 ? reset : Math.floor(Date.now() / 1000) + 3600) * 1000),
  };
}

function formatResetMinutes(rate: GitHubRateLimit | undefined, now = Date.now()): string {
  if (!rate) return "within an hour";
  const mins = Math.max(1, Math.ceil((rate.resetAt.getTime() - now) / 60_000));
  return `in ${mins} min`;
}

/**
 * Score repository files so security-relevant migrations, Supabase config, webhooks, API routes,
 * env templates, and package manifests are always selected ahead of deep UI components.
 */
export function selectAuditPaths(
  entries: readonly GitHubTreeEntry[],
  maxFiles = MAX_GITHUB_FETCH_FILES,
): {
  selected: GitHubTreeEntry[];
  truncated: boolean;
} {
  const eligible = entries.filter((entry) => {
    const clean = normalizeVirtualPath(entry.path);
    if (!clean || isSkippedPath(clean) || entry.size > MAX_TEXT_FILE_BYTES) return false;
    return (
      clean === "package.json" ||
      clean === ".gitignore" ||
      clean === "supabase/config.toml" ||
      /^\.env(?:\..+)?$/.test(clean.split("/").pop() ?? "") ||
      clean.endsWith(".sql") ||
      /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|py|toml)$/.test(clean)
    );
  });

  const priorityOf = (path: string): number => {
    if (path === "package.json" || path === "supabase/config.toml" || path === ".gitignore") return 0;
    if (/^supabase\/migrations\/.+\.sql$/i.test(path)) return 1;
    if (path.endsWith(".sql")) return 2;
    if (/^supabase\/functions\/.+/i.test(path)) return 3;
    if (/(?:webhook|stripe|billing|checkout|payment|auth|admin|phi|patient|clinic|hipaa)/i.test(path)) return 4;
    if (/^\.env/i.test(path.split("/").pop() ?? "")) return 5;
    if (/(?:^|\/)(?:api|app\/api|pages\/api|routes|server|middleware)\//i.test(path)) return 6;
    if (/(?:supabase|database\.types|schema)/i.test(path)) return 7;
    return 8;
  };

  const sorted = [...eligible].sort(
    (a, b) => priorityOf(a.path) - priorityOf(b.path) || a.path.localeCompare(b.path),
  );
  return {
    selected: sorted.slice(0, maxFiles),
    truncated: sorted.length > maxFiles,
  };
}

const encodeRepoPath = (path: string): string => path.split("/").map(encodeURIComponent).join("/");

export interface IngestGitHubOptions {
  fetchImpl?: typeof fetch;
  onProgress?: (status: string) => void;
  onRateLimit?: (rate: GitHubRateLimit) => void;
  maxFiles?: number;
}

export async function ingestGitHubRepo(input: string, options: IngestGitHubOptions = {}): Promise<VirtualRepo> {
  const ref = parseGitHubInput(input);
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  let outboundRequests = 0;
  let latestRate: GitHubRateLimit | undefined;

  const apiGet = async (path: string, accept: string): Promise<Response> => {
    outboundRequests += 1;
    let res: Response;
    try {
      res = await fetchFn(`${GITHUB_API}${path}`, {
        headers: {
          Accept: accept,
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });
    } catch {
      throw new GitHubIngestError(
        "network",
        "Could not reach api.github.com. Check your connection or drop a local folder / .zip archive instead.",
      );
    }
    const rate = parseRateLimit(res.headers);
    if (rate) {
      latestRate = rate;
      options.onRateLimit?.(rate);
    }
    if ((res.status === 403 || res.status === 429) && (rate?.remaining === 0 || res.headers.has("retry-after"))) {
      throw new GitHubIngestError(
        "rate-limited",
        `GitHub anonymous API limit reached (0/${rate?.limit ?? 60} remaining; resets ${formatResetMinutes(rate)}). Drop your local project folder or a .zip archive instead to scan immediately with zero API calls.`,
        rate,
      );
    }
    return res;
  };

  options.onProgress?.(`Resolving ${ref.owner}/${ref.repo}${ref.ref ? `@${ref.ref}` : ""}…`);
  const commitRes = await apiGet(
    `/repos/${ref.owner}/${ref.repo}/commits/${encodeURIComponent(ref.ref ?? "HEAD")}`,
    "application/vnd.github.sha",
  );
  if (commitRes.status === 404 || commitRes.status === 422) {
    throw new GitHubIngestError(
      "not-found",
      ref.ref
        ? `GitHub repository ${ref.owner}/${ref.repo} at ref "${ref.ref}" was not found (or is private). For private repos, drop the local project folder — zero bytes leave your browser.`
        : `GitHub repository ${ref.owner}/${ref.repo} was not found (or is private). For private repos, drop the local project folder — zero bytes leave your browser.`,
      latestRate,
    );
  }
  if (commitRes.status === 409) {
    throw new GitHubIngestError("empty", `Repository ${ref.owner}/${ref.repo} has no commits yet.`, latestRate);
  }
  if (!commitRes.ok) {
    throw new GitHubIngestError(
      "http",
      `GitHub API returned HTTP ${commitRes.status} while resolving ${ref.owner}/${ref.repo}.`,
      latestRate,
    );
  }
  const sha = (await commitRes.text()).trim();
  if (!/^[0-9a-f]{40}$/i.test(sha)) {
    throw new GitHubIngestError("http", "GitHub returned an unexpected commit SHA format.", latestRate);
  }

  options.onProgress?.(`Reading file tree at ${sha.slice(0, 8)}…`);
  const treeRes = await apiGet(
    `/repos/${ref.owner}/${ref.repo}/git/trees/${sha}?recursive=1`,
    "application/vnd.github+json",
  );
  if (!treeRes.ok) {
    throw new GitHubIngestError(
      "http",
      `GitHub API returned HTTP ${treeRes.status} while reading the repository file tree.`,
      latestRate,
    );
  }
  const treeJson = (await treeRes.json()) as {
    tree?: { path?: string; type?: string; size?: number; sha?: string }[];
    truncated?: boolean;
  };
  const blobs: GitHubTreeEntry[] = (treeJson.tree ?? [])
    .filter((item) => item.type === "blob" && typeof item.path === "string")
    .map((item) => ({
      path: item.path!,
      size: typeof item.size === "number" ? item.size : 0,
      sha: item.sha,
    }));

  const { selected, truncated } = selectAuditPaths(blobs, options.maxFiles ?? MAX_GITHUB_FETCH_FILES);
  if (selected.length === 0) {
    throw new GitHubIngestError(
      "empty",
      `Found ${blobs.length} files in ${ref.owner}/${ref.repo}, none of which are SQL, JavaScript/TypeScript, or package manifests.`,
      latestRate,
    );
  }

  const entries: VirtualFileEntry[] = [];
  const concurrency = 8;
  let index = 0;

  const fetchOne = async (item: GitHubTreeEntry): Promise<void> => {
    outboundRequests += 1;
    let res: Response | undefined;
    try {
      res = await fetchFn(`${GITHUB_RAW}/${ref.owner}/${ref.repo}/${sha}/${encodeRepoPath(item.path)}`);
    } catch {
      res = undefined;
    }
    if (res && res.ok) {
      entries.push({ path: item.path, text: await res.text() });
      return;
    }
    // Fallback to Git Blobs API when raw.githubusercontent.com fails or is blocked in a restricted environment.
    if (item.sha) {
      const blobRes = await apiGet(
        `/repos/${ref.owner}/${ref.repo}/git/blobs/${item.sha}`,
        "application/vnd.github.raw+json",
      );
      if (blobRes.ok) {
        entries.push({ path: item.path, text: await blobRes.text() });
        return;
      }
    }
    throw new GitHubIngestError(
      "http",
      `Failed to fetch ${item.path} from ${ref.owner}/${ref.repo}@${sha.slice(0, 8)}.`,
      latestRate,
    );
  };

  const workers = Array.from({ length: Math.min(concurrency, selected.length) }, async () => {
    while (index < selected.length) {
      const current = selected[index]!;
      index += 1;
      options.onProgress?.(`Fetching ${entries.length + 1}/${selected.length}: ${current.path}`);
      await fetchOne(current);
    }
  });
  await Promise.all(workers);

  return VirtualRepo.fromEntries({
    name: ref.repo,
    sourceKind: "github",
    entries,
    stripRoot: false,
    skippedCount: Math.max(0, blobs.length - selected.length),
    outboundRequests,
    truncated: truncated || treeJson.truncated === true,
    commitSha: sha,
    githubRepo: `${ref.owner}/${ref.repo}`,
  });
}
