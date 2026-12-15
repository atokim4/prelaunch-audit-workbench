import { describe, expect, it } from "vitest";
import { buildShareQuery, parseAttributionChannel, resolveAttribution } from "../src/attribution/router.ts";
import { getSampleById, sampleToVirtualRepo } from "../src/samples/index.ts";
import { renderWorkbenchApp, type WorkbenchAppState } from "../src/ui/workbench-view.ts";
import { DEFAULT_PASTE_DRAFT } from "../src/vfs/paste-ingest.ts";

function renderAppHtmlForQuery(search: string): string {
  const sample = getSampleById("vite-edge-saas");
  const state: WorkbenchAppState = {
    activeSampleId: sample.id,
    ingestOpen: true,
    ingestTab: "folder",
    phiEnabled: false,
    githubInput: "",
    pasteDraft: { ...DEFAULT_PASTE_DRAFT },
    dragOver: false,
    attribution: resolveAttribution(search),
    report: {
      result: sample.precomputed,
      repo: sampleToVirtualRepo(sample),
      isSample: true,
      sampleTitle: sample.title,
      sampleSummary: sample.summaryNote,
      sampleDisclaimer: sample.sampleDisclaimer,
      matrixMode: "before",
      findingFilter: "all",
      searchQuery: "",
      isRunningAudit: false,
      isRunningReprobe: false,
      inspectorOpen: false,
    },
  };
  return renderWorkbenchApp(state);
}

const FORBIDDEN_OFF_PLATFORM = [
  /mailto:/i,
  /t\.me\//i,
  /telegram/i,
  /wa\.me\//i,
  /whatsapp/i,
  /discord\.gg/i,
  /gumroad\.com/i,
  /lemonsqueezy\.com/i,
  /paypal\.me/i,
];

describe("Strict ToS-safe marketplace attribution router (Rule 2)", () => {
  it("parses ?via= query parameters case-insensitively and defaults cleanly", () => {
    expect(parseAttributionChannel("?via=upwork")).toBe("upwork");
    expect(parseAttributionChannel("?via=PPH")).toBe("pph");
    expect(parseAttributionChannel("?via=Contra&sample=clinic-phi")).toBe("contra");
    expect(parseAttributionChannel("?sample=clinic-phi")).toBe("default");
    expect(parseAttributionChannel("?via=devto")).toBe("default");
  });

  it("renders ONLY Upwork links and hides PeoplePerHour, Contra, and OSS cross-links when ?via=upwork", () => {
    const html = renderAppHtmlForQuery("?via=upwork");
    expect(html).toContain("Order via Upwork Project Catalog or message Sunnatulla in Upwork chat");
    expect(html).toContain("https://www.upwork.com/freelancers/~01863728f2ee7efc87");
    expect(html).toContain("2119630318413044276");
    expect(html).toContain("2122320274043519442");
    expect(html).toContain("2117813508364959520");

    expect(html.toLowerCase()).not.toContain("peopleperhour");
    expect(html.toLowerCase()).not.toContain("contra.com");
    expect(html).not.toContain("1139525");
    expect(html).not.toContain("1141414");
    for (const banned of FORBIDDEN_OFF_PLATFORM) {
      expect(html).not.toMatch(banned);
    }
  });

  it("renders ONLY PeoplePerHour offers 1139525 & 1141414 + PPH chat check and hides Upwork/Contra when ?via=pph", () => {
    const html = renderAppHtmlForQuery("?via=pph");
    expect(html).toContain("https://www.peopleperhour.com/hourlie/x/1139525");
    expect(html).toContain("https://www.peopleperhour.com/hourlie/x/1141414");
    expect(html).toContain("Message on PeoplePerHour with your live URL for a free 3-point surface check");

    expect(html.toLowerCase()).not.toContain("upwork.com");
    expect(html.toLowerCase()).not.toContain("contra.com");
    expect(html).not.toContain("01863728f2ee7efc87");
    for (const banned of FORBIDDEN_OFF_PLATFORM) {
      expect(html).not.toMatch(banned);
    }
  });

  it("renders ONLY Contra services S4 & S5 and hides Upwork/PeoplePerHour when ?via=contra", () => {
    const html = renderAppHtmlForQuery("?via=contra");
    expect(html).toContain("https://contra.com/s/qo2lkAY3-pre-launch-security-audit-for-supabase-stripe-apps");
    expect(html).toContain("https://contra.com/s/YQ6NbNlr-check-your-supabase-health-app-for-patient-data-leaks");

    expect(html.toLowerCase()).not.toContain("upwork.com");
    expect(html.toLowerCase()).not.toContain("peopleperhour");
    expect(html).not.toContain("1139525");
    for (const banned of FORBIDDEN_OFF_PLATFORM) {
      expect(html).not.toMatch(banned);
    }
  });

  it("renders clean multi-marketplace checkout bar with zero off-platform contact links in default mode", () => {
    const html = renderAppHtmlForQuery("");
    expect(html).toContain("contra.com/s/qo2lkAY3");
    expect(html).toContain("peopleperhour.com/hourlie/x/1139525");
    expect(html).toContain("upwork.com/services/product/");
    for (const banned of FORBIDDEN_OFF_PLATFORM) {
      expect(html).not.toMatch(banned);
    }
  });

  it("preserves ?via= attribution across sample tab URL updates", () => {
    const next = buildShareQuery("?via=pph&sample=vite-edge-saas", { sample: "clinic-phi", repo: null });
    expect(next).toBe("?via=pph&sample=clinic-phi");
  });
});
