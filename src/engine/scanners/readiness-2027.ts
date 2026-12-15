import type { VirtualRepo } from "../../vfs/virtual-repo.ts";
import type { FileEdit } from "../patches/diff.ts";
import type { Finding, RawFinding, ToolRun } from "../types.ts";

export const READINESS_VERSION = "2026.12";

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease?: string;
}

/** Parse common npm dependency ranges (`^15.5.2`, `~16.4.0`, `>=16.5.0`, `16.5.1-canary.2`, `15.x`). */
export function parseMinimumSemver(range: string): ParsedSemver | undefined {
  const cleaned = range.trim();
  if (!cleaned || cleaned === "*" || cleaned === "latest" || cleaned.startsWith("workspace:")) {
    return undefined;
  }
  const match = cleaned.match(/(?:^|[~^>=<\sv])(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?(?:-([0-9A-Za-z.-]+))?/i);
  if (!match) return undefined;
  const major = Number(match[1]);
  const minor = match[2] && /^\d+$/.test(match[2]) ? Number(match[2]) : 0;
  const patch = match[3] && /^\d+$/.test(match[3]) ? Number(match[3]) : 0;
  if (!Number.isFinite(major)) return undefined;
  return { major, minor, patch, ...(match[4] ? { prerelease: match[4] } : {}) };
}

export function isBelowSemver(version: ParsedSemver, target: [number, number, number]): boolean {
  const [maj, min, pat] = target;
  if (version.major !== maj) return version.major < maj;
  if (version.minor !== min) return version.minor < min;
  if (version.patch !== pat) return version.patch < pat;
  return Boolean(version.prerelease);
}

export function isVulnerableNextDec2026(version: ParsedSemver): boolean {
  if (version.major <= 14) return true;
  if (version.major === 15) return isBelowSemver(version, [15, 5, 31]);
  return isBelowSemver(version, [16, 5, 2]);
}

/** Replace JS/TS/Python comments with spaces while keeping line numbers intact so commented-out examples do not trigger. */
function stripCommentsKeepLines(text: string, isPython: boolean): string {
  const chars = [...text];
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i]!;
    const next = chars[i + 1];
    if (isPython && ch === "#") {
      while (i < chars.length && chars[i] !== "\n") {
        chars[i] = " ";
        i += 1;
      }
      continue;
    }
    if (!isPython && ch === "/" && next === "/") {
      while (i < chars.length && chars[i] !== "\n") {
        chars[i] = " ";
        i += 1;
      }
      continue;
    }
    if (!isPython && ch === "/" && next === "*") {
      chars[i] = " ";
      chars[i + 1] = " ";
      i += 2;
      while (i < chars.length && !(chars[i] === "*" && chars[i + 1] === "/")) {
        if (chars[i] !== "\n") chars[i] = " ";
        i += 1;
      }
      if (i < chars.length) {
        chars[i] = " ";
        if (i + 1 < chars.length) chars[i + 1] = " ";
        i += 2;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || (!isPython && ch === "`")) {
      const quote = ch;
      i += 1;
      while (i < chars.length) {
        if (chars[i] === "\\") {
          i += 2;
          continue;
        }
        if (chars[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return chars.join("");
}

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function findPackageJsonDepLine(rawPkg: string, depName: string): number {
  const lines = rawPkg.split("\n");
  const escaped = depName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`"${escaped}"\\s*:\\s*"[^"]+"`);
  const idx = lines.findIndex((l) => pattern.test(l));
  return idx >= 0 ? idx + 1 : 1;
}

const CODE_OR_CONFIG_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|py|toml|ya?ml|json)$/i;

const GOOGLE_CSE_RE =
  /googleapis\.com\/customsearch\/v1|\bcustomsearch\s*\(\s*["']v1["']\s*\)|\bGoogleSearchAPIWrapper\b|\bnew\s+CustomSearchAPIService\b|\bGOOGLE_(?:CSE|PSE_ENGINE)_ID\b/;

const OPENAI_TTS_RE =
  /\/v1\/audio\/speech\b|\.audio\.speech\.create\s*\(|["'`](?:tts-1(?:-hd)?|gpt-4o-mini-tts(?:-\d{4}-\d{2}-\d{2})?)["'`]/;

const OPENAI_GPT4_RE =
  /["'`](gpt-4o(?:-mini)?(?:-\d{4}-\d{2}-\d{2})?|gpt-4\.1(?:-mini)?(?:-\d{4}-\d{2}-\d{2})?)["'`]/;

const ANTHROPIC_45_RE = /["'`](claude-(?:opus|sonnet)-4-5(?:-\d{8})?)["'`]/;

export function runReadiness2027Scan(repo: VirtualRepo): { findings: RawFinding[]; tool: ToolRun } {
  const findings: RawFinding[] = [];

  // 1. Check all package.json manifests for Next.js < 16.5.2 / 15.5.31 (Dec 15, 2026 8-GHSA release)
  const pkgFiles = repo.files.filter((f) => f === "package.json" || f.endsWith("/package.json"));
  for (const pkgPath of pkgFiles) {
    const raw = repo.readSync(pkgPath);
    if (!raw) continue;
    let parsed: { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> };
    try {
      parsed = JSON.parse(raw) as typeof parsed;
    } catch {
      continue;
    }
    const spec =
      (typeof parsed.dependencies?.next === "string" ? parsed.dependencies.next : undefined) ??
      (typeof parsed.devDependencies?.next === "string" ? parsed.devDependencies.next : undefined);
    if (!spec) continue;
    const sem = parseMinimumSemver(spec);
    if (sem && isVulnerableNextDec2026(sem)) {
      const line = findPackageJsonDepLine(raw, "next");
      const targetPatch = sem.major === 15 ? "15.5.31 (or Active LTS 16.5.2)" : "16.5.2";
      const ltsNote = sem.major <= 15 ? " Next.js 15 LTS maintenance also ends on January 31, 2027." : "";
      findings.push({
        source: "readiness-2027",
        rule: "nextjs-dec2026-cve",
        toolSeverity: "high",
        message: `\`next\` is pinned to \`${spec}\` (below \`${targetPatch}\`, the December 15, 2026 security release fixing 8 Next.js advisories: 6 high, 2 medium).${ltsNote}`,
        location: { kind: "file", file: pkgPath, line },
        subject: `next@${spec}`,
      });
    }
  }

  // 2. Check source, config, and .env files for January 2027 hard API sunsets
  for (const file of repo.files) {
    const base = file.split("/").pop() ?? "";
    const isEnv = /^\.env(?:\..+)?$/i.test(base);
    if (!isEnv && !CODE_OR_CONFIG_EXT.test(base)) continue;
    if (base === "package-lock.json" || base.endsWith(".d.ts")) continue;

    const raw = repo.readSync(file);
    if (!raw) continue;
    const isPy = base.endsWith(".py");
    const stripped = isEnv || base.endsWith(".json") ? raw : stripCommentsKeepLines(raw, isPy);

    const cseMatch = GOOGLE_CSE_RE.exec(stripped);
    if (cseMatch) {
      findings.push({
        source: "readiness-2027",
        rule: "sunset-google-cse-jan2027",
        toolSeverity: "high",
        message: `References \`${cseMatch[0].trim()}\`: Google Custom Search JSON API shuts down for existing projects on January 1, 2027.`,
        location: { kind: "file", file, line: lineAt(stripped, cseMatch.index) },
        subject: "google-custom-search-v1",
      });
    }

    const ttsMatch = OPENAI_TTS_RE.exec(stripped);
    if (ttsMatch) {
      const token = ttsMatch[0].replace(/^["'`]|["'`]$/g, "").trim();
      findings.push({
        source: "readiness-2027",
        rule: "sunset-openai-tts-jan2027",
        toolSeverity: "high",
        message: `Uses \`${token}\`: OpenAI retires \`/v1/audio/speech\`, \`tts-1\`, \`tts-1-hd\`, and \`gpt-4o-mini-tts\` on January 6, 2027 (replacement \`gpt-realtime-2.1-mini\` requires Realtime WebSockets/WebRTC).`,
        location: { kind: "file", file, line: lineAt(stripped, ttsMatch.index) },
        subject: token,
      });
    }

    const gpt4Match = OPENAI_GPT4_RE.exec(stripped);
    if (gpt4Match && gpt4Match[1]) {
      const modelId = gpt4Match[1];
      findings.push({
        source: "readiness-2027",
        rule: "sunset-openai-gpt4-jan2027",
        toolSeverity: "high",
        message: `Calls model \`${modelId}\`, which shuts down on January 14, 2027 (recommended replacement: \`gpt-6-luna\`; requires \`reasoning_effort: "none"\` if sending Chat Completions \`tools\` or \`temperature\`).`,
        location: { kind: "file", file, line: lineAt(stripped, gpt4Match.index) },
        subject: modelId,
      });
    }

    const claudeMatch = ANTHROPIC_45_RE.exec(stripped);
    if (claudeMatch && claudeMatch[1]) {
      const modelId = claudeMatch[1];
      const isOpus = modelId.startsWith("claude-opus-4-5");
      const replacement = isOpus ? "claude-opus-5-5" : "claude-sonnet-5-5";
      const cutoff = isOpus ? "retires on January 22, 2027" : "retired on November 30, 2026";
      findings.push({
        source: "readiness-2027",
        rule: "sunset-anthropic-opus45-jan2027",
        toolSeverity: "high",
        message: `Calls Anthropic model \`${modelId}\`, which ${cutoff} and returns HTTP 404 on the Claude API (replacement: \`${replacement}\`).`,
        location: { kind: "file", file, line: lineAt(stripped, claudeMatch.index) },
        subject: modelId,
      });
    }
  }

  return {
    findings,
    tool: {
      name: "readiness-2027",
      version: READINESS_VERSION,
      command: "browser readiness-2027 (Dec-15 Next.js 16.5.2/15.5.31 advisories + Jan-2027 API sunsets)",
      status: "ok",
    },
  };
}

/** Generate a verified unified diff bumping Next.js (and eslint-config-next if present) to `^16.5.2`. */
export async function fixNextJsDec2026Cve(
  finding: Finding,
  read: (path: string) => Promise<string | undefined>,
): Promise<{ edits: FileEdit[]; summary: string; caveats: string[] } | undefined> {
  if (finding.location.kind !== "file") return undefined;
  const path = finding.location.file;
  const before = await read(path);
  if (!before) return undefined;

  let changed = false;
  let after = before.replace(/("next"\s*:\s*)"([^"]+)"/, (_m, prefix: string, current: string) => {
    const sem = parseMinimumSemver(current);
    if (!sem || !isVulnerableNextDec2026(sem)) return `${prefix}"${current}"`;
    changed = true;
    return `${prefix}"^16.5.2"`;
  });

  if (!changed) return undefined;

  after = after.replace(/("eslint-config-next"\s*:\s*)"([^"]+)"/, (_m, prefix: string, current: string) => {
    const sem = parseMinimumSemver(current);
    if (!sem || !isVulnerableNextDec2026(sem)) return `${prefix}"${current}"`;
    return `${prefix}"^16.5.2"`;
  });

  return {
    edits: [{ path, before, after }],
    summary:
      "Bumps `next` to `^16.5.2` in `package.json` to pick up the December 15, 2026 8-advisory security release.",
    caveats: [
      "Run `npm install` (or `pnpm up next`) so the lockfile resolves `16.5.2` (or `15.5.31` if staying on 15.5 Maintenance LTS until January 31, 2027).",
      "If upgrading from Next.js 15.x, verify async `cookies()`/`headers()`/`params` codemods and destination-route auth checks (Vercel no longer treats Proxy/middleware matchers as an auth boundary).",
    ],
  };
}
