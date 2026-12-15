import type { AuditStage, LiveReprobeOutcome } from "../engine/audit.ts";
import type { AuditResult, Proof } from "../engine/types.ts";
import type { VirtualRepo } from "../vfs/virtual-repo.ts";
import type { WorkerRequest, WorkerResponse } from "./protocol.ts";

export interface RunAuditParams {
  repo: VirtualRepo;
  phi: boolean;
  verifyPatchesInPglite?: boolean;
  onProgress?: (stage: AuditStage, detail: string) => void;
}

export interface RunReprobeParams {
  repo: VirtualRepo;
  unifiedDiffs: string[];
  beforeMatrix?: Proof[];
  onProgress?: (stage: AuditStage, detail: string) => void;
}

interface PendingJob {
  onProgress?: (stage: AuditStage, detail: string) => void;
  resolveAudit?: (value: { result: AuditResult; elapsedMs: number }) => void;
  resolveReprobe?: (value: LiveReprobeOutcome) => void;
  reject: (reason: Error) => void;
}

export class AuditWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingJob>();

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (typeof Worker === "undefined") return null;
    const worker = new Worker(new URL("./audit.worker.ts", import.meta.url), { type: "module" });
    worker.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      const job = this.pending.get(msg.id);
      if (!job) return;
      if (msg.kind === "progress") {
        job.onProgress?.(msg.stage, msg.detail);
        return;
      }
      this.pending.delete(msg.id);
      if (msg.kind === "audit-ok") {
        job.resolveAudit?.({ result: msg.result, elapsedMs: msg.elapsedMs });
      } else if (msg.kind === "reprobe-ok") {
        job.resolveReprobe?.(msg.outcome);
      } else {
        job.reject(new Error(msg.message));
      }
    });
    worker.addEventListener("error", (event) => {
      const err = new Error(event.message || "Audit Web Worker crashed unexpectedly.");
      for (const job of this.pending.values()) {
        job.reject(err);
      }
      this.pending.clear();
      this.worker = null;
    });
    this.worker = worker;
    return worker;
  }

  async runAudit(params: RunAuditParams): Promise<{ result: AuditResult; elapsedMs: number }> {
    const worker = this.ensureWorker();
    if (!worker) {
      const { auditVirtualRepo } = await import("../engine/audit.ts");
      const started = performance.now();
      const result = await auditVirtualRepo(params.repo, {
        phi: params.phi,
        verifyPatchesInPglite: params.verifyPatchesInPglite ?? true,
        onProgress: params.onProgress,
      });
      return { result, elapsedMs: Math.round(performance.now() - started) };
    }

    const id = this.nextId++;
    const payload: WorkerRequest = {
      id,
      kind: "audit",
      snapshot: params.repo.toSnapshot(),
      phi: params.phi,
      verifyPatchesInPglite: params.verifyPatchesInPglite ?? true,
    };

    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        onProgress: params.onProgress,
        resolveAudit: resolve,
        reject,
      });
      worker.postMessage(payload);
    });
  }

  async runReprobe(params: RunReprobeParams): Promise<LiveReprobeOutcome> {
    const worker = this.ensureWorker();
    if (!worker) {
      const { reprobeVirtualRepoWithDiffs } = await import("../engine/audit.ts");
      params.onProgress?.("verifying-patches", "Applying SQL unified diffs in PGlite…");
      return reprobeVirtualRepoWithDiffs(params.repo, params.unifiedDiffs, params.beforeMatrix);
    }

    const id = this.nextId++;
    const payload: WorkerRequest = {
      id,
      kind: "reprobe",
      snapshot: params.repo.toSnapshot(),
      unifiedDiffs: params.unifiedDiffs,
      beforeMatrix: params.beforeMatrix,
    };

    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        onProgress: params.onProgress,
        resolveReprobe: resolve,
        reject,
      });
      worker.postMessage(payload);
    });
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
  }
}
