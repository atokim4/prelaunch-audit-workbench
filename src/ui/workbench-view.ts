import type { AttributionConfig } from "../attribution/router.ts";
import { SAMPLE_CATALOG, type SampleId } from "../samples/index.ts";
import type { GitHubRateLimit } from "../vfs/github-ingest.ts";
import type { PasteDraft } from "../vfs/paste-ingest.ts";
import { ICONS } from "./icons.ts";
import { esc, renderReportSheet, type ReportViewState } from "./report-view.ts";

export type IngestTab = "folder" | "zip" | "github" | "paste";

export interface WorkbenchAppState {
  activeSampleId: SampleId | null;
  ingestOpen: boolean;
  ingestTab: IngestTab;
  phiEnabled: boolean;
  githubInput: string;
  githubRate?: GitHubRateLimit;
  pasteDraft: Required<
    Pick<PasteDraft, "projectName" | "migrationPath" | "migrationSql" | "routePath" | "routeCode" | "packageJson">
  >;
  ingestError?: string;
  dragOver: boolean;
  attribution: AttributionConfig;
  report: ReportViewState;
  toastMessage?: string;
}

function renderAttributionBar(attr: AttributionConfig, position: "top" | "bottom"): string {
  if (position === "top") {
    const primary = attr.offers.find((o) => o.primary) ?? attr.offers[0]!;
    return `
      <a
        href="${esc(primary.url)}"
        target="_blank"
        rel="noopener noreferrer"
        class="top-cta-link"
        data-testid="top-marketplace-cta"
      >
        <span>Book Audit on ${esc(primary.platform)} (${esc(primary.priceTag)})</span>
        ${ICONS.external}
      </a>
    `;
  }

  return `
    <aside class="checkout-bar no-print" aria-labelledby="checkout-heading" data-testid="attribution-checkout-bar" data-channel="${esc(attr.channel)}">
      <div class="checkout-copy">
        <h2 id="checkout-heading">${esc(attr.heading)}</h2>
        <p>${esc(attr.subcopy)}</p>
      </div>
      <div class="checkout-offers">
        ${attr.offers
          .map(
            (offer) => `
          <a
            href="${esc(offer.url)}"
            target="_blank"
            rel="noopener noreferrer"
            class="offer-link ${offer.primary ? "offer-primary" : ""}"
            data-platform="${esc(offer.platform.toLowerCase())}"
          >
            <span class="offer-top">
              <span class="offer-platform">${esc(offer.platform)}</span>
              <span class="offer-price">${esc(offer.priceTag)} · ${esc(offer.turnaround)}</span>
            </span>
            <span class="offer-label">${esc(offer.label)} ${ICONS.external}</span>
          </a>
        `,
          )
          .join("")}
      </div>
    </aside>
  `;
}

function renderIngestPanel(state: WorkbenchAppState): string {
  const rateBadge = state.githubRate
    ? `<span class="rate-chip">GitHub API: ${state.githubRate.remaining}/${state.githubRate.limit} remaining</span>`
    : `<span class="rate-chip">Unauthenticated REST + raw fetch (60 scans/hr per IP)</span>`;

  let tabBody: string;
  if (state.ingestTab === "folder") {
    tabBody = `
      <div
        class="drop-surface ${state.dragOver ? "is-dragover" : ""}"
        data-dropzone="folder-or-zip"
        data-testid="folder-dropzone"
      >
        <div class="drop-icon">${ICONS.folder}</div>
        <div class="drop-text">
          <strong>Drop a Next.js, Vite, Lovable, Bolt, or Cursor project folder here</strong>
          <p>Reads <code>supabase/migrations/*.sql</code>, Edge Functions, Stripe webhook routes, and <code>package.json</code> directly inside your browser tab. <code>node_modules</code>, <code>.git</code>, and binaries are skipped automatically.</p>
        </div>
        <label class="btn btn-primary file-picker-label">
          ${ICONS.folder}
          <span>Select Local Project Folder</span>
          <input
            type="file"
            webkitdirectory
            directory
            multiple
            class="sr-only"
            data-input="folder-picker"
            data-testid="input-folder-picker"
          />
        </label>
      </div>
    `;
  } else if (state.ingestTab === "zip") {
    tabBody = `
      <div
        class="drop-surface ${state.dragOver ? "is-dragover" : ""}"
        data-dropzone="folder-or-zip"
        data-testid="zip-dropzone"
      >
        <div class="drop-icon">${ICONS.archive}</div>
        <div class="drop-text">
          <strong>Drop a project <code>.zip</code> export (GitHub Download ZIP, Lovable, or Bolt archive)</strong>
          <p>Unpacked in-memory with pure JavaScript (<code>fflate</code>, up to 40 MB). Zero bytes leave this browser tab.</p>
        </div>
        <label class="btn btn-primary file-picker-label">
          ${ICONS.archive}
          <span>Choose .zip Archive</span>
          <input
            type="file"
            accept=".zip,application/zip"
            class="sr-only"
            data-input="zip-picker"
            data-testid="input-zip-picker"
          />
        </label>
      </div>
    `;
  } else if (state.ingestTab === "github") {
    tabBody = `
      <form class="github-form" data-form="github-audit" data-testid="form-github-audit">
        <div class="github-row">
          <label for="github-repo-input" class="sr-only">Public GitHub repository</label>
          <input
            id="github-repo-input"
            type="text"
            class="text-input"
            placeholder="owner/repo, owner/repo@branch, or https://github.com/owner/repo"
            value="${esc(state.githubInput)}"
            data-input="github-repo"
            autocomplete="off"
            spellcheck="false"
          />
          <button
            type="submit"
            class="btn btn-primary"
            ${state.report.isRunningAudit ? "disabled" : ""}
          >
            ${ICONS.gitBranch}
            <span>${state.report.isRunningAudit ? "Auditing…" : "Fetch & Audit in PGlite"}</span>
          </button>
        </div>
        <div class="github-hint-row">
          ${rateBadge}
          <span class="hint-presets">
            Try public repo:
            <button type="button" class="link-btn" data-action="preset-github" data-repo="vercel/nextjs-subscription-payments">vercel/nextjs-subscription-payments</button>
          </span>
        </div>
      </form>
    `;
  } else {
    tabBody = `
      <form class="paste-form" data-form="paste-audit" data-testid="form-paste-audit">
        <div class="paste-grid">
          <div class="paste-field">
            <label for="paste-sql-path">SQL Migration Path &amp; Schema</label>
            <input
              id="paste-sql-path"
              type="text"
              class="text-input input-mono"
              value="${esc(state.pasteDraft.migrationPath)}"
              data-input="paste-migration-path"
            />
            <textarea
              id="paste-sql-body"
              rows="10"
              class="code-textarea"
              aria-label="SQL migration contents"
              data-input="paste-migration-sql"
              spellcheck="false"
            >${esc(state.pasteDraft.migrationSql)}</textarea>
          </div>
          <div class="paste-field">
            <label for="paste-route-path">Webhook / API Route &amp; package.json</label>
            <input
              id="paste-route-path"
              type="text"
              class="text-input input-mono"
              value="${esc(state.pasteDraft.routePath)}"
              data-input="paste-route-path"
            />
            <textarea
              id="paste-route-body"
              rows="6"
              class="code-textarea"
              aria-label="Webhook route code"
              data-input="paste-route-code"
              spellcheck="false"
            >${esc(state.pasteDraft.routeCode)}</textarea>
            <textarea
              id="paste-pkg-body"
              rows="4"
              class="code-textarea"
              aria-label="package.json contents"
              data-input="paste-package-json"
              spellcheck="false"
            >${esc(state.pasteDraft.packageJson)}</textarea>
          </div>
        </div>
        <div class="paste-footer">
          <span class="paste-note">Executes pasted SQL in WebAssembly Postgres (PGlite), scans the webhook route + <code>package.json</code> readiness, and generates verified unified diffs.</span>
          <button
            type="submit"
            class="btn btn-primary"
            data-testid="btn-run-paste-audit"
            ${state.report.isRunningAudit ? "disabled" : ""}
          >
            ${ICONS.play}
            <span>${state.report.isRunningAudit ? "Running PGlite…" : "Run Behavioural Audit"}</span>
          </button>
        </div>
      </form>
    `;
  }

  return `
    <section class="workbench-intake no-print" aria-labelledby="intake-heading" data-testid="workbench-intake">
      <div class="intake-header">
        <div>
          <h2 id="intake-heading">Audit Your Own Codebase Locally in This Browser Tab</h2>
          <p class="intake-sub">
            Boots Postgres 18 (PGlite WASM) inside a dedicated Web Worker to test your real SQL policies across anonymous visitors, cross-account users, and multi-tenant organizations — plus Stripe webhooks and Dec-2026 / Jan-2027 dependency sunsets.
          </p>
        </div>
        <label class="phi-toggle" title="Enable Protected Health Information (--phi) column mapping, vendor BAA egress checks, and HIPAA technical gap rubric">
          <input
            type="checkbox"
            ${state.phiEnabled ? "checked" : ""}
            data-input="phi-toggle"
            data-testid="checkbox-phi-toggle"
          />
          <span><code>--phi</code> Health-Data Mode</span>
        </label>
      </div>

      <div class="ingest-tabs" role="tablist" aria-label="Project ingestion source">
        <button type="button" role="tab" aria-selected="${state.ingestTab === "folder"}" class="ingest-tab ${state.ingestTab === "folder" ? "is-active" : ""}" data-action="ingest-tab" data-tab="folder">
          ${ICONS.folder}<span>Local Folder (0 upload)</span>
        </button>
        <button type="button" role="tab" aria-selected="${state.ingestTab === "zip"}" class="ingest-tab ${state.ingestTab === "zip" ? "is-active" : ""}" data-action="ingest-tab" data-tab="zip">
          ${ICONS.archive}<span>.zip Archive</span>
        </button>
        <button type="button" role="tab" aria-selected="${state.ingestTab === "github"}" class="ingest-tab ${state.ingestTab === "github" ? "is-active" : ""}" data-action="ingest-tab" data-tab="github">
          ${ICONS.gitBranch}<span>Public GitHub Repo</span>
        </button>
        <button type="button" role="tab" aria-selected="${state.ingestTab === "paste"}" class="ingest-tab ${state.ingestTab === "paste" ? "is-active" : ""}" data-action="ingest-tab" data-tab="paste">
          ${ICONS.code}<span>Paste SQL + Webhook</span>
        </button>
      </div>

      ${tabBody}

      ${
        state.ingestError
          ? `<div class="ingest-error" role="alert" data-testid="ingest-error">${ICONS.alert}<span>${esc(state.ingestError)}</span></div>`
          : ""
      }
    </section>
  `;
}

export function renderWorkbenchApp(state: WorkbenchAppState): string {
  return `
    <header class="site-rail no-print">
      <div class="rail-inner">
        <div class="brand-block">
          <h1 class="brand-title">Pre-Launch Behavioural Audit Workbench</h1>
          <p class="brand-subtitle">Supabase RLS · Multi-Tenant Orgs · Health-App PHI · Stripe Webhooks · 2027 Sunsets</p>
        </div>

        <div class="rail-right">
          <div class="privacy-badge" data-testid="privacy-proof-badge" title="Content-Security-Policy locks connect-src to same-origin assets and read-only public GitHub fetches. Local folder, .zip, and pasted files make zero network requests.">
            ${ICONS.shieldLock}
            <span>100% Local in Tab · <strong>0 Bytes Uploaded</strong></span>
          </div>
          ${renderAttributionBar(state.attribution, "top")}
        </div>
      </div>
    </header>

    <main class="workspace-shell">
      ${renderIngestPanel(state)}

      <nav class="sample-bar no-print" aria-label="Interactive sample audit reports">
        <div class="sample-bar-head">
          <span class="sample-bar-label">Interactive Sample Reports (4 deliberate demo apps):</span>
          ${
            state.activeSampleId === null
              ? `<span class="custom-run-pill">Viewing custom local audit: <strong>${esc(state.report.repo.name)}</strong></span>`
              : ""
          }
        </div>
        <div class="sample-tabs" role="tablist">
          ${SAMPLE_CATALOG.map((sample) => {
            const active = state.activeSampleId === sample.id;
            const c = sample.precomputed.counts;
            return `
              <button
                type="button"
                role="tab"
                aria-selected="${active}"
                class="sample-tab ${active ? "is-active" : ""}"
                data-action="select-sample"
                data-sample-id="${esc(sample.id)}"
                data-testid="sample-tab-${esc(sample.id)}"
              >
                <span class="sample-tab-title">${esc(sample.shortLabel)}</span>
                <span class="sample-tab-counts">${c.critical}C · ${c.high}H · ${c.medium}M</span>
              </button>
            `;
          }).join("")}
        </div>
      </nav>

      ${renderReportSheet(state.report)}

      ${renderAttributionBar(state.attribution, "bottom")}
    </main>

    <footer class="site-footer no-print">
      <div class="footer-inner">
        <p>
          Built by <strong>Sunnatulla E.</strong> as a personal open-source engineering workbench. Sample reports inspect deliberately broken synthetic demo apps, never client code, and list technical code/policy gaps rather than legal or HIPAA compliance certification.
        </p>
        ${
          state.attribution.showOssRepoLink
            ? `<p class="footer-links">
                <a href="https://github.com/atokim4/prelaunch-audit-workbench" target="_blank" rel="noopener noreferrer">Workbench source (MIT)</a>
                <span class="dot-sep">·</span>
                <a href="https://github.com/atokim4/prelaunch-audit-report" target="_blank" rel="noopener noreferrer">CLI engine (prelaunch-audit-report)</a>
              </p>`
            : ""
        }
      </div>
    </footer>

    ${
      state.toastMessage
        ? `<div class="toast-banner no-print" role="status" aria-live="polite">${esc(state.toastMessage)}</div>`
        : ""
    }
  `;
}
