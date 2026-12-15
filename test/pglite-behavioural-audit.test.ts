import { describe, expect, it } from "vitest";
import { auditVirtualRepo, reprobeVirtualRepoWithDiffs } from "../src/engine/audit.ts";
import { getSampleById, SAMPLE_CATALOG, sampleToVirtualRepo } from "../src/samples/index.ts";
import { DEFAULT_PASTE_DRAFT, ingestPastedFiles } from "../src/vfs/paste-ingest.ts";
import { AuditWorkerClient } from "../src/worker/client.ts";

describe("Behavioural PGlite RLS, Multi-Tenant, PHI & Live Patch Verifier", () => {
  it("preloads all 4 sample reports with honest demo disclaimers and zero post-patch leaks", () => {
    expect(SAMPLE_CATALOG).toHaveLength(4);
    const ids = SAMPLE_CATALOG.map((s) => s.id);
    expect(ids).toEqual(["vite-edge-saas", "clinic-phi", "multitenant-b2b", "nextjs-stripe-saas"]);

    for (const sample of SAMPLE_CATALOG) {
      expect(sample.sampleDisclaimer).toContain(
        "Sample run on my own deliberately broken demo app, not a client project",
      );
      const leaksBefore = (sample.precomputed.probe ?? []).reduce((n, p) => n + p.leaks.length, 0);
      const leaksAfter = (sample.precomputed.probe ?? []).reduce((n, p) => n + (p.afterPatches?.length ?? 0), 0);
      expect(leaksBefore).toBeGreaterThan(0);
      expect(leaksAfter).toBe(0);
    }

    const clinic = getSampleById("clinic-phi");
    expect(clinic.hipaaDisclaimer).toContain("Technical gaps, not HIPAA compliance certification");
    expect(clinic.precomputed.phi?.tables.length).toBeGreaterThan(0);
  });

  it("audits pasted SQL + Stripe webhook + Next.js 16.4.2 + GPT-4o in PGlite and verifies N -> 0 leaks via client", async () => {
    const repo = ingestPastedFiles(DEFAULT_PASTE_DRAFT);
    const client = new AuditWorkerClient();
    const stages: string[] = [];

    const { result } = await client.runAudit({
      repo,
      phi: false,
      onProgress(stage) {
        stages.push(stage);
      },
    });

    expect(stages).toContain("booting-pglite");
    const rules = result.findings.map((f) => f.rule);
    expect(rules).toContain("rls-permissive-policy");
    expect(rules).toContain("rls-update-privileged-column");
    expect(rules).toContain("stripe-webhook-unverified");
    expect(rules).toContain("nextjs-dec2026-cve");
    expect(rules).toContain("sunset-openai-gpt4-jan2027");

    const sqlDiffs = result.findings
      .filter((f) => f.patch?.verified && /\.sql\b/.test(f.patch.diff))
      .map((f) => f.patch!.diff);
    expect(sqlDiffs.length).toBeGreaterThan(0);

    const reprobe = await client.runReprobe({
      repo,
      unifiedDiffs: sqlDiffs,
      beforeMatrix: result.probe,
    });
    expect(reprobe.error).toBeUndefined();
    expect(reprobe.leaksBefore).toBeGreaterThan(0);
    expect(reprobe.leaksAfter).toBe(0);
    expect(reprobe.positiveOwnerChecksPassed).toBeGreaterThan(0);
    expect(reprobe.lockedOutTables).toEqual([]);
  });

  it("verifies multi-tenant B2B organization cross-org isolation & role escalation fixes live in PGlite", async () => {
    const sample = getSampleById("multitenant-b2b");
    const repo = sampleToVirtualRepo(sample);
    const sqlDiffs = sample.precomputed.findings
      .filter((f) => f.patch?.verified && /\.sql\b/.test(f.patch.diff))
      .map((f) => f.patch!.diff);

    const outcome = await reprobeVirtualRepoWithDiffs(repo, sqlDiffs, sample.precomputed.probe);
    expect(outcome.error).toBeUndefined();
    expect(outcome.leaksBefore).toBe(13);
    expect(outcome.leaksAfter).toBe(0);
    expect(outcome.lockedOutTables).toEqual([]);
    expect(outcome.positiveOwnerChecksPassed).toBeGreaterThan(0);
  });

  it("runs --phi health-data behavioural audit on clinic-intake and closes patient intake leaks in PGlite", async () => {
    const sample = getSampleById("clinic-phi");
    const repo = sampleToVirtualRepo(sample);
    const live = await auditVirtualRepo(repo, {
      phi: true,
      now: new Date("2026-12-15T12:00:00Z"),
      verifyPatchesInPglite: true,
    });

    expect(live.phi).toBeDefined();
    const rules = live.findings.map((f) => f.rule);
    expect(rules).toContain("phi-vendor-egress");
    expect(rules).toContain("phi-session-replay");
    expect(rules).toContain("phi-public-bucket");

    const leaksAfter = (live.probe ?? []).reduce((n, p) => n + (p.afterPatches?.length ?? 0), 0);
    expect(leaksAfter).toBe(0);
  });

  it("verifies Lovable Vite + Supabase Edge SaaS patches bring 16 row leaks to 0 in PGlite", async () => {
    const sample = getSampleById("vite-edge-saas");
    const repo = sampleToVirtualRepo(sample);
    const sqlDiffs = sample.precomputed.findings
      .filter((f) => f.patch?.verified && /\.sql\b/.test(f.patch.diff))
      .map((f) => f.patch!.diff);

    const outcome = await reprobeVirtualRepoWithDiffs(repo, sqlDiffs, sample.precomputed.probe);
    expect(outcome.error).toBeUndefined();
    expect(outcome.leaksBefore).toBe(16);
    expect(outcome.leaksAfter).toBe(0);
    expect(outcome.lockedOutTables).toEqual([]);
  });
});
