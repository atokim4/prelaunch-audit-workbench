import type { AuditStage, LiveReprobeOutcome } from "../engine/audit.ts";
import type { AuditResult, Proof } from "../engine/types.ts";
import type { VirtualRepoSnapshot } from "../vfs/virtual-repo.ts";

export type WorkerRequest =
  | {
      id: number;
      kind: "audit";
      snapshot: VirtualRepoSnapshot;
      phi: boolean;
      verifyPatchesInPglite: boolean;
      nowIso?: string;
    }
  | {
      id: number;
      kind: "reprobe";
      snapshot: VirtualRepoSnapshot;
      unifiedDiffs: string[];
      beforeMatrix?: Proof[];
    };

export type WorkerResponse =
  | {
      id: number;
      kind: "progress";
      stage: AuditStage;
      detail: string;
    }
  | {
      id: number;
      kind: "audit-ok";
      result: AuditResult;
      elapsedMs: number;
    }
  | {
      id: number;
      kind: "reprobe-ok";
      outcome: LiveReprobeOutcome;
    }
  | {
      id: number;
      kind: "error";
      message: string;
    };
