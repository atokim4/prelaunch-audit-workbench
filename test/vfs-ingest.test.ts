import { zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { FolderIngestError, ingestPickedFiles } from "../src/vfs/folder-ingest.ts";
import {
  GitHubIngestError,
  ingestGitHubRepo,
  parseGitHubInput,
  selectAuditPaths,
} from "../src/vfs/github-ingest.ts";
import { DEFAULT_PASTE_DRAFT, ingestPastedFiles, PasteIngestError } from "../src/vfs/paste-ingest.ts";
import { VirtualRepo } from "../src/vfs/virtual-repo.ts";
import { ingestZipBytes, ZipIngestError } from "../src/vfs/zip-ingest.ts";

describe("VirtualRepo & 4-mode browser ingestion layer", () => {
  it("strips a shared wrapper folder while skipping node_modules, .git, and binary extensions", () => {
    const repo = VirtualRepo.fromEntries({
      name: "demo-wrapper",
      sourceKind: "folder",
      entries: [
        { path: "my-saas/package.json", text: '{"name":"my-saas"}' },
        { path: "my-saas/supabase/migrations/001.sql", text: "create table public.items (id int);" },
        { path: "my-saas/node_modules/pkg/index.js", text: "module.exports = 1;" },
        { path: "my-saas/.git/config", text: "[core]" },
        { path: "my-saas/public/logo.png", text: "PNG" },
      ],
    });

    expect(repo.files).toEqual(["package.json", "supabase/migrations/001.sql"]);
    expect(repo.outboundRequests).toBe(0);
    expect(repo.skippedCount).toBe(3);
  });

  it("preserves top-level supabase/ paths when user drops only the supabase directory", () => {
    const repo = VirtualRepo.fromEntries({
      name: "supabase-only",
      sourceKind: "folder",
      entries: [
        { path: "supabase/config.toml", text: 'project_id = "demo"' },
        { path: "supabase/migrations/001.sql", text: "select 1;" },
      ],
    });

    expect(repo.files).toEqual(["supabase/config.toml", "supabase/migrations/001.sql"]);
  });

  it("applies copy-on-write edits via withEdits without mutating the original VirtualRepo", () => {
    const base = VirtualRepo.fromEntries({
      name: "immutable-check",
      sourceKind: "paste",
      entries: [{ path: "package.json", text: '{"next":"16.4.0"}' }],
    });
    const edited = base.withEdits([
      { path: "package.json", after: '{"next":"^16.5.1"}' },
      { path: "supabase/migrations/002_fix.sql", after: "alter table t enable row level security;\n" },
    ]);

    expect(base.readSync("package.json")).toBe('{"next":"16.4.0"}');
    expect(base.has("supabase/migrations/002_fix.sql")).toBe(false);
    expect(edited.readSync("package.json")).toBe('{"next":"^16.5.1"}');
    expect(edited.has("supabase/migrations/002_fix.sql")).toBe(true);
  });

  it("ingests webkitdirectory picked files with 0 network calls and rejects empty selections", async () => {
    await expect(ingestPickedFiles([])).rejects.toThrow(FolderIngestError);

    const repo = await ingestPickedFiles([
      {
        name: "package.json",
        webkitRelativePath: "lovable-app/package.json",
        size: 42,
        text: () => Promise.resolve('{"name":"lovable-app","dependencies":{"vite":"^7.0.0"}}'),
      },
      {
        name: "01.sql",
        webkitRelativePath: "lovable-app/supabase/migrations/01.sql",
        size: 55,
        text: () => Promise.resolve("create table public.todos (id uuid primary key);"),
      },
      {
        name: "bundle.js",
        webkitRelativePath: "lovable-app/dist/bundle.js",
        size: 100,
        text: () => Promise.resolve("ignored"),
      },
    ]);

    expect(repo.name).toBe("lovable-app");
    expect(repo.sourceKind).toBe("folder");
    expect(repo.outboundRequests).toBe(0);
    expect(repo.files).toEqual(["package.json", "supabase/migrations/01.sql"]);
  });

  it("extracts in-memory .zip archives via fflate and rejects corrupt archives", () => {
    expect(() => ingestZipBytes(new Uint8Array([1, 2, 3, 4]), "bad.zip")).toThrow(ZipIngestError);

    const zipped = zipSync({
      "clinic-main/package.json": strToU8('{"name":"clinic-zip"}'),
      "clinic-main/supabase/migrations/20261201_init.sql": strToU8("create table public.patients (id uuid);"),
      "__MACOSX/clinic-main/._package.json": strToU8("junk"),
      "clinic-main/node_modules/react/index.js": strToU8("ignored"),
    });

    const repo = ingestZipBytes(zipped, "clinic-main.zip");
    expect(repo.sourceKind).toBe("zip");
    expect(repo.outboundRequests).toBe(0);
    expect(repo.files).toEqual(["package.json", "supabase/migrations/20261201_init.sql"]);
  });

  it("parses GitHub repository references across shorthand, @ref, and full tree URLs", () => {
    expect(parseGitHubInput("atokim4/prelaunch-audit-report")).toEqual({
      owner: "atokim4",
      repo: "prelaunch-audit-report",
    });
    expect(parseGitHubInput("vercel/nextjs-subscription-payments@main")).toEqual({
      owner: "vercel",
      repo: "nextjs-subscription-payments",
      ref: "main",
    });
    expect(parseGitHubInput("https://github.com/org-1/app.web/tree/feat/rls-fix")).toEqual({
      owner: "org-1",
      repo: "app.web",
      ref: "feat/rls-fix",
    });
    expect(() => parseGitHubInput("https://gitlab.com/foo/bar")).toThrow(GitHubIngestError);
  });

  it("prioritizes SQL migrations, webhooks, and manifests in GitHub tree selection", () => {
    const entries = [
      { path: "src/components/Button.tsx", size: 400 },
      { path: "src/components/Card.tsx", size: 400 },
      { path: "app/api/stripe/webhook/route.ts", size: 900 },
      { path: "supabase/migrations/0001_init.sql", size: 1200 },
      { path: "package.json", size: 500 },
    ];
    const { selected, truncated } = selectAuditPaths(entries, 3);
    expect(truncated).toBe(true);
    expect(selected.map((s) => s.path)).toEqual([
      "package.json",
      "supabase/migrations/0001_init.sql",
      "app/api/stripe/webhook/route.ts",
    ]);
  });

  it("fetches public GitHub repos via Commits + Trees + Raw/Blobs and surfaces rate-limit countdowns", async () => {
    const sha = "a".repeat(40);
    const mockFetch: typeof fetch = (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/commits/HEAD")) {
        return Promise.resolve(
          new Response(sha, {
            status: 200,
            headers: {
              "x-ratelimit-limit": "60",
              "x-ratelimit-remaining": "58",
              "x-ratelimit-reset": "1900000000",
            },
          }),
        );
      }
      if (url.includes(`/git/trees/${sha}`)) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              truncated: false,
              tree: [
                { path: "package.json", type: "blob", size: 60, sha: "b1" },
                { path: "supabase/migrations/01.sql", type: "blob", size: 80, sha: "b2" },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      if (url.includes("raw.githubusercontent.com") && url.endsWith("package.json")) {
        return Promise.resolve(
          new Response('{"name":"gh-app","dependencies":{"@supabase/supabase-js":"^2.0.0"}}'),
        );
      }
      if (url.includes("raw.githubusercontent.com") && url.endsWith("01.sql")) {
        // Simulate raw fallback to Git Blobs API
        return Promise.resolve(new Response("blocked", { status: 503 }));
      }
      if (url.endsWith("/git/blobs/b2")) {
        return Promise.resolve(new Response("create table public.notes (id uuid primary key);"));
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    };

    let observedRemaining = -1;
    const repo = await ingestGitHubRepo("demo-org/gh-app", {
      fetchImpl: mockFetch,
      onRateLimit(rate) {
        observedRemaining = rate.remaining;
      },
    });

    expect(observedRemaining).toBe(58);
    expect(repo.commitSha).toBe(sha);
    expect(repo.files).toEqual(["package.json", "supabase/migrations/01.sql"]);

    const rateLimitedFetch: typeof fetch = () =>
      Promise.resolve(
        new Response("rate limit", {
          status: 403,
          headers: {
            "x-ratelimit-limit": "60",
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 600),
          },
        }),
      );

    await expect(ingestGitHubRepo("demo-org/gh-app", { fetchImpl: rateLimitedFetch })).rejects.toThrow(
      /GitHub anonymous API limit reached/,
    );
  });

  it("builds a VirtualRepo from pasted SQL + webhook route + package.json and validates JSON syntax", () => {
    const repo = ingestPastedFiles(DEFAULT_PASTE_DRAFT);
    expect(repo.sourceKind).toBe("paste");
    expect(repo.outboundRequests).toBe(0);
    expect(repo.files).toContain("package.json");
    expect(repo.files).toContain(DEFAULT_PASTE_DRAFT.migrationPath);
    expect(repo.files).toContain(DEFAULT_PASTE_DRAFT.routePath);

    expect(() =>
      ingestPastedFiles({
        migrationSql: "select 1;",
        packageJson: "{ broken json",
      }),
    ).toThrow(PasteIngestError);
  });
});
