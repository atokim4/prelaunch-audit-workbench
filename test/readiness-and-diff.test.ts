import { describe, expect, it } from "vitest";
import { applies, applyUnifiedDiffToMap, parseUnifiedDiff, unifiedDiff } from "../src/engine/patches/diff.ts";
import {
  fixNextJsDec2026Cve,
  isBelowSemver,
  isVulnerableNextDec2026,
  parseMinimumSemver,
  runReadiness2027Scan,
} from "../src/engine/scanners/readiness-2027.ts";
import { VirtualRepo } from "../src/vfs/virtual-repo.ts";

describe("Pure-TS unified diff engine & Dec-2026 / Jan-2027 readiness checks", () => {
  it("generates, parses, verifies, and applies unified diffs for modified and newly created files", async () => {
    const beforeSql = [
      "create table public.notes (",
      "  id uuid primary key,",
      "  user_id uuid not null",
      ");",
      "alter table public.notes enable row level security;",
      'create policy "open" on public.notes for select using (true);',
      "",
    ].join("\n");

    const afterSql = [
      "create table public.notes (",
      "  id uuid primary key,",
      "  user_id uuid not null",
      ");",
      "alter table public.notes enable row level security;",
      'create policy "open" on public.notes for select to authenticated using (auth.uid() = user_id);',
      "",
    ].join("\n");

    const newMig = "revoke all on function public.admin_promote(uuid) from public, anon;\n";

    const edits = [
      { path: "supabase/migrations/001.sql", before: beforeSql, after: afterSql },
      { path: "supabase/migrations/002_fix.sql", after: newMig },
    ];

    const repo = VirtualRepo.fromEntries({
      name: "diff-test",
      sourceKind: "paste",
      entries: [{ path: "supabase/migrations/001.sql", text: beforeSql }],
    });

    const diff = await unifiedDiff(edits);
    expect(diff).toContain("--- a/supabase/migrations/001.sql");
    expect(diff).toContain("--- /dev/null");
    expect(parseUnifiedDiff(diff)).toHaveLength(2);
    expect(await applies(repo, edits, diff)).toBe(true);

    const patchedMap = applyUnifiedDiffToMap(new Map([["supabase/migrations/001.sql", beforeSql]]), diff);
    expect(patchedMap.get("supabase/migrations/001.sql")).toBe(afterSql);
    expect(patchedMap.get("supabase/migrations/002_fix.sql")).toBe(newMig);
  });

  it("rejects applying a unified diff when context lines no longer match", async () => {
    const diff = await unifiedDiff([
      {
        path: "a.sql",
        before: "line 1\nline 2\n",
        after: "line 1\nline 2 fixed\n",
      },
    ]);
    expect(() => applyUnifiedDiffToMap(new Map([["a.sql", "line 1\nsomething else\n"]]), diff)).toThrow(
      /Context mismatch/,
    );
  });

  it("compares npm semver ranges accurately for Next.js 16.5.2 & 15.5.31 security thresholds", () => {
    expect(isBelowSemver(parseMinimumSemver("15.5.4")!, [16, 5, 2])).toBe(true);
    expect(isVulnerableNextDec2026(parseMinimumSemver("15.5.30")!)).toBe(true);
    expect(isVulnerableNextDec2026(parseMinimumSemver("^15.5.31")!)).toBe(false);
    expect(isVulnerableNextDec2026(parseMinimumSemver("^16.5.1")!)).toBe(true);
    expect(isVulnerableNextDec2026(parseMinimumSemver("16.5.2-canary.1")!)).toBe(true);
    expect(isVulnerableNextDec2026(parseMinimumSemver("^16.5.2")!)).toBe(false);
    expect(isVulnerableNextDec2026(parseMinimumSemver("16.6.0")!)).toBe(false);
  });

  it("flags vulnerable Next.js (incl. 15.5.4 and 16.5.1) against Dec 15, 2026 8-GHSA release and synthesizes a ^16.5.2 diff", async () => {
    const repo = VirtualRepo.fromEntries({
      name: "next-cve-app",
      sourceKind: "paste",
      entries: [
        {
          path: "package.json",
          text: JSON.stringify(
            {
              name: "next-cve-app",
              dependencies: { next: "15.5.4", react: "19.2.0" },
              devDependencies: { "eslint-config-next": "15.5.4" },
            },
            null,
            2,
          ),
        },
      ],
    });

    const scan = runReadiness2027Scan(repo);
    const hit = scan.findings.find((f) => f.rule === "nextjs-dec2026-cve");
    expect(hit).toBeDefined();
    expect(hit?.message).toContain("8 Next.js advisories");
    expect(hit?.message).toContain("January 31, 2027");

    const draft = await fixNextJsDec2026Cve(
      {
        id: "PA-01",
        source: "readiness-2027",
        rule: "nextjs-dec2026-cve",
        severity: "high",
        title: "Next.js below 16.5.2 / 15.5.31",
        location: hit!.location,
        evidence: hit!.message,
        whyItMatters: "",
        fix: "",
        effort: "1-4 hours",
        alsoFlaggedBy: [],
      },
      repo.read,
    );
    expect(draft).toBeDefined();
    expect(draft!.edits[0]!.after).toContain('"next": "^16.5.2"');
    expect(draft!.edits[0]!.after).toContain('"eslint-config-next": "^16.5.2"');
  });

  it("does not flag patched Next.js >= 16.5.2 or 15.5.31", () => {
    const repo = VirtualRepo.fromEntries({
      name: "next-patched",
      sourceKind: "paste",
      entries: [
        {
          path: "package.json",
          text: JSON.stringify({ dependencies: { next: "^16.5.2" } }),
        },
      ],
    });
    expect(runReadiness2027Scan(repo).findings).toHaveLength(0);
  });

  it("detects all four January 2027 hard API sunsets while ignoring commented-out lines", () => {
    const repo = VirtualRepo.fromEntries({
      name: "jan-2027-sunsets",
      sourceKind: "paste",
      entries: [
        {
          path: "src/search.ts",
          text: `export const url = "https://www.googleapis.com/customsearch/v1?key=abc";\n`,
        },
        {
          path: "src/voice.ts",
          text: `export async function speak(client: any) {\n  return client.audio.speech.create({ model: "tts-1-hd", input: "hi" });\n}\n`,
        },
        {
          path: "src/llm.ts",
          text: [
            `// Commented legacy call to "gpt-4o" must not fire on line 1`,
            `export const primary = "gpt-4.1-mini";`,
            `export const reviewer = "claude-opus-4-5-20251101";`,
          ].join("\n"),
        },
      ],
    });

    const findings = runReadiness2027Scan(repo).findings;
    const rules = findings.map((f) => f.rule);
    expect(rules).toContain("sunset-google-cse-jan2027");
    expect(rules).toContain("sunset-openai-tts-jan2027");
    expect(rules).toContain("sunset-openai-gpt4-jan2027");
    expect(rules).toContain("sunset-anthropic-opus45-jan2027");

    const gptHit = findings.find((f) => f.rule === "sunset-openai-gpt4-jan2027");
    expect(gptHit?.subject).toBe("gpt-4.1-mini");
    expect(gptHit?.location).toEqual({ kind: "file", file: "src/llm.ts", line: 2 });
  });
});
