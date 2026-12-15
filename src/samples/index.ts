import { VirtualRepo } from "../vfs/virtual-repo.ts";
import { SAMPLE_CATALOG } from "./catalog.generated.ts";
import type { SampleId, SampleShowcaseEntry } from "./types.ts";

export { SAMPLE_CATALOG };
export type { SampleId, SampleShowcaseEntry };

export function getSampleById(id: string | null | undefined): SampleShowcaseEntry {
  const found = SAMPLE_CATALOG.find((s) => s.id === id);
  return found ?? SAMPLE_CATALOG[0]!;
}

export function sampleToVirtualRepo(sample: SampleShowcaseEntry): VirtualRepo {
  return VirtualRepo.fromSnapshot(sample.snapshot);
}
