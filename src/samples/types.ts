import type { AuditResult } from "../engine/types.ts";
import type { VirtualRepoSnapshot } from "../vfs/virtual-repo.ts";

export type SampleId = "vite-edge-saas" | "clinic-phi" | "multitenant-b2b" | "nextjs-stripe-saas";

export interface SampleShowcaseEntry {
  id: SampleId;
  shortLabel: string;
  title: string;
  stackBadge: string;
  phiMode: boolean;
  summaryNote: string;
  sampleDisclaimer: string;
  hipaaDisclaimer?: string;
  snapshot: VirtualRepoSnapshot;
  precomputed: AuditResult;
}
