import { describe, expect, it } from "vitest";
import { auditVirtualRepo } from "../src/engine/audit.ts";
import { findSecrets } from "../src/engine/scanners/secrets.ts";
import { totalEffortHours } from "../src/ui/report-view.ts";
import { VirtualRepo } from "../src/vfs/virtual-repo.ts";

function fakeServiceRoleJwt(iss: string, role: string): string {
  const b64 = (obj: unknown) =>
    globalThis.btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ iss, role })}.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c`;
}

describe("Browser secret scanner, Edge/Express webhook checks & report helpers", () => {
  it("detects real service_role JWTs via browser base64url decode while ignoring anon and supabase-demo tokens", () => {
    const prodService = fakeServiceRoleJwt("https://xyzcompany.supabase.co/auth/v1", "service_role");
    const localDemo = fakeServiceRoleJwt("supabase-demo", "service_role");
    const prodAnon = fakeServiceRoleJwt("https://xyzcompany.supabase.co/auth/v1", "anon");

    expect(findSecrets(`const k = "${prodService}";`)).toHaveLength(1);
    expect(findSecrets(`const k = "${localDemo}";`)).toHaveLength(0);
    expect(findSecrets(`const k = "${prodAnon}";`)).toHaveLength(0);
  });

  it("ignores obvious placeholder keys and test PEM headers without base64 key bodies", () => {
    const placeholderStripe = ["sk", "live", "x".repeat(24)].join("_");
    expect(findSecrets(`STRIPE_SECRET_KEY=${placeholderStripe}`)).toHaveLength(0);
    const pemHeader = ["-----BEGIN RSA", "PRIVATE KEY-----"].join(" ");
    const pemFooter = ["-----END RSA", "PRIVATE KEY-----"].join(" ");
    expect(findSecrets(`${pemHeader}\ndemo\n${pemFooter}`)).toHaveLength(0);
  });

  it("flags Supabase Edge Function verifying Stripe signature while verify_jwt remains true in config.toml", async () => {
    const repo = VirtualRepo.fromEntries({
      name: "edge-jwt-gate",
      sourceKind: "paste",
      entries: [
        {
          path: "package.json",
          text: JSON.stringify({ name: "edge-jwt-gate", dependencies: { "@supabase/supabase-js": "^2.58.0" } }),
        },
        {
          path: "supabase/config.toml",
          text: `[functions.stripe-webhook]\nverify_jwt = true\n`,
        },
        {
          path: "supabase/functions/stripe-webhook/index.ts",
          text: [
            'import Stripe from "npm:stripe";',
            "Deno.serve(async (req) => {",
            '  const sig = req.headers.get("stripe-signature")!;',
            "  const raw = await req.text();",
            "  const event = await stripe.webhooks.constructEventAsync(raw, sig, Deno.env.get('STRIPE_WEBHOOK_SECRET')!);",
            "  return new Response(event.id);",
            "});",
          ].join("\n"),
        },
      ],
    });

    const res = await auditVirtualRepo(repo, { verifyPatchesInPglite: false });
    const jwtFinding = res.findings.find((f) => f.rule === "stripe-webhook-jwt-gate");
    expect(jwtFinding).toBeDefined();
    expect(jwtFinding?.patch?.verified).toBe(true);
    expect(jwtFinding?.patch?.diff).toContain("verify_jwt = false");
  });

  it(" flags public client env variables leaking Stripe secret keys while sparing boolean feature flags", async () => {
    const repo = VirtualRepo.fromEntries({
      name: "env-flags",
      sourceKind: "paste",
      entries: [
        {
          path: "package.json",
          text: JSON.stringify({ dependencies: { next: "^16.5.2" } }),
        },
        {
          path: "app/checkout.tsx",
          text: [
            "export const show = process.env.NEXT_PUBLIC_ENABLE_PASSWORD_LOGIN;",
            "export const leaked = process.env.NEXT_PUBLIC_STRIPE_SECRET_KEY;",
          ].join("\n"),
        },
      ],
    });

    const res = await auditVirtualRepo(repo, { verifyPatchesInPglite: false });
    expect(res.findings.map((f) => f.subject)).toContain("NEXT_PUBLIC_STRIPE_SECRET_KEY");
    expect(res.findings.map((f) => f.subject)).not.toContain("NEXT_PUBLIC_ENABLE_PASSWORD_LOGIN");
  });

  it("computes total remediation effort range across findings", () => {
    const [lo, hi] = totalEffortHours([
      {
        id: "PA-01",
        source: "vibe-preflight",
        rule: "rls-disabled",
        severity: "critical",
        title: "t",
        location: { kind: "file", file: "a.sql", line: 1 },
        evidence: "e",
        whyItMatters: "w",
        fix: "f",
        effort: "under 1 hour",
        alsoFlaggedBy: [],
      },
      {
        id: "PA-02",
        source: "readiness-2027",
        rule: "nextjs-dec2026-cve",
        severity: "high",
        title: "t",
        location: { kind: "file", file: "package.json", line: 1 },
        evidence: "e",
        whyItMatters: "w",
        fix: "f",
        effort: "1-4 hours",
        alsoFlaggedBy: [],
      },
    ]);
    expect(lo).toBe(1.5);
    expect(hi).toBe(5);
  });
});
