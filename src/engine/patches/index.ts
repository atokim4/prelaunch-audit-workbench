import type { VirtualRepo } from "../../vfs/virtual-repo.ts";
import { probeSources } from "../probe/sources.ts";
import { fixNextJsDec2026Cve } from "../scanners/readiness-2027.ts";
import { SEVERITY_RANK, type Finding, type Patch } from "../types.ts";
import { applies, unifiedDiff, type FileEdit } from "./diff.ts";
import { FIXERS, probeLeak, type FixContext } from "./fixers.ts";
import type { SqlFile } from "./sql.ts";
import { tenantPatch } from "./tenancy.ts";

export const MIGRATIONS_DIR = "supabase/migrations";

const OWNER_FREE = new Set([
  "view-bypasses-rls",
  "rls-disabled",
  "auth-users-exposed",
  "definer-function-anon",
  "definer-search-path",
]);

export const ARCHIVED_SQL = /(?:^|\/)(?:archives?|archived|deprecated|old|backups?|legacy|unused)\//i;

function stamp(date: Date): string {
  return date.toISOString().replace(/[-:T]/g, "").slice(0, 14);
}

export async function fixContext(repo: VirtualRepo, now: Date): Promise<FixContext> {
  const files = repo.files;
  const read = repo.read;
  const migrationFiles = files.filter((f) => f.startsWith(`${MIGRATIONS_DIR}/`) && f.endsWith(".sql"));
  const migrations: SqlFile[] = [];
  for (const path of migrationFiles) {
    migrations.push({ path, text: (await read(path)) ?? "" });
  }
  const schemaSql: SqlFile[] = [];
  for (const path of files.filter((f) => f.endsWith(".sql") && !ARCHIVED_SQL.test(f))) {
    schemaSql.push({ path, text: (await read(path)) ?? "" });
  }

  const newest = migrationFiles
    .map((f) => f.slice(MIGRATIONS_DIR.length + 1).match(/^(\d{14})_/)?.[1])
    .filter((v): v is string => Boolean(v))
    .sort()
    .pop();
  let next = Math.max(
    now.getTime(),
    newest
      ? Date.parse(newest.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, "$1-$2-$3T$4:$5:$6Z")) + 1000
      : 0,
  );

  return {
    read,
    files,
    migrations,
    schemaSql,
    probeSql: probeSources(schemaSql),
    newMigration(slug) {
      const name = `${MIGRATIONS_DIR}/${stamp(new Date(next))}_${slug}.sql`;
      next += 1000;
      return name;
    },
  };
}

export async function attachPatches(findings: Finding[], ctx: FixContext, repo: VirtualRepo): Promise<FileEdit[]> {
  const verified: FileEdit[] = [];
  const tenantPatches = new Map<string, { id: string; patch: Patch }>();

  for (const finding of findings) {
    if (SEVERITY_RANK[finding.severity] < SEVERITY_RANK.medium) continue;
    const table = finding.proof?.tenant && finding.proof.leaks.length ? finding.proof.table : undefined;
    const shared = table ? tenantPatches.get(table) : undefined;
    if (shared) {
      finding.patch = { ...shared.patch, summary: `Same patch as ${shared.id}. ${shared.patch.summary}` };
      continue;
    }

    let draft = table ? tenantPatch(finding, ctx) : undefined;
    const fixer = FIXERS[finding.rule];
    if (!draft && fixer && (!table || OWNER_FREE.has(finding.rule))) {
      draft = await fixer(finding, ctx);
    }
    if (!draft && finding.rule === "nextjs-dec2026-cve") {
      draft = await fixNextJsDec2026Cve(finding, ctx.read);
    }
    if (!draft && !table && finding.proof?.leaks.length) {
      draft = await probeLeak(finding, ctx);
    }
    if (!draft) continue;

    const diff = await unifiedDiff(draft.edits);
    const ok = await applies(repo, draft.edits, diff);
    finding.patch = {
      diff,
      summary: draft.summary,
      caveats: draft.caveats,
      verified: ok,
      partial: draft.partial,
      ...(draft.offApi ? { offApi: draft.offApi } : {}),
    };
    if (table) tenantPatches.set(table, { id: finding.id, patch: finding.patch });
    if (ok) verified.push(...draft.edits);
  }
  return verified;
}

export function patchedMigrations(migrations: SqlFile[], edits: readonly FileEdit[]): SqlFile[] {
  const byPath = new Map(migrations.map((m) => [m.path, m.text]));
  for (const edit of edits) {
    if ((edit.path.startsWith(`${MIGRATIONS_DIR}/`) || byPath.has(edit.path)) && edit.path.endsWith(".sql")) {
      byPath.set(edit.path, edit.after);
    }
  }
  return [...byPath].map(([path, text]) => ({ path, text }));
}
