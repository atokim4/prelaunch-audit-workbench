import type { LiveReprobeOutcome } from "../engine/audit.ts";
import { plainRisk } from "../engine/rubric.ts";
import {
  SEVERITIES,
  type Action,
  type AccessVerdict,
  type Actor,
  type AuditResult,
  type Effort,
  type Finding,
  type PhiResult,
  type ProbeCheck,
  type Proof,
  type Severity,
} from "../engine/types.ts";
import type { VirtualRepo } from "../vfs/virtual-repo.ts";
import { ICONS } from "./icons.ts";

export type MatrixMode = "before" | "after";
export type FindingFilter = "all" | Severity | "patched" | "readiness";

export interface ReportViewState {
  result: AuditResult;
  repo: VirtualRepo;
  isSample: boolean;
  sampleTitle?: string;
  sampleSummary?: string;
  sampleDisclaimer?: string;
  hipaaDisclaimer?: string;
  matrixMode: MatrixMode;
  findingFilter: FindingFilter;
  searchQuery: string;
  liveReprobe?: LiveReprobeOutcome;
  isRunningAudit: boolean;
  isRunningReprobe: boolean;
  progressText?: string;
  lastAuditMs?: number;
  inspectorOpen: boolean;
  selectedFilePath?: string;
}

export const esc = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch,
  );

const inlineCode = (value: string): string => esc(value).replace(/`([^`]+)`/g, "<code>$1</code>");

const SEV_LABEL: Record<Severity, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
};

const EFFORT_HOURS: Record<Effort, [number, number]> = {
  "under 1 hour": [0.5, 1],
  "1-4 hours": [1, 4],
  "half a day to a day": [4, 8],
};

export function totalEffortHours(findings: readonly Finding[]): [number, number] {
  return findings.reduce<[number, number]>(
    ([lo, hi], f) => [lo + EFFORT_HOURS[f.effort][0], hi + EFFORT_HOURS[f.effort][1]],
    [0, 0],
  );
}

function formatHours([lo, hi]: [number, number]): string {
  if (hi === 0) return "0 h";
  const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  return `${fmt(lo)}–${fmt(hi)} h`;
}

function renderDiffHtml(diff: string): string {
  const lines = diff
    .replace(/\n$/, "")
    .split("\n")
    .filter((line) => !line.startsWith("diff --git") && !line.startsWith("new file mode"));
  const spans = lines.map((line) => {
    const cls =
      line.startsWith("+++") || line.startsWith("---")
        ? "diff-file"
        : line.startsWith("@@")
          ? "diff-hunk"
          : line.startsWith("+")
            ? "diff-add"
            : line.startsWith("-")
              ? "diff-del"
              : "diff-ctx";
    return `<span class="diff-line ${cls}">${esc(line) || " "}</span>`;
  });
  return `<pre class="diff-block"><code>${spans.join("\n")}</code></pre>`;
}

function ownershipCaption(proof: Proof): string {
  if (proof.tenant) {
    const via = proof.tenant.via;
    if (via.kind === "tenant") return `organization table (${esc(proof.tenant.tenantKey)})`;
    if (via.kind === "members")
      return `membership (${esc(proof.tenant.members.tenantColumn)}, ${esc(proof.tenant.members.userColumn)})`;
    if (via.kind === "column") return `org via <code>${esc(via.column)}</code>`;
    return `org via <code>${esc(via.column)}</code> → <code>${esc(via.parent)}</code>`;
  }
  if (proof.ownerColumns.length > 0) {
    return `owner: <code>${proof.ownerColumns.map(esc).join("</code>, <code>")}</code>`;
  }
  if (proof.ownedVia) {
    return `via <code>${esc(proof.ownedVia.column)}</code> → <code>${esc(proof.ownedVia.parent)}</code>`;
  }
  return "shared table (no user owner column)";
}

function verdictAfterFor(proof: Proof, liveAfter?: Proof): AccessVerdict {
  if (liveAfter) return liveAfter.verdict;
  if (proof.offApi) return "protected";
  if (proof.lockedOut && proof.lockedOut.length > 0) return "locked";
  if (proof.afterPatches !== undefined) {
    return proof.afterPatches.length > 0 ? "leak" : proof.verdict === "shared" ? "shared" : "protected";
  }
  return proof.verdict;
}

const VERDICT_LABEL: Record<AccessVerdict, string> = {
  leak: "Leaking",
  protected: "Protected",
  locked: "Locked",
  shared: "Shared",
  untested: "Untested",
};

function matrixActorCell(
  checks: readonly ProbeCheck[],
  leaks: readonly ProbeCheck[],
  actor: Actor,
  actions: readonly Action[],
): string {
  const actorChecks = checks.filter(
    (c) => c.actor === actor && actions.includes(c.action) && !c.column && !c.scenario,
  );
  const specialChecks = checks.filter((c) => c.actor === actor && (Boolean(c.column) || Boolean(c.scenario)));
  const all = [...actorChecks, ...specialChecks];
  if (all.length === 0) {
    return `<td class="mx-cell mx-na" title="Not applicable for this table">–</td>`;
  }

  const leaked = all.filter((c) =>
    leaks.some(
      (l) => l.actor === c.actor && l.action === c.action && l.column === c.column && l.scenario === c.scenario,
    ),
  );

  if (leaked.length > 0) {
    const tags = leaked.map((c) => {
      if (c.column) return `set ${c.column}`;
      if (c.scenario === "self-join") return "self-join";
      if (c.scenario === "move-tenant") return "move-org";
      if (c.action === "insert") return "insert";
      return `${c.action} ${c.rows}/${c.of}`;
    });
    return `<td class="mx-cell mx-leak"><span class="mx-pill mx-pill-leak">${esc(tags.join(", "))}</span></td>`;
  }

  const inconclusive = all.every((c) => Boolean(c.inconclusive));
  if (inconclusive) {
    return `<td class="mx-cell mx-unk" title="${esc(all[0]?.inconclusive ?? "Constraint prevented test")}">?</td>`;
  }

  return `<td class="mx-cell mx-ok"><span class="mx-pill mx-pill-ok">0 / blocked</span></td>`;
}

function positiveAccessCell(proof: Proof, mode: MatrixMode, liveAfter?: Proof): string {
  if (mode === "after" && proof.offApi) {
    return `<td class="mx-cell mx-ok"><span class="mx-pill mx-pill-ok">Revoked from API</span></td>`;
  }
  const list = mode === "after" ? (liveAfter?.access ?? proof.afterAccess ?? proof.access) : proof.access;
  const ownerRead = list.find((a) => a.who === "owner" && a.action === "select");
  if (!ownerRead || ownerRead.of === 0) {
    return `<td class="mx-cell mx-na">shared</td>`;
  }
  if (ownerRead.inconclusive) {
    return `<td class="mx-cell mx-unk" title="${esc(ownerRead.inconclusive)}">?</td>`;
  }
  if (ownerRead.rows > 0) {
    return `<td class="mx-cell mx-ok"><span class="mx-pill mx-pill-ok">Owner ${ownerRead.rows}/${ownerRead.of} OK</span></td>`;
  }
  return `<td class="mx-cell mx-warn"><span class="mx-pill mx-pill-warn">0/${ownerRead.of} locked</span></td>`;
}

function renderAccessMatrix(state: ReportViewState): string {
  const probe = state.result.probe;
  if (!probe || probe.length === 0) {
    return "";
  }

  const hasTenancy = probe.some((p) => Boolean(p.tenant));
  const hasAfterPrecomputed = probe.some((p) => p.afterPatches !== undefined);
  const liveAfterMap = new Map((state.liveReprobe?.afterMatrix ?? []).map((p) => [p.table, p]));

  const leaksBefore = probe.reduce((sum, p) => sum + p.leaks.length, 0);
  const leaksAfter = state.liveReprobe
    ? state.liveReprobe.leaksAfter
    : probe.reduce((sum, p) => sum + (p.afterPatches?.length ?? 0), 0);

  const sqlPatchDiffs = state.result.findings
    .filter((f) => f.patch?.verified && /\.sql\b/.test(f.patch.diff))
    .map((f) => f.patch!.diff);
  const uniqueSqlPatches = new Set(sqlPatchDiffs).size;

  const actions: Action[] = ["select", "insert", "update", "delete"];

  const rowsHtml = probe
    .map((proof) => {
      const liveAfter = liveAfterMap.get(proof.table);
      const isAfter = state.matrixMode === "after" && (Boolean(liveAfter) || proof.afterPatches !== undefined);
      const activeChecks = isAfter && liveAfter ? liveAfter.checks : proof.checks;
      const activeLeaks = isAfter ? (liveAfter?.leaks ?? proof.afterPatches ?? []) : proof.leaks;
      const activeVerdict = isAfter ? verdictAfterFor(proof, liveAfter) : proof.verdict;

      const policySummary =
        proof.policies.length === 0
          ? `<p class="policy-empty">No RLS policies declared on <code>${esc(proof.table)}</code>.</p>`
          : `<ul class="policy-list">${proof.policies
              .map(
                (pol) =>
                  `<li><code>${esc(pol.name)}</code> <span class="pol-meta">(${esc(pol.command.toUpperCase())} · to ${esc(pol.roles.join(", "))})</span>${
                    pol.using ? ` — USING <code>${esc(pol.using)}</code>` : ""
                  }${pol.withCheck ? ` · WITH CHECK <code>${esc(pol.withCheck)}</code>` : ""}</li>`,
              )
              .join("")}</ul>`;

      return `
        <tr class="mx-row mx-verdict-${activeVerdict}">
          <th scope="row" class="mx-table-col">
            <details class="mx-details">
              <summary>
                <span class="mx-table-name">${esc(proof.table.replace(/^public\./, ""))}</span>
                <span class="mx-rel-kind">${esc(proof.kind)}</span>
              </summary>
              <div class="mx-drawer">
                <div class="mx-owner-note">${ownershipCaption(proof)}</div>
                ${policySummary}
              </div>
            </details>
          </th>
          <td class="mx-cell">
            <span class="verdict-tag verdict-${activeVerdict}">${VERDICT_LABEL[activeVerdict]}</span>
          </td>
          ${matrixActorCell(activeChecks, activeLeaks, "anon", actions)}
          ${matrixActorCell(activeChecks, activeLeaks, "other-user", actions)}
          ${hasTenancy ? matrixActorCell(activeChecks, activeLeaks, "non-member", actions) : ""}
          ${matrixActorCell(activeChecks, activeLeaks, "owner", ["update"])}
          ${positiveAccessCell(proof, isAfter ? "after" : "before", liveAfter)}
        </tr>
      `;
    })
    .join("");

  const reprobeBanner = state.liveReprobe
    ? state.liveReprobe.error
      ? `<div class="reprobe-status reprobe-err" role="alert">${ICONS.alert}<span>Live PGlite re-probe error: ${esc(state.liveReprobe.error)}</span></div>`
      : `<div class="reprobe-status reprobe-ok" role="status" data-testid="live-reprobe-banner">
          ${ICONS.verify}
          <div>
            <strong>Live PGlite Patch Verification Passed in ${state.liveReprobe.elapsedMs} ms:</strong>
            <span>${state.liveReprobe.leaksBefore} adversarial leaks → <strong>${state.liveReprobe.leaksAfter} leaks</strong> across ${state.liveReprobe.tablesProbed} relations (${state.liveReprobe.positiveOwnerChecksPassed} positive legitimate-owner reads preserved; ${state.liveReprobe.appliedDiffFiles.length} SQL migration file(s) patched in WebAssembly Postgres).</span>
          </div>
        </div>`
    : "";

  return `
    <section class="dossier-section" id="access-matrix-section" aria-labelledby="matrix-heading">
      <div class="section-head">
        <div>
          <h3 id="matrix-heading">Behavioural Role × Table Access Matrix (PGlite Postgres 18)</h3>
          <p class="section-desc">
            Each cell is a real SQL transaction executed inside WebAssembly Postgres against seeded rows of User A${
              hasTenancy ? " (member of Organization A)" : ""
            }, then rolled back. Click any table name to inspect its loaded RLS policies.
          </p>
        </div>
        <div class="matrix-controls no-print">
          ${
            hasAfterPrecomputed || state.liveReprobe
              ? `<div class="segmented" role="group" aria-label="Access matrix patch state">
                  <button type="button" class="seg-btn ${state.matrixMode === "before" ? "is-active" : ""}" data-action="matrix-mode" data-mode="before">
                    Before Patches (${leaksBefore} leaks)
                  </button>
                  <button type="button" class="seg-btn ${state.matrixMode === "after" ? "is-active" : ""}" data-action="matrix-mode" data-mode="after">
                    After Patches (${leaksAfter} leaks)
                  </button>
                </div>`
              : ""
          }
          ${
            uniqueSqlPatches > 0
              ? `<button
                  type="button"
                  class="btn btn-verify"
                  data-action="live-reprobe"
                  data-testid="btn-live-reprobe"
                  ${state.isRunningReprobe || state.isRunningAudit ? "disabled" : ""}
                >
                  ${ICONS.play}
                  <span>${
                    state.isRunningReprobe
                      ? "Applying Diffs in PGlite…"
                      : `Apply ${uniqueSqlPatches} SQL Patch${uniqueSqlPatches === 1 ? "" : "es"} & Re-Probe Live`
                  }</span>
                </button>`
              : ""
          }
        </div>
      </div>

      ${reprobeBanner}

      <div class="table-scroll">
        <table class="access-matrix" data-testid="access-matrix-table">
          <thead>
            <tr>
              <th scope="col">Relation</th>
              <th scope="col">Verdict</th>
              <th scope="col">Visitor (<code>anon</code>)</th>
              <th scope="col">${hasTenancy ? "Admin of Org B" : "Second User B"}</th>
              ${hasTenancy ? `<th scope="col">Signed-In Non-Member</th>` : ""}
              <th scope="col">${hasTenancy ? "Member Escalation" : "Self-Upgrade / Role"}</th>
              <th scope="col">Legitimate Owner</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderPhiSection(phi: PhiResult | undefined): string {
  if (!phi) return "";

  const tableRows = phi.tables
    .map((t) => {
      const cols = t.columns.map((c) => `<code class="phi-col phi-${c.kind}">${esc(c.name)}</code>`).join(" ");
      const accessStatus = t.readBy?.length
        ? `<span class="mx-pill mx-pill-leak">Readable by ${esc(t.readBy.join(", "))}</span>`
        : t.locked
          ? `<span class="mx-pill mx-pill-warn">Locked (0 owner rows)</span>`
          : t.untested
            ? `<span class="mx-pill">${esc(t.untested)}</span>`
            : `<span class="mx-pill mx-pill-ok">Owner-only in probe</span>`;
      const auditBadge = t.audited
        ? `<span class="mx-pill mx-pill-ok">Audit trigger found</span>`
        : `<span class="mx-pill mx-pill-warn">No write audit trigger</span>`;
      return `
        <tr>
          <td><code>${esc(t.table)}</code> <span class="mx-rel-kind">${esc(t.relation)}</span></td>
          <td>${cols}</td>
          <td>${accessStatus}</td>
          <td>${auditBadge}</td>
        </tr>
      `;
    })
    .join("");

  const controlRows = phi.controls
    .map((c) => {
      const badgeCls = c.status === "ok" ? "mx-pill-ok" : c.status === "gap" ? "mx-pill-leak" : "mx-pill-warn";
      const badgeText =
        c.status === "ok" ? "Pass in repo" : c.status === "gap" ? "Technical gap" : "Confirm in dashboard";
      return `
        <tr>
          <td><strong>${esc(c.control)}</strong> <span class="mx-rel-kind">${esc(c.where)}</span></td>
          <td><span class="mx-pill ${badgeCls}">${badgeText}</span></td>
          <td>${inlineCode(c.detail)}</td>
        </tr>
      `;
    })
    .join("");

  return `
    <section class="dossier-section" aria-labelledby="phi-heading">
      <div class="section-head">
        <div>
          <h3 id="phi-heading">Protected Health Information (PHI) Surface &amp; Technical Gap Map</h3>
          <p class="section-desc">
            Maps clinical and patient-identifier columns detected in SQL migrations and generated types, paired with customer-side technical controls from Supabase's shared-responsibility checklist. This lists technical code gaps, not HIPAA compliance certification.
          </p>
        </div>
      </div>

      ${
        phi.tables.length > 0
          ? `<div class="table-scroll">
              <table class="access-matrix">
                <thead>
                  <tr>
                    <th scope="col">PHI Relation</th>
                    <th scope="col">Detected Health &amp; Identifier Columns</th>
                    <th scope="col">PGlite Read Isolation</th>
                    <th scope="col">Mutation Audit Trail</th>
                  </tr>
                </thead>
                <tbody>${tableRows}</tbody>
              </table>
            </div>`
          : ""
      }

      <div class="table-scroll phi-controls-wrap">
        <table class="access-matrix">
          <thead>
            <tr>
              <th scope="col">Customer-Side Technical Safeguard</th>
              <th scope="col">Status</th>
              <th scope="col">Observed Evidence</th>
            </tr>
          </thead>
          <tbody>${controlRows}</tbody>
        </table>
      </div>
    </section>
  `;
}

function renderFileInspector(state: ReportViewState): string {
  if (!state.inspectorOpen) return "";
  const files = state.repo.files;
  const activePath =
    state.selectedFilePath && state.repo.has(state.selectedFilePath) ? state.selectedFilePath : files[0];
  const content = activePath ? (state.repo.readSync(activePath) ?? "") : "";

  return `
    <section class="file-inspector no-print" aria-label="Inspected repository files" data-testid="file-inspector">
      <div class="inspector-bar">
        <div class="inspector-title">
          ${ICONS.fileText}
          <strong>Audited Source Tree (${files.length} files in browser memory · 0 bytes uploaded)</strong>
        </div>
        <div class="inspector-actions">
          <button type="button" class="btn btn-quiet" data-action="load-into-paste">
            ${ICONS.code}
            <span>Copy SQL + Route into Paste Editor</span>
          </button>
          <button type="button" class="btn btn-quiet" data-action="toggle-inspector">Close</button>
        </div>
      </div>
      <div class="inspector-grid">
        <div class="inspector-list" role="listbox" aria-label="Repository files">
          ${files
            .map(
              (f) =>
                `<button type="button" class="file-item ${f === activePath ? "is-selected" : ""}" data-action="select-file" data-path="${esc(f)}">${esc(f)}</button>`,
            )
            .join("")}
        </div>
        <div class="inspector-code">
          <div class="inspector-code-head"><code>${esc(activePath ?? "")}</code></div>
          <pre><code>${esc(content)}</code></pre>
        </div>
      </div>
    </section>
  `;
}

function renderFindingItem(finding: Finding, index: number): string {
  const loc =
    finding.location.kind === "file" ? `${finding.location.file}:${finding.location.line}` : finding.location.url;
  const isReadiness = finding.source === "readiness-2027";
  const openByDefault = index < 3 || finding.severity === "critical";

  return `
    <article class="finding-card sev-border-${finding.severity}" id="${esc(finding.id)}" data-testid="finding-card">
      <header class="finding-head">
        <div class="finding-badges">
          <span class="finding-id">${esc(finding.id)}</span>
          <span class="sev-badge sev-${finding.severity}">${SEV_LABEL[finding.severity]}</span>
          ${
            finding.cwe
              ? `<span class="meta-chip" title="${esc(finding.cwe.name)}">CWE-${finding.cwe.id}</span>`
              : ""
          }
          ${isReadiness ? `<span class="meta-chip chip-readiness">Dec 2026 / Jan 2027 Readiness</span>` : ""}
          ${finding.patch?.verified ? `<span class="meta-chip chip-patched">Verified Diff Patch</span>` : ""}
          ${
            finding.phi?.length
              ? `<span class="meta-chip chip-phi">PHI: ${esc(finding.phi.slice(0, 4).join(", "))}</span>`
              : ""
          }
        </div>
        <div class="finding-loc">
          <code>${esc(loc)}</code>
          <span class="effort-tag">Est. ${esc(finding.effort)}</span>
        </div>
      </header>

      <h4 class="finding-title">${esc(finding.title)}</h4>
      <p class="finding-why">${inlineCode(finding.whyItMatters)}</p>

      <div class="finding-evidence">
        <strong>Measured evidence:</strong> ${inlineCode(finding.evidence)}
      </div>

      ${finding.snippet ? `<pre class="code-snippet"><code>${esc(finding.snippet)}</code></pre>` : ""}

      <div class="finding-fix">
        <strong>Remediation:</strong> ${inlineCode(finding.fix)}
      </div>

      ${
        finding.patch
          ? `<details class="patch-details" ${openByDefault ? "open" : ""}>
              <summary>
                <span>Unified Diff Patch ${finding.patch.verified ? "(verified in-memory)" : "(draft — review context)"}: ${inlineCode(finding.patch.summary)}</span>
                <button type="button" class="btn-copy-diff no-print" data-action="copy-diff" data-finding-id="${esc(finding.id)}">Copy diff</button>
              </summary>
              ${renderDiffHtml(finding.patch.diff)}
              ${
                finding.patch.caveats.length > 0
                  ? `<ul class="patch-caveats">${finding.patch.caveats.map((c) => `<li>${inlineCode(c)}</li>`).join("")}</ul>`
                  : ""
              }
            </details>`
          : ""
      }
    </article>
  `;
}

export function renderReportSheet(state: ReportViewState): string {
  const { result } = state;
  const hours = totalEffortHours(result.findings);
  const verifiedPatchCount = result.findings.filter((f) => f.patch?.verified).length;
  const readinessCount = result.findings.filter((f) => f.source === "readiness-2027").length;
  const probe = result.probe ?? [];
  const leaksBefore = probe.reduce((sum, p) => sum + p.leaks.length, 0);
  const leaksAfter = state.liveReprobe
    ? state.liveReprobe.leaksAfter
    : probe.some((p) => p.afterPatches !== undefined)
      ? probe.reduce((sum, p) => sum + (p.afterPatches?.length ?? 0), 0)
      : undefined;

  const topPlainRisks = result.findings
    .filter((f) => f.severity === "critical" || f.severity === "high")
    .slice(0, 5);

  const query = state.searchQuery.trim().toLowerCase();
  const filteredFindings = result.findings.filter((f) => {
    if (state.findingFilter === "patched" && !f.patch) return false;
    if (state.findingFilter === "readiness" && f.source !== "readiness-2027") return false;
    if (
      state.findingFilter !== "all" &&
      state.findingFilter !== "patched" &&
      state.findingFilter !== "readiness" &&
      f.severity !== state.findingFilter
    ) {
      return false;
    }
    if (!query) return true;
    const hay = `${f.id} ${f.title} ${f.rule} ${f.evidence} ${
      f.location.kind === "file" ? f.location.file : f.location.url
    } ${f.cwe ? `CWE-${f.cwe.id} ${f.cwe.name}` : ""}`.toLowerCase();
    return hay.includes(query);
  });

  const formattedDate = new Date(result.generatedAt).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

  return `
    <div class="report-sheet" data-testid="report-sheet">
      <div class="honesty-strip" data-testid="honesty-disclaimer">
        <div class="honesty-line">
          <strong>${
            state.isSample
              ? "Sample run on my own deliberately broken demo app, not a client project."
              : `Local browser audit of "${esc(state.repo.name)}" (${state.repo.files.length} files · ${
                  state.repo.outboundRequests === 0
                    ? "0 network requests · 0 bytes uploaded"
                    : `${state.repo.outboundRequests} read-only GitHub GET requests · 0 bytes uploaded`
                }).`
          }</strong>
          <span>${
            state.sampleDisclaimer && !state.sampleDisclaimer.startsWith("Sample run on my own")
              ? esc(state.sampleDisclaimer)
              : state.isSample
                ? "All records, accounts, organizations, and patient rows are synthetic test fixtures."
                : "Executed inside your browser tab with WebAssembly Postgres (PGlite)."
          }</span>
        </div>
        ${
          result.phi || state.hipaaDisclaimer
            ? `<div class="honesty-phi-line" data-testid="hipaa-disclaimer">
                <strong>Scope notice (health data):</strong> Finds technical gaps in code and database policies, not HIPAA compliance certification or legal sign-off.
              </div>`
            : ""
        }
      </div>

      <header class="dossier-cover">
        <div class="cover-main">
          <h2 class="report-title">${esc(state.sampleTitle ?? result.app.name)}</h2>
          <p class="report-sub">
            <span>Framework: <strong>${esc(result.app.shape.label)}</strong></span>
            <span class="dot-sep">·</span>
            <span>SQL migrations: <strong>${result.app.shape.migrations}</strong></span>
            ${
              result.app.shape.edgeFunctions.length > 0
                ? `<span class="dot-sep">·</span><span>Edge Functions: <strong>${result.app.shape.edgeFunctions.length}</strong></span>`
                : ""
            }
            <span class="dot-sep">·</span>
            <span>Audited: <strong>${esc(formattedDate)}</strong></span>
            ${
              state.lastAuditMs !== undefined
                ? `<span class="dot-sep">·</span><span>Live PGlite run: <strong>${state.lastAuditMs} ms</strong></span>`
                : ""
            }
          </p>
          ${state.sampleSummary ? `<p class="report-note">${esc(state.sampleSummary)}</p>` : ""}
        </div>

        <div class="report-actions no-print">
          <button
            type="button"
            class="btn btn-secondary"
            data-action="rerun-pglite"
            data-testid="btn-rerun-pglite"
            ${state.isRunningAudit || state.isRunningReprobe ? "disabled" : ""}
          >
            ${ICONS.database}
            <span>${state.isRunningAudit ? "Running PGlite…" : "Re-run Live in PGlite"}</span>
          </button>
          <button type="button" class="btn btn-quiet" data-action="toggle-inspector" data-testid="btn-inspect-files">
            ${ICONS.fileText}
            <span>${state.inspectorOpen ? "Hide Files" : `Inspect Files (${state.repo.files.length})`}</span>
          </button>
          <button type="button" class="btn btn-quiet" data-action="print-report" data-testid="btn-print-pdf">
            ${ICONS.print}
            <span>Print / Save PDF</span>
          </button>
          ${
            verifiedPatchCount > 0
              ? `<button type="button" class="btn btn-quiet" data-action="download-patches">
                  ${ICONS.download}
                  <span>.patch (${verifiedPatchCount})</span>
                </button>`
              : ""
          }
          <button type="button" class="btn btn-quiet" data-action="download-json">
            ${ICONS.download}
            <span>JSON</span>
          </button>
        </div>
      </header>

      ${
        state.progressText
          ? `<div class="live-progress-bar no-print" role="status" aria-live="polite">
              <span class="pulse-dot"></span>
              <span>${esc(state.progressText)}</span>
            </div>`
          : ""
      }

      ${renderFileInspector(state)}

      <section class="summary-ledger" aria-label="Executive audit summary">
        <div class="sev-strip">
          ${SEVERITIES.map(
            (sev) => `
            <div class="sev-cell sev-cell-${sev}">
              <span class="sev-count">${result.counts[sev]}</span>
              <span class="sev-name">${SEV_LABEL[sev]}</span>
            </div>
          `,
          ).join("")}
          <div class="sev-cell">
            <span class="sev-count">${
              leaksAfter !== undefined ? `${leaksBefore}→${leaksAfter}` : String(leaksBefore)
            }</span>
            <span class="sev-name">PGlite Row Leaks</span>
          </div>
          <div class="sev-cell">
            <span class="sev-count">${verifiedPatchCount}</span>
            <span class="sev-name">Verified Patches</span>
          </div>
          <div class="sev-cell">
            <span class="sev-count">${esc(formatHours(hours))}</span>
            <span class="sev-name">Est. Fix Effort</span>
          </div>
        </div>

        ${
          topPlainRisks.length > 0
            ? `<div class="exec-plain">
                <h3>What breaks or leaks before launch (in plain words)</h3>
                <ul class="plain-risk-list">
                  ${topPlainRisks
                    .map(
                      (f) =>
                        `<li><a href="#${esc(f.id)}" class="risk-ref">${esc(f.id)}</a> <span class="sev-inline sev-${f.severity}">${SEV_LABEL[f.severity]}</span> — ${esc(plainRisk(f))}</li>`,
                    )
                    .join("")}
                </ul>
              </div>`
            : `<div class="exec-plain exec-clean">
                <h3>No critical or high-severity issues detected in scanned files</h3>
                <p>Review medium/low hygiene notes and confirm live Supabase dashboard policies match your saved SQL migrations.</p>
              </div>`
        }
      </section>

      ${renderAccessMatrix(state)}
      ${renderPhiSection(result.phi)}

      <section class="dossier-section" aria-labelledby="findings-heading">
        <div class="section-head">
          <div>
            <h3 id="findings-heading">Findings &amp; Verified Unified-Diff Patches (${result.findings.length})</h3>
            <p class="section-desc">
              Ordered by severity and file location. Every generated SQL and webhook diff was checked against the audited source tree in memory.
            </p>
          </div>

          <div class="filter-bar no-print">
            <div class="filter-pills" role="group" aria-label="Filter findings">
              <button type="button" class="pill ${state.findingFilter === "all" ? "is-active" : ""}" data-action="filter-findings" data-filter="all">All (${result.findings.length})</button>
              ${SEVERITIES.filter((s) => result.counts[s] > 0)
                .map(
                  (s) =>
                    `<button type="button" class="pill ${state.findingFilter === s ? "is-active" : ""}" data-action="filter-findings" data-filter="${s}">${SEV_LABEL[s]} (${result.counts[s]})</button>`,
                )
                .join("")}
              ${
                verifiedPatchCount > 0
                  ? `<button type="button" class="pill ${state.findingFilter === "patched" ? "is-active" : ""}" data-action="filter-findings" data-filter="patched">With Patch (${verifiedPatchCount})</button>`
                  : ""
              }
              ${
                readinessCount > 0
                  ? `<button type="button" class="pill ${state.findingFilter === "readiness" ? "is-active" : ""}" data-action="filter-findings" data-filter="readiness">2027 Readiness (${readinessCount})</button>`
                  : ""
              }
            </div>
            <input
              type="search"
              class="finding-search"
              placeholder="Filter by table, CWE, rule, or file…"
              aria-label="Search findings"
              value="${esc(state.searchQuery)}"
              data-input="finding-search"
            />
          </div>
        </div>

        <div class="findings-stack">
          ${
            filteredFindings.length > 0
              ? filteredFindings.map((f, i) => renderFindingItem(f, i)).join("")
              : `<p class="empty-filter">No findings match the current filter. <button type="button" class="link-btn" data-action="reset-filter">Show all ${result.findings.length} findings</button>.</p>`
          }
        </div>
      </section>

      <section class="dossier-section appendix-section" aria-labelledby="scope-heading">
        <h3 id="scope-heading">Audit Passes &amp; Explicit Scope Boundaries</h3>
        <div class="appendix-grid">
          <div>
            <h4>Executed Passes</h4>
            <ul class="tool-run-list">
              ${result.tools
                .map(
                  (t) =>
                    `<li><strong>${esc(t.name)}</strong> <code>${esc(t.version)}</code> — <span class="tool-status status-${t.status}">${esc(t.status)}</span>${
                      t.note ? `<div class="tool-note">${inlineCode(t.note)}</div>` : ""
                    }</li>`,
                )
                .join("")}
            </ul>
          </div>
          <div>
            <h4>What This Automated Report Does Not Check</h4>
            <ul class="not-checked-list">
              ${result.notChecked.map((item) => `<li>${inlineCode(item)}</li>`).join("")}
            </ul>
          </div>
        </div>
      </section>
    </div>
  `;
}
