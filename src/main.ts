import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/source-serif-4/400.css";
import "@fontsource/source-serif-4/600.css";
import "@fontsource/source-serif-4/700.css";
import "./styles.css";

import { buildShareQuery, resolveAttribution } from "./attribution/router.ts";
import { getSampleById, SAMPLE_CATALOG, sampleToVirtualRepo, type SampleId } from "./samples/index.ts";
import type { FindingFilter, MatrixMode } from "./ui/report-view.ts";
import { renderWorkbenchApp, type IngestTab, type WorkbenchAppState } from "./ui/workbench-view.ts";
import { ingestDataTransfer, ingestPickedFiles } from "./vfs/folder-ingest.ts";
import { ingestGitHubRepo } from "./vfs/github-ingest.ts";
import { DEFAULT_PASTE_DRAFT, ingestPastedFiles } from "./vfs/paste-ingest.ts";
import type { VirtualRepo } from "./vfs/virtual-repo.ts";
import { ingestZipFile } from "./vfs/zip-ingest.ts";
import { AuditWorkerClient } from "./worker/client.ts";

const rootEl = document.getElementById("app");
if (!rootEl) {
  throw new Error("Missing #app mount element.");
}

const workerClient = new AuditWorkerClient();

const initialParams = new URLSearchParams(window.location.search);
const initialSample = getSampleById(initialParams.get("sample"));
const initialTabParam = initialParams.get("tab");
const initialIngestTab: IngestTab =
  initialTabParam === "zip" || initialTabParam === "github" || initialTabParam === "paste"
    ? initialTabParam
    : initialParams.has("repo")
      ? "github"
      : "folder";

const state: WorkbenchAppState = {
  activeSampleId: initialSample.id,
  ingestOpen: true,
  ingestTab: initialIngestTab,
  phiEnabled: initialSample.phiMode,
  githubInput: initialParams.get("repo") ?? "",
  pasteDraft: { ...DEFAULT_PASTE_DRAFT },
  dragOver: false,
  attribution: resolveAttribution(window.location.search),
  report: {
    result: initialSample.precomputed,
    repo: sampleToVirtualRepo(initialSample),
    isSample: true,
    sampleTitle: initialSample.title,
    sampleSummary: initialSample.summaryNote,
    sampleDisclaimer: initialSample.sampleDisclaimer,
    hipaaDisclaimer: initialSample.hipaaDisclaimer,
    matrixMode: "before",
    findingFilter: "all",
    searchQuery: "",
    isRunningAudit: false,
    isRunningReprobe: false,
    inspectorOpen: false,
  },
};

let toastTimer: number | undefined;

function showToast(msg: string): void {
  state.toastMessage = msg;
  render();
  if (toastTimer !== undefined) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    state.toastMessage = undefined;
    render();
  }, 3200);
}

function render(): void {
  const activeEl = document.activeElement;
  const activeSearch =
    activeEl instanceof HTMLInputElement && activeEl.dataset.input === "finding-search"
      ? { start: activeEl.selectionStart, end: activeEl.selectionEnd }
      : undefined;

  rootEl!.innerHTML = renderWorkbenchApp(state);

  if (activeSearch) {
    const nextSearch = rootEl!.querySelector<HTMLInputElement>('input[data-input="finding-search"]');
    if (nextSearch) {
      nextSearch.focus();
      if (activeSearch.start !== null && activeSearch.end !== null) {
        nextSearch.setSelectionRange(activeSearch.start, activeSearch.end);
      }
    }
  }
}

function selectSample(sampleId: SampleId): void {
  const sample = getSampleById(sampleId);
  state.activeSampleId = sample.id;
  state.phiEnabled = sample.phiMode;
  state.ingestError = undefined;
  state.report = {
    result: sample.precomputed,
    repo: sampleToVirtualRepo(sample),
    isSample: true,
    sampleTitle: sample.title,
    sampleSummary: sample.summaryNote,
    sampleDisclaimer: sample.sampleDisclaimer,
    hipaaDisclaimer: sample.hipaaDisclaimer,
    matrixMode: "before",
    findingFilter: "all",
    searchQuery: "",
    isRunningAudit: false,
    isRunningReprobe: false,
    inspectorOpen: false,
  };
  const nextQuery = buildShareQuery(window.location.search, { sample: sample.id, repo: null });
  window.history.replaceState(null, "", `${window.location.pathname}${nextQuery}`);
  render();
}

async function executeLiveAudit(repo: VirtualRepo, options?: { keepSampleMeta?: boolean }): Promise<void> {
  state.ingestError = undefined;
  state.report.isRunningAudit = true;
  state.report.progressText = `Starting PGlite Web Worker audit on ${repo.name}…`;
  state.report.liveReprobe = undefined;
  if (!options?.keepSampleMeta) {
    state.activeSampleId = null;
    state.report.isSample = false;
    state.report.sampleTitle = undefined;
    state.report.sampleSummary = undefined;
    state.report.sampleDisclaimer = undefined;
    state.report.hipaaDisclaimer = state.phiEnabled
      ? "Technical gaps, not HIPAA compliance certification."
      : undefined;
  }
  render();

  try {
    const { result, elapsedMs } = await workerClient.runAudit({
      repo,
      phi: state.phiEnabled,
      verifyPatchesInPglite: true,
      onProgress(_stage, detail) {
        state.report.progressText = detail;
        render();
      },
    });
    state.report.repo = repo;
    state.report.result = result;
    state.report.lastAuditMs = elapsedMs;
    state.report.matrixMode = "before";
    state.report.findingFilter = "all";
    state.report.progressText = undefined;
  } catch (err) {
    state.ingestError = err instanceof Error ? err.message : String(err);
    state.report.progressText = undefined;
  } finally {
    state.report.isRunningAudit = false;
    render();
  }
}

async function executeLiveReprobe(): Promise<void> {
  const diffs = state.report.result.findings
    .filter((f) => f.patch?.verified && /\.sql\b/.test(f.patch.diff))
    .map((f) => f.patch!.diff);
  if (diffs.length === 0) return;

  state.report.isRunningReprobe = true;
  state.report.progressText = "Applying SQL unified diffs in PGlite Web Worker and re-probing actor matrix…";
  render();

  try {
    const outcome = await workerClient.runReprobe({
      repo: state.report.repo,
      unifiedDiffs: diffs,
      beforeMatrix: state.report.result.probe,
      onProgress(_stage, detail) {
        state.report.progressText = detail;
        render();
      },
    });
    state.report.liveReprobe = outcome;
    if (!outcome.error) {
      state.report.matrixMode = "after";
    }
  } catch (err) {
    state.ingestError = err instanceof Error ? err.message : String(err);
  } finally {
    state.report.isRunningReprobe = false;
    state.report.progressText = undefined;
    render();
  }
}

function downloadBlob(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function loadActiveRepoIntoPasteEditor(): void {
  const repo = state.report.repo;
  const sqlFile = repo.files.find((f) => f.endsWith(".sql"));
  const routeFile = repo.files.find((f) =>
    /(?:webhook|stripe|route|functions\/.+\/index)\.(?:ts|tsx|js|mjs)$/i.test(f),
  );
  state.pasteDraft = {
    projectName: `${repo.name}-edited`,
    migrationPath: sqlFile ?? DEFAULT_PASTE_DRAFT.migrationPath,
    migrationSql: sqlFile ? (repo.readSync(sqlFile) ?? "") : "",
    routePath: routeFile ?? DEFAULT_PASTE_DRAFT.routePath,
    routeCode: routeFile ? (repo.readSync(routeFile) ?? "") : "",
    packageJson: repo.readSync("package.json") ?? DEFAULT_PASTE_DRAFT.packageJson,
  };
  state.ingestTab = "paste";
  state.report.inspectorOpen = false;
  render();
  showToast(`Copied ${repo.name} files into Paste SQL + Webhook editor.`);
}

// Delegated Click Handler
rootEl.addEventListener("click", (event) => {
  const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
  if (!target) return;
  const action = target.dataset.action;

  if (action === "select-sample") {
    const id = target.dataset.sampleId as SampleId | undefined;
    if (id && SAMPLE_CATALOG.some((s) => s.id === id)) {
      selectSample(id);
    }
    return;
  }

  if (action === "ingest-tab") {
    const tab = target.dataset.tab as IngestTab | undefined;
    if (tab) {
      state.ingestTab = tab;
      state.ingestError = undefined;
      render();
    }
    return;
  }

  if (action === "preset-github") {
    const repo = target.dataset.repo;
    if (repo) {
      state.githubInput = repo;
      render();
    }
    return;
  }

  if (action === "matrix-mode") {
    const mode = target.dataset.mode as MatrixMode | undefined;
    if (mode === "before" || mode === "after") {
      state.report.matrixMode = mode;
      render();
    }
    return;
  }

  if (action === "live-reprobe") {
    void executeLiveReprobe();
    return;
  }

  if (action === "rerun-pglite") {
    void executeLiveAudit(state.report.repo, { keepSampleMeta: state.report.isSample });
    return;
  }

  if (action === "toggle-inspector") {
    state.report.inspectorOpen = !state.report.inspectorOpen;
    render();
    return;
  }

  if (action === "select-file") {
    state.report.selectedFilePath = target.dataset.path;
    render();
    return;
  }

  if (action === "load-into-paste") {
    loadActiveRepoIntoPasteEditor();
    return;
  }

  if (action === "filter-findings") {
    const filter = target.dataset.filter as FindingFilter | undefined;
    if (filter) {
      state.report.findingFilter = filter;
      render();
    }
    return;
  }

  if (action === "reset-filter") {
    state.report.findingFilter = "all";
    state.report.searchQuery = "";
    render();
    return;
  }

  if (action === "copy-diff") {
    event.preventDefault();
    event.stopPropagation();
    const id = target.dataset.findingId;
    const finding = state.report.result.findings.find((f) => f.id === id);
    if (finding?.patch?.diff && navigator.clipboard) {
      void navigator.clipboard.writeText(finding.patch.diff).then(() => {
        showToast(`Copied unified diff for ${finding.id} to clipboard.`);
      });
    }
    return;
  }

  if (action === "print-report") {
    window.print();
    return;
  }

  if (action === "download-json") {
    downloadBlob(
      `${state.report.result.app.repo}-findings.json`,
      `${JSON.stringify(state.report.result, null, 2)}\n`,
      "application/json",
    );
    return;
  }

  if (action === "download-patches") {
    const seen = new Set<string>();
    const combined: string[] = [];
    for (const f of state.report.result.findings) {
      if (f.patch?.verified && !seen.has(f.patch.diff)) {
        seen.add(f.patch.diff);
        combined.push(f.patch.diff);
      }
    }
    if (combined.length > 0) {
      downloadBlob(`${state.report.result.app.repo}-verified.patch`, combined.join("\n"), "text/x-diff");
    }
  }
});

// Form Submissions (GitHub & Paste)
rootEl.addEventListener("submit", (event) => {
  const form = (event.target as HTMLElement | null)?.closest<HTMLFormElement>("[data-form]");
  if (!form) return;
  event.preventDefault();

  if (form.dataset.form === "github-audit") {
    void (async () => {
      state.ingestError = undefined;
      state.report.isRunningAudit = true;
      state.report.progressText = "Connecting to GitHub REST API…";
      render();
      try {
        const repo = await ingestGitHubRepo(state.githubInput, {
          onProgress(status) {
            state.report.progressText = status;
            render();
          },
          onRateLimit(rate) {
            state.githubRate = rate;
          },
        });
        const nextQuery = buildShareQuery(window.location.search, {
          repo: repo.githubRepo ?? state.githubInput.trim(),
          sample: null,
        });
        window.history.replaceState(null, "", `${window.location.pathname}${nextQuery}`);
        await executeLiveAudit(repo);
      } catch (err) {
        state.report.isRunningAudit = false;
        state.report.progressText = undefined;
        state.ingestError = err instanceof Error ? err.message : String(err);
        render();
      }
    })();
    return;
  }

  if (form.dataset.form === "paste-audit") {
    try {
      const repo = ingestPastedFiles(state.pasteDraft);
      void executeLiveAudit(repo);
    } catch (err) {
      state.ingestError = err instanceof Error ? err.message : String(err);
      render();
    }
  }
});

// Input & File Picker Changes
rootEl.addEventListener("input", (event) => {
  const el = event.target as HTMLElement | null;
  if (!el) return;

  if (el instanceof HTMLInputElement && el.dataset.input === "github-repo") {
    state.githubInput = el.value;
    return;
  }

  if (el instanceof HTMLInputElement && el.dataset.input === "finding-search") {
    state.report.searchQuery = el.value;
    render();
    return;
  }

  if (el instanceof HTMLInputElement && el.dataset.input === "paste-migration-path") {
    state.pasteDraft.migrationPath = el.value;
    return;
  }
  if (el instanceof HTMLTextAreaElement && el.dataset.input === "paste-migration-sql") {
    state.pasteDraft.migrationSql = el.value;
    return;
  }
  if (el instanceof HTMLInputElement && el.dataset.input === "paste-route-path") {
    state.pasteDraft.routePath = el.value;
    return;
  }
  if (el instanceof HTMLTextAreaElement && el.dataset.input === "paste-route-code") {
    state.pasteDraft.routeCode = el.value;
    return;
  }
  if (el instanceof HTMLTextAreaElement && el.dataset.input === "paste-package-json") {
    state.pasteDraft.packageJson = el.value;
  }
});

rootEl.addEventListener("change", (event) => {
  const el = event.target as HTMLElement | null;
  if (!(el instanceof HTMLInputElement)) return;

  if (el.dataset.input === "phi-toggle") {
    state.phiEnabled = el.checked;
    render();
    return;
  }

  if (el.dataset.input === "folder-picker" && el.files && el.files.length > 0) {
    const files = [...el.files];
    void (async () => {
      try {
        const repo = await ingestPickedFiles(files);
        await executeLiveAudit(repo);
      } catch (err) {
        state.ingestError = err instanceof Error ? err.message : String(err);
        render();
      }
    })();
    return;
  }

  if (el.dataset.input === "zip-picker" && el.files && el.files[0]) {
    const zipFile = el.files[0];
    void (async () => {
      try {
        const repo = await ingestZipFile(zipFile);
        await executeLiveAudit(repo);
      } catch (err) {
        state.ingestError = err instanceof Error ? err.message : String(err);
        render();
      }
    })();
  }
});

// Drag-and-Drop Folder or .zip Handling
rootEl.addEventListener("dragover", (event) => {
  const zone = (event.target as HTMLElement | null)?.closest("[data-dropzone]");
  if (!zone) return;
  event.preventDefault();
  if (!state.dragOver) {
    state.dragOver = true;
    zone.classList.add("is-dragover");
  }
});

rootEl.addEventListener("dragleave", (event) => {
  const zone = (event.target as HTMLElement | null)?.closest("[data-dropzone]");
  if (!zone) return;
  if (!zone.contains(event.relatedTarget as Node | null)) {
    state.dragOver = false;
    zone.classList.remove("is-dragover");
  }
});

rootEl.addEventListener("drop", (event) => {
  const zone = (event.target as HTMLElement | null)?.closest("[data-dropzone]");
  if (!zone) return;
  event.preventDefault();
  state.dragOver = false;
  zone.classList.remove("is-dragover");
  if (!event.dataTransfer) return;

  void (async () => {
    try {
      const payload = await ingestDataTransfer(event.dataTransfer!);
      const repo = payload.kind === "zip" ? await ingestZipFile(payload.file) : payload.repo;
      await executeLiveAudit(repo);
    } catch (err) {
      state.ingestError = err instanceof Error ? err.message : String(err);
      render();
    }
  })();
});

// Expand all unified-diff blocks cleanly when printing to A4 PDF, then restore state
const closedBeforePrint: HTMLDetailsElement[] = [];
window.addEventListener("beforeprint", () => {
  closedBeforePrint.length = 0;
  rootEl.querySelectorAll<HTMLDetailsElement>("details.patch-details").forEach((d) => {
    if (!d.open) {
      closedBeforePrint.push(d);
      d.open = true;
    }
  });
});
window.addEventListener("afterprint", () => {
  for (const d of closedBeforePrint) {
    d.open = false;
  }
  closedBeforePrint.length = 0;
});

render();

// Auto-trigger GitHub scan when `?repo=owner/name` is passed in the URL
if (initialParams.get("repo")) {
  void (async () => {
    try {
      state.report.isRunningAudit = true;
      state.report.progressText = `Resolving ${state.githubInput}…`;
      render();
      const repo = await ingestGitHubRepo(state.githubInput, {
        onProgress(status) {
          state.report.progressText = status;
          render();
        },
        onRateLimit(rate) {
          state.githubRate = rate;
        },
      });
      await executeLiveAudit(repo);
    } catch (err) {
      state.report.isRunningAudit = false;
      state.report.progressText = undefined;
      state.ingestError = err instanceof Error ? err.message : String(err);
      render();
    }
  })();
}
