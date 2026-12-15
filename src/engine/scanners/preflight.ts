import type { VirtualRepo } from "../../vfs/virtual-repo.ts";
import { scanProject } from "../preflight/engine.ts";
import { buildProject, fileKind, utcToday } from "../preflight/model.ts";
import { ruleGroups } from "../preflight/rules/index.ts";
import type { SourceFile } from "../preflight/types.ts";
import type { RawFinding, ToolRun } from "../types.ts";

export const PREFLIGHT_VERSION = "1.6.1-browser";

/** Names the scanner puts in backticks: `public.audit_log`, `public.admin_set_plan()`, `NEXT_PUBLIC_X`. */
export function subjectOf(message: string): string | undefined {
  const quoted = message.match(/`([^`]+)`/)?.[1];
  return quoted?.replace(/\(\)$/, "");
}

/** Run pure-TS vibe-preflight directly in memory over a VirtualRepo. */
export function runPreflight(
  repo: VirtualRepo,
  today: string = utcToday(),
): { findings: RawFinding[]; tool: ToolRun } {
  const loaded: SourceFile[] = [];
  for (const path of repo.files) {
    const kind = fileKind(path);
    if (!kind) continue;
    const text = repo.readSync(path);
    if (text === undefined) continue;
    loaded.push({ path, text, kind });
  }

  // Skip grants-only advisory checks that require full Supabase Oct-2026 project-creation metadata, matching prelaunch-audit-report v0.8.1.
  const skipped = [
    ...(ruleGroups.breaking ?? []),
    ...(ruleGroups.concurrency ?? []),
    "grants-missing",
    "grant-broad",
    "grant-leak",
  ];
  const project = buildProject(repo.name, loaded, undefined, today);
  const result = scanProject(project, skipped);

  const findings: RawFinding[] = result.findings.map((f) => ({
    source: "vibe-preflight",
    rule: f.rule,
    toolSeverity: f.severity,
    message: f.message,
    location: { kind: "file", file: f.file, line: f.line },
    subject: subjectOf(f.message),
  }));

  return {
    findings,
    tool: {
      name: "vibe-preflight",
      version: PREFLIGHT_VERSION,
      command: `in-browser vibe-preflight (${loaded.length} files)`,
      status: "ok",
    },
  };
}

const SUPABASE_CLIENT_KEY = /SUPABASE\w*KEY/i;
const SERVER_KEY_WORD = /SERVICE|SECRET|ADMIN|ROLE|PRIVATE/i;

export interface PreflightFilter {
  findings: RawFinding[];
  archived: string[];
  notSecrets: string[];
}

const FLAG_NAME =
  /^(?:VITE_|NEXT_PUBLIC_|REACT_APP_|EXPO_PUBLIC_|PUBLIC_|NUXT_PUBLIC_)?(?:\w+_)?(?:DISABLE|ENABLE|SHOW|HIDE|ALLOW|REQUIRE|IS|HAS)_\w+$|_(?:ENABLED|DISABLED|LENGTH|MIN_LENGTH|MAX_LENGTH|POLICY)$/;
const PUBLIC_BY_DESIGN = /VAPID(?:_PUBLIC)?_KEY$/;

export async function filterPreflight(
  raws: RawFinding[],
  read: (path: string) => Promise<string | undefined>,
  archivedSql: RegExp,
): Promise<PreflightFilter> {
  const findings: RawFinding[] = [];
  const archived = new Set<string>();
  const notSecrets = new Set<string>();
  for (const raw of raws) {
    const file = raw.location.kind === "file" ? raw.location.file : undefined;
    if (file?.endsWith(".sql") && archivedSql.test(file)) {
      archived.add(file);
      continue;
    }
    const name = raw.subject ?? "";
    if (
      raw.rule === "public-env-secret" &&
      (FLAG_NAME.test(name) || (PUBLIC_BY_DESIGN.test(name) && !/PRIVATE/.test(name)))
    ) {
      notSecrets.add(name);
      continue;
    }
    if (
      raw.rule === "public-env-secret" &&
      file &&
      SUPABASE_CLIENT_KEY.test(name) &&
      !SERVER_KEY_WORD.test(name) &&
      /\bcreateClient\s*\(/.test((await read(file)) ?? "")
    ) {
      continue;
    }
    findings.push(raw);
  }
  return { findings, archived: [...archived].sort(), notSecrets: [...notSecrets].sort() };
}
