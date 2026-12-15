/// <reference lib="webworker" />
import { auditVirtualRepo, reprobeVirtualRepoWithDiffs } from "../engine/audit.ts";
import { VirtualRepo } from "../vfs/virtual-repo.ts";
import type { WorkerRequest, WorkerResponse } from "./protocol.ts";

declare const self: DedicatedWorkerGlobalScope;

function post(msg: WorkerResponse): void {
  self.postMessage(msg);
}

async function handleRequest(req: WorkerRequest): Promise<void> {
  const started = performance.now();
  try {
    const repo = VirtualRepo.fromSnapshot(req.snapshot);
    if (req.kind === "audit") {
      const result = await auditVirtualRepo(repo, {
        phi: req.phi,
        verifyPatchesInPglite: req.verifyPatchesInPglite,
        ...(req.nowIso ? { now: new Date(req.nowIso) } : {}),
        onProgress(stage, detail) {
          post({ id: req.id, kind: "progress", stage, detail });
        },
      });
      post({
        id: req.id,
        kind: "audit-ok",
        result,
        elapsedMs: Math.round(performance.now() - started),
      });
      return;
    }

    post({
      id: req.id,
      kind: "progress",
      stage: "verifying-patches",
      detail: `Applying ${req.unifiedDiffs.length} unified diff patch(es) in PGlite and re-probing actor matrix…`,
    });
    const outcome = await reprobeVirtualRepoWithDiffs(repo, req.unifiedDiffs, req.beforeMatrix);
    post({ id: req.id, kind: "reprobe-ok", outcome });
  } catch (err) {
    post({
      id: req.id,
      kind: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

// Serialize runs so single-threaded WebAssembly Postgres instances never contend for memory simultaneously.
let queue: Promise<void> = Promise.resolve();
self.addEventListener("message", (event: MessageEvent<WorkerRequest>) => {
  queue = queue.then(() => handleRequest(event.data));
});
