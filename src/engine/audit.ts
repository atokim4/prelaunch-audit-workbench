import type { VirtualRepo } from "../vfs/virtual-repo.ts";
import { countBySeverity, normalize } from "./normalize.ts";
import { applyUnifiedDiffToMap } from "./patches/diff.ts";
import { ARCHIVED_SQL, attachPatches, fixContext, MIGRATIONS_DIR, patchedMigrations } from "./patches/index.ts";
import type { SqlFile } from "./patches/sql.ts";
import { leaks, lostAccess, probeRls, PROBE_VERSION, type ProbeResult } from "./probe/rls-probe.ts";
import { isSchemaSql, probeSources } from "./probe/sources.ts";
import { supabaseEvidence } from "./probe/supabase-presence.ts";
import { markAdminGates } from "./scanners/admin-gate.ts";
import { expressWebhookFindings } from "./scanners/express.ts";
import { nestWebhookFindings } from "./scanners/nest.ts";
import { markPhi, runPhiScan } from "./scanners/phi.ts";
import { filterPreflight, runPreflight } from "./scanners/preflight.ts";
import { runReadiness2027Scan } from "./scanners/readiness-2027.ts";
import { mergeProbe, runRlsProbe, TABLE_RULES, toProof } from "./scanners/rls-probe.ts";
import { runSecretScan } from "./scanners/secrets.ts";
import { addStaticContext, dynamicRlsTables } from "./scanners/static-context.ts";
import { filterUnverifiedWebhooks } from "./scanners/webhook-context.ts";
import { detectShape, edgeConfigFindings } from "./shape.ts";
import type { AuditResult, PhiResult, Proof, RawFinding, ToolRun } from "./types.ts";

export type AuditStage =
  "detecting-shape" | "static-scanners" | "booting-pglite" | "generating-patches" | "verifying-patches" | "done";

export interface BrowserAuditOptions {
  name?: string;
  now?: Date;
  phi?: boolean;
  /** Skip the automated post-patch re-probe during initial scan when false (defaults to true). */
  verifyPatchesInPglite?: boolean;
  onProgress?: (stage: AuditStage, detail: string) => void;
}

const PHI_NOT_CHECKED = [
  "HIPAA compliance as a whole: this report finds technical gaps in the code and database policies. Compliance also needs a risk analysis, policies, staff training and signed Business Associate Agreements, and only a qualified person can sign it off. Nothing here is legal advice or HIPAA certification.",
  "Health data under column names the map does not know: PHI is found by names such as diagnosis, date_of_birth or mrn. Check the PHI map against your schema.",
  "Who reads health records: Postgres triggers log changes, not reads. Read logging needs pgaudit or server-side code.",
];

const LIVE_NOT_CHECKED =
  "The live hosted Supabase project: policies or grants changed directly in the Supabase dashboard and not saved as SQL migrations are invisible to a local repository scan. The behavioural probe executes your migrations in an in-browser Postgres (PGlite) sandbox.";

const ALWAYS_NOT_CHECKED = [
  "Business logic and authorization inside custom API routes, server actions and edge functions (beyond Stripe webhook verification and PHI vendor egress).",
  "Rate limiting, abuse and brute-force protection, and email/auth toggles in the Supabase dashboard.",
  "Manual penetration testing: every finding comes from static analysis, readiness checks, and an isolated in-browser PGlite behavioural probe.",
];

function notSupabaseProbe(files: number): Awaited<ReturnType<typeof runRlsProbe>> {
  return {
    tool: {
      name: "rls-probe",
      version: PROBE_VERSION,
      command: "in-browser PGlite rls-probe",
      status: "skipped",
      note: `Not run: the ${files} SQL schema file(s) belong to a plain Postgres database (no supabase/ folder, no @supabase package or Supabase roles in the SQL, no Supabase host in env files).`,
    },
    note: "Who can read and change each table: the database does not appear to be a Supabase Data API project, so its tables are not exposed directly to browsers via PostgREST.",
  };
}

function inferAppName(repo: VirtualRepo): string {
  const raw = repo.readSync("package.json");
  if (raw) {
    try {
      const pkg = JSON.parse(raw) as { name?: unknown };
      if (typeof pkg.name === "string" && pkg.name.trim()) return pkg.name.trim();
    } catch {
      // fall back to repo name
    }
  }
  return repo.name;
}

/** Auto-detect whether `--phi` health-data checks should be suggested or run when explicitly requested. */
export async function auditVirtualRepo(
  repo: VirtualRepo,
  options: BrowserAuditOptions = {},
): Promise<AuditResult> {
  const now = options.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  const progress = options.onProgress ?? (() => {});

  const tools: ToolRun[] = [];
  const raws: RawFinding[] = [];
  const notChecked = [...ALWAYS_NOT_CHECKED];

  progress("detecting-shape", `Inspecting ${repo.files.length} files in ${repo.name}…`);
  const ctx = await fixContext(repo, now);
  const shape = await detectShape(ctx.files, ctx.read);

  progress(
    "static-scanners",
    "Running static RLS, Stripe webhook, secret, and Dec-2026 / Jan-2027 readiness checks…",
  );
  const preflight = runPreflight(repo, today);
  const secrets = runSecretScan(repo);
  const readiness = runReadiness2027Scan(repo);

  const notSupabase = ctx.probeSql.length > 0 && !(await supabaseEvidence(ctx.files, ctx.read, ctx.schemaSql));
  if (!notSupabase && ctx.probeSql.length > 0) {
    progress(
      "booting-pglite",
      `Booting Postgres (PGlite WASM) and probing ${ctx.probeSql.length} SQL schema file(s) across multi-actor roles…`,
    );
  }
  let probe = notSupabase ? notSupabaseProbe(ctx.probeSql.length) : await runRlsProbe(ctx.probeSql);
  let tolerant = false;
  const wider = probeSources(ctx.schemaSql, true);
  if (probe.tool.status === "failed" && wider.length > ctx.probeSql.length) {
    const retry = await runRlsProbe(wider, true);
    if (retry.tool.status === "ok") {
      const added = wider.filter((f) => !ctx.probeSql.some((m) => m.path === f.path)).map((f) => f.path);
      probe = retry;
      tolerant = true;
      ctx.probeSql = wider;
      probe.tool.note =
        `${probe.tool.note ?? ""} supabase/migrations alone did not load (${probe.tool.note ?? ""}), so the probe ran again with ${added.join(", ")} loaded first.`.trim();
    }
  }
  if (probe.tool.status === "failed") {
    const firstNote = probe.tool.note ?? "";
    const retry = await runRlsProbe(ctx.probeSql, true);
    if (retry.tool.status === "ok") {
      probe = retry;
      tolerant = true;
      probe.tool.note =
        `${probe.tool.note ?? ""} The migrations did not load in strict order (${firstNote}), so the probe loaded them statement by statement.`.trim();
    }
  }

  const kept = await filterPreflight(preflight.findings, ctx.read, ARCHIVED_SQL);
  preflight.findings = kept.findings;
  if (kept.notSecrets.length) {
    notChecked.push(
      `Browser environment variables that are on/off settings or public by design (${kept.notSecrets.map((n) => `\`${n}\``).join(", ")}): not reported as secrets.`,
    );
  }
  if (kept.archived.length) {
    notChecked.push(
      `SQL in archive folders (${kept.archived.join(", ")}): treated as old copies that no longer run.`,
    );
  }

  const notSchema = preflight.findings.filter((f) => {
    if (!TABLE_RULES.has(f.rule) || f.location.kind !== "file" || !f.location.file.endsWith(".sql")) return false;
    if (!isSchemaSql(f.location.file)) return true;
    const table = (f.subject ?? "").replace(/^public\./i, "");
    const text =
      ctx.schemaSql.find((x) => x.path === (f.location.kind === "file" ? f.location.file : ""))?.text ?? "";
    return new RegExp(
      String.raw`create\s+(?:local\s+|global\s+)?temp(?:orary)?\s+table\s+(?:if\s+not\s+exists\s+)?(?:"?public"?\.)?"?${table.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"?[\s(]`,
      "i",
    ).test(text);
  });
  if (notSchema.length) {
    preflight.findings = preflight.findings.filter((f) => !notSchema.includes(f));
    notChecked.push(
      `Tables in non-schema SQL (docs, tests, scripts, seeds) or temporary tables (${[...new Set(notSchema.map((f) => `\`${f.subject ?? ""}\``))].join(", ")}): excluded.`,
    );
  }

  const dynamicRls = dynamicRlsTables(ctx.schemaSql);
  const covered = preflight.findings.filter(
    (f) => f.rule === "rls-disabled" && dynamicRls.has((f.subject ?? "").toLowerCase()),
  );
  if (covered.length) {
    preflight.findings = preflight.findings.filter((f) => !covered.includes(f));
  }

  const revoked = new Set(
    (probe.result?.definerFunctions ?? []).filter((f) => !f.anon).map((f) => `public.${f.name}`.toLowerCase()),
  );
  const notCallable = preflight.findings.filter(
    (f) => f.rule === "definer-function-anon" && revoked.has((f.subject ?? "").toLowerCase()),
  );
  if (notCallable.length) {
    preflight.findings = preflight.findings.filter((f) => !notCallable.includes(f));
    probe.tool.note =
      `${probe.tool.note ?? ""} ${notCallable.length} SECURITY DEFINER function(s) the static check flagged are not executable by anon once loaded (${notCallable.map((f) => `\`${f.subject ?? ""}\``).join(", ")}); suppressed.`.trim();
  }

  const probed = new Map((probe.result?.tables ?? []).filter((t) => !t.skipped).map((t) => [t.table, t]));
  const disproved = preflight.findings.filter((f) => {
    if (f.rule !== "rls-update-privileged-column") return false;
    const table = probed.get((f.subject ?? "").toLowerCase());
    const column = f.message.match(/including `(\w+)`/)?.[1];
    if (!table || !column || leaks(table).length) return false;
    const tries = table.checks.filter((c) => c.actor === "owner" && c.column);
    return (
      tries.some((c) => c.column === column) && tries.every((c) => c.refused || (c.rows === 0 && !c.inconclusive))
    );
  });
  if (disproved.length) {
    preflight.findings = preflight.findings.filter((f) => !disproved.includes(f));
  }

  for (const scannerRun of [preflight, secrets, readiness]) {
    raws.push(...scannerRun.findings);
    tools.push(scannerRun.tool);
  }
  tools.push(probe.tool);

  raws.push(...(await edgeConfigFindings(shape, ctx.read)));
  raws.push(...(await expressWebhookFindings(ctx.files, ctx.read, preflight.findings)));
  raws.push(...(await nestWebhookFindings(ctx.files, ctx.read)));
  const webhooks = await filterUnverifiedWebhooks(raws.splice(0), ctx.files, ctx.read);
  raws.push(...webhooks.findings);
  notChecked.push(...webhooks.notes);

  if (probe.result) raws.push(...mergeProbe(raws, probe.result, ctx.probeSql));
  if (probe.note) notChecked.unshift(probe.note);
  notChecked.push(LIVE_NOT_CHECKED);
  if (secrets.tool.note) notChecked.unshift(secrets.tool.note);

  let phi: PhiResult | undefined;
  if (options.phi) {
    const scan = await runPhiScan(
      ctx,
      (probe.result?.tables ?? []).filter((t) => !t.skipped),
    );
    tools.push(scan.tool);
    markPhi(raws, scan.result.tables);
    raws.push(...scan.findings);
    phi = scan.result;
    notChecked.push(...PHI_NOT_CHECKED);
  }

  addStaticContext(raws, ctx.schemaSql);
  markAdminGates(raws, ctx.schemaSql);

  progress("generating-patches", "Normalizing findings and synthesizing unified-diff patches…");
  const { findings } = normalize(repo, raws);
  const edits = await attachPatches(findings, ctx, repo);

  let matrix: Proof[] | undefined;
  if (probe.result) {
    matrix = probe.result.tables.filter((t) => !t.skipped).map(toProof);
    if (options.verifyPatchesInPglite !== false && edits.some((e) => e.path.endsWith(".sql"))) {
      progress("verifying-patches", "Applying verified SQL patches in PGlite and re-running multi-actor matrix…");
      const after = await probeRls(patchedMigrations(ctx.probeSql, edits), tolerant).catch(
        (error: unknown): ProbeResult => ({
          tables: [],
          migrations: 0,
          skippedExtensions: [],
          failedStatements: [],
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      const afterByTable = new Map(after.tables.map((t) => [t.table, t]));
      const offApi = new Set(
        findings.flatMap((f) => (f.patch?.verified && f.patch.offApi ? [f.patch.offApi] : [])),
      );
      if (after.error) {
        probe.tool.note = `${probe.tool.note ?? ""} Re-probe after patches failed: ${after.error}`.trim();
      } else {
        for (const proof of [...matrix, ...findings.flatMap((f) => (f.proof ? [f.proof] : []))]) {
          const table = afterByTable.get(proof.table);
          if (!table || table.skipped) continue;
          proof.afterPatches = leaks(table);
          proof.afterAccess = table.access;
          const lost = lostAccess(proof.access, table.access);
          const reads = lost.filter((a) => a.action === "select");
          const writes = lost.filter((a) => a.action === "update");
          if (offApi.has(proof.table)) proof.offApi = true;
          else if (reads.length) proof.lockedOut = reads;
          if (writes.length) proof.writesLost = writes;
        }
        const locked = [...new Set(matrix.filter((p) => p.lockedOut).map((p) => p.table))];
        if (locked.length) {
          probe.tool.status = "failed";
          probe.tool.note =
            `${probe.tool.note ?? ""} Patched re-probe detected lost owner read access on ${locked.join(", ")}.`.trim();
        }
      }
    }
  }

  progress("done", "Audit complete.");
  return {
    schema: "prelaunch-audit/v1",
    app: { name: options.name ?? inferAppName(repo), repo: repo.name, shape },
    generatedAt: now.toISOString(),
    counts: countBySeverity(findings),
    findings,
    tools,
    probe: matrix,
    ...(phi ? { phi } : {}),
    notChecked,
  };
}

export interface LiveReprobeOutcome {
  leaksBefore: number;
  leaksAfter: number;
  tablesProbed: number;
  positiveOwnerChecksPassed: number;
  lockedOutTables: string[];
  appliedDiffFiles: string[];
  beforeMatrix: Proof[];
  afterMatrix: Proof[];
  elapsedMs: number;
  error?: string;
}

/**
 * Live Re-Probe Patch Verifier:
 * Parses the generated SQL unified diff patches, applies them in memory over `repo`'s SQL migrations,
 * and runs the behavioural multi-actor PGlite probe on the patched schema to prove `N leaks -> 0 leaks` in <3s.
 */
export async function reprobeVirtualRepoWithDiffs(
  repo: VirtualRepo,
  unifiedDiffs: readonly string[],
  existingBeforeMatrix?: readonly Proof[],
): Promise<LiveReprobeOutcome> {
  const started = performance.now();
  const ctx = await fixContext(repo, new Date());
  if (ctx.probeSql.length === 0) {
    return {
      leaksBefore: 0,
      leaksAfter: 0,
      tablesProbed: 0,
      positiveOwnerChecksPassed: 0,
      lockedOutTables: [],
      appliedDiffFiles: [],
      beforeMatrix: [],
      afterMatrix: [],
      elapsedMs: Math.round(performance.now() - started),
      error: "No Supabase SQL migrations found in this repository to probe in PGlite.",
    };
  }

  // Build baseline map of all repo files so unified diffs can modify existing migrations or create new ones.
  let fileMap = new Map<string, string>(repo.files.map((p) => [p, repo.readSync(p) ?? ""]));
  const appliedSet = new Set<string>();
  const seenDiffs = new Set<string>();

  for (const rawDiff of unifiedDiffs) {
    const trimmed = rawDiff.trim();
    if (!trimmed || seenDiffs.has(trimmed)) continue;
    seenDiffs.add(trimmed);
    const nextMap = applyUnifiedDiffToMap(fileMap, trimmed);
    for (const [k, v] of nextMap.entries()) {
      if (fileMap.get(k) !== v && k.endsWith(".sql")) {
        appliedSet.add(k);
      }
    }
    fileMap = nextMap;
  }

  let beforeMatrix: Proof[];
  let tolerant = false;
  if (existingBeforeMatrix && existingBeforeMatrix.length > 0) {
    beforeMatrix = existingBeforeMatrix.map((p) => ({ ...p }));
  } else {
    let baseRun = await probeRls(ctx.probeSql, false);
    if (baseRun.error) {
      tolerant = true;
      baseRun = await probeRls(probeSources(ctx.schemaSql, true), true);
    }
    if (baseRun.error) {
      return {
        leaksBefore: 0,
        leaksAfter: 0,
        tablesProbed: 0,
        positiveOwnerChecksPassed: 0,
        lockedOutTables: [],
        appliedDiffFiles: [...appliedSet],
        beforeMatrix: [],
        afterMatrix: [],
        elapsedMs: Math.round(performance.now() - started),
        error: baseRun.error,
      };
    }
    beforeMatrix = baseRun.tables.filter((t) => !t.skipped).map(toProof);
  }

  // Assemble patched SQL list preserving original probeSql order + appending newly created migrations sorted.
  const basePaths = new Set(ctx.probeSql.map((m) => m.path));
  const patchedSql: SqlFile[] = ctx.probeSql.map((m) => ({
    path: m.path,
    text: fileMap.get(m.path) ?? m.text,
  }));
  const addedSqlPaths = [...fileMap.keys()]
    .filter((p) => !basePaths.has(p) && p.startsWith(`${MIGRATIONS_DIR}/`) && p.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));
  for (const addedPath of addedSqlPaths) {
    patchedSql.push({ path: addedPath, text: fileMap.get(addedPath) ?? "" });
  }

  let patchedRun = await probeRls(patchedSql, tolerant);
  if (patchedRun.error && !tolerant) {
    patchedRun = await probeRls(patchedSql, true);
  }
  if (patchedRun.error) {
    return {
      leaksBefore: beforeMatrix.reduce((sum, p) => sum + p.leaks.length, 0),
      leaksAfter: 0,
      tablesProbed: beforeMatrix.length,
      positiveOwnerChecksPassed: 0,
      lockedOutTables: [],
      appliedDiffFiles: [...appliedSet],
      beforeMatrix,
      afterMatrix: [],
      elapsedMs: Math.round(performance.now() - started),
      error: patchedRun.error,
    };
  }

  const afterMatrix = patchedRun.tables.filter((t) => !t.skipped).map(toProof);
  const afterByTable = new Map(patchedRun.tables.map((t) => [t.table, t]));
  const lockedOutTables: string[] = [];

  for (const beforeProof of beforeMatrix) {
    const afterTable = afterByTable.get(beforeProof.table);
    if (!afterTable || afterTable.skipped) continue;
    const lost = lostAccess(beforeProof.access, afterTable.access).filter((a) => a.action === "select");
    if (lost.length > 0) {
      lockedOutTables.push(beforeProof.table);
    }
  }

  const leaksBefore = beforeMatrix.reduce((sum, p) => sum + p.leaks.length, 0);
  const leaksAfter = afterMatrix.reduce((sum, p) => sum + p.leaks.length, 0);
  const positiveOwnerChecksPassed = afterMatrix.reduce(
    (sum, p) => sum + p.access.filter((a) => a.action === "select" && a.rows > 0).length,
    0,
  );

  return {
    leaksBefore,
    leaksAfter,
    tablesProbed: afterMatrix.length,
    positiveOwnerChecksPassed,
    lockedOutTables,
    appliedDiffFiles: [...appliedSet].sort(),
    beforeMatrix,
    afterMatrix,
    elapsedMs: Math.round(performance.now() - started),
  };
}
