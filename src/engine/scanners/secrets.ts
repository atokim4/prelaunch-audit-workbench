import type { VirtualRepo } from "../../vfs/virtual-repo.ts";
import type { RawFinding, ToolRun } from "../types.ts";

interface Pattern {
  kind: string;
  label: string;
  regex: RegExp;
  grade: (match: string) => "live" | "test" | "ignore";
}

const live = (): "live" => "live";

function decodeBase64Url(input: string): string | undefined {
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/");
    const padLen = (4 - (padded.length % 4)) % 4;
    const binary = globalThis.atob(padded + "=".repeat(padLen));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return undefined;
  }
}

function gradeOpenAi(match: string): "live" | "ignore" {
  return match.startsWith("sk-ant-") ? "ignore" : "live";
}

function gradeSupabaseJwt(token: string): "live" | "ignore" {
  const payload = token.split(".")[1];
  if (!payload) return "ignore";
  const decoded = decodeBase64Url(payload);
  if (!decoded) return "ignore";
  try {
    const claims = JSON.parse(decoded) as { role?: unknown; iss?: unknown };
    if (claims.role !== "service_role") return "ignore";
    return claims.iss === "supabase-demo" ? "ignore" : "live";
  } catch {
    return "ignore";
  }
}

export const PATTERNS: Pattern[] = [
  {
    kind: "stripe-secret-key",
    label: "Stripe secret or restricted key",
    regex: /\b[sr]k_(?:live|test)_[0-9A-Za-z]{20,}\b/g,
    grade: (m) => (m.includes("_live_") ? "live" : "test"),
  },
  {
    kind: "stripe-webhook-secret",
    label: "Stripe webhook signing secret",
    regex: /\bwhsec_[0-9A-Za-z]{24,}\b/g,
    grade: live,
  },
  {
    kind: "supabase-secret-key",
    label: "Supabase secret API key",
    regex: /\bsb_secret_[0-9A-Za-z_-]{20,}/g,
    grade: live,
  },
  {
    kind: "supabase-service-role-jwt",
    label: "Supabase service_role JWT",
    regex: /\beyJ[0-9A-Za-z_-]{10,}\.eyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{20,}/g,
    grade: gradeSupabaseJwt,
  },
  { kind: "aws-access-key", label: "AWS access key id", regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, grade: live },
  {
    kind: "github-token",
    label: "GitHub token",
    regex: /\b(?:gh[pousr]_[0-9A-Za-z]{36}|github_pat_[0-9A-Za-z_]{60,})\b/g,
    grade: live,
  },
  { kind: "anthropic-key", label: "Anthropic API key", regex: /\bsk-ant-[0-9A-Za-z_-]{30,}/g, grade: live },
  { kind: "openai-key", label: "OpenAI API key", regex: /\bsk-(?:proj-)?[0-9A-Za-z_-]{32,}/g, grade: gradeOpenAi },
  { kind: "slack-token", label: "Slack token", regex: /\bxox[abprs]-[0-9A-Za-z-]{20,}/g, grade: live },
  {
    kind: "private-key",
    label: "Private key block",
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----/g,
    grade: live,
  },
];

function isPlaceholder(value: string): boolean {
  const body = value.replace(/^[a-z]+[_-](?:live_|test_|secret_|proj-|ant-)?/i, "");
  if (/x{6,}|your|example|placeholder|changeme|dummy|<|>/i.test(body)) return true;
  if (/0123456789|1234567890|abcdefghij/i.test(body)) return true;
  return new Set(body).size < 8;
}

export function mask(value: string): string {
  return value.length <= 12 ? `${value.slice(0, 4)}…` : `${value.slice(0, 10)}…(${value.length} chars)`;
}

export interface SecretHit {
  kind: string;
  label: string;
  grade: "live" | "test";
  value: string;
  line: number;
}

function hasKeyBody(text: string, after: number): boolean {
  const end = text.indexOf("-----END", after);
  const body = text.slice(after, end < 0 ? after + 4096 : end).replace(/\\[nr]|["'`+,\s]/g, "");
  return /[A-Za-z0-9+/=]{32,}/.test(body);
}

export function findSecrets(text: string): SecretHit[] {
  const hits: SecretHit[] = [];
  const lines = text.split("\n");
  let offset = 0;
  lines.forEach((lineText, index) => {
    const lineStart = offset;
    offset += lineText.length + 1;
    for (const pattern of PATTERNS) {
      for (const match of lineText.matchAll(pattern.regex)) {
        const value = match[0];
        const grade = pattern.grade(value);
        if (grade === "ignore" || isPlaceholder(value)) continue;
        if (pattern.kind === "private-key" && !hasKeyBody(text, lineStart + (match.index ?? 0) + value.length)) {
          continue;
        }
        hits.push({ kind: pattern.kind, label: pattern.label, grade, value, line: index + 1 });
      }
    }
  });
  return hits;
}

const SKIP_FILES =
  /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$|(?:^|\/)(?:node_modules|bower_components|\.yarn\/cache)\//i;
const TEST_DATA = /(?:^|\/)(?:testdata|test-data|test_data|__fixtures__|fixtures)\//i;

export function runSecretScan(repo: VirtualRepo): { findings: RawFinding[]; tool: ToolRun } {
  const findings: RawFinding[] = [];
  for (const file of repo.files) {
    if (SKIP_FILES.test(file)) continue;
    const content = repo.readSync(file);
    if (!content) continue;
    const testData = TEST_DATA.test(file);
    for (const hit of findSecrets(content)) {
      findings.push({
        source: "secret-scan",
        rule: "secret-in-tree",
        toolSeverity: testData ? "test" : hit.grade,
        message: `${hit.label} (${mask(hit.value)}) in ${file}.${testData ? " The file is in a test-data folder, so it reads as a test vector; confirm the key is not used anywhere else." : ""}`,
        location: { kind: "file", file, line: hit.line },
        subject: `secret:${hit.value}`,
      });
    }
  }
  return {
    findings,
    tool: {
      name: "secret-scan (built in)",
      version: `${PATTERNS.length} patterns`,
      command: "in-memory VirtualRepo working tree scan",
      status: "ok",
      note: "Scanned working tree files in browser memory; local git commit history (.git) is excluded from browser uploads by design.",
    },
  };
}
