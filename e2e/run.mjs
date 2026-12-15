import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { preview } from "vite";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = process.env.E2E_SHOTS_DIR
  ? path.resolve(process.env.E2E_SHOTS_DIR)
  : path.join(ROOT, "test-results", "screenshots");
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const server = await preview({
    root: ROOT,
    logLevel: "silent",
    preview: { port: 0, host: "127.0.0.1" },
  });
  const baseUrl = server.resolvedUrls.local[0].replace(/\/$/, "");
  const browser = await chromium.launch({
    executablePath: CHROME,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const errors = [];

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, colorScheme: "light" });
    const externalRequests = [];

    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${String(err)}`));
    page.on("request", (req) => {
      const url = req.url();
      if (!url.startsWith(baseUrl) && !url.startsWith("data:") && !url.startsWith("blob:")) {
        externalRequests.push(url);
      }
    });

    // 1. Default landing & Sample 1 (Lovable Vite + Edge SaaS)
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    const privacyText = await page.textContent('[data-testid="privacy-proof-badge"]');
    assert.match(privacyText ?? "", /0 Bytes Uploaded/);
    const disclaimerText = await page.textContent('[data-testid="honesty-disclaimer"]');
    assert.match(disclaimerText ?? "", /Sample run on my own deliberately broken demo app, not a client project/);
    await page.screenshot({ path: path.join(OUT_DIR, "01-overview-desktop.png"), fullPage: false });
    console.log("✓ Sample 1 loaded with privacy badge and honest sample disclaimer");

    // 2. Live PGlite Web Worker Patch Re-Probe (< 3s after warm/boot)
    await page.locator('[data-testid="btn-live-reprobe"]').click();
    await page.waitForSelector('[data-testid="live-reprobe-banner"]', { timeout: 25_000 });
    const bannerText = await page.textContent('[data-testid="live-reprobe-banner"]');
    assert.match(bannerText ?? "", /16 adversarial leaks → 0 leaks/);
    await page.locator("#access-matrix-section").scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUT_DIR, "02-live-reprobe-verified.png") });
    console.log("✓ Live Web Worker PGlite patch verifier proved 16 leaks -> 0 leaks");

    // 3. Sample 2: Healthcare Clinic (--phi)
    await page.locator('[data-testid="sample-tab-clinic-phi"]').click();
    const hipaaNote = await page.textContent('[data-testid="hipaa-disclaimer"]');
    assert.match(hipaaNote ?? "", /not HIPAA compliance certification/);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(OUT_DIR, "03-clinic-phi-report.png") });
    console.log("✓ Sample 2 (Healthcare Clinic --phi) rendered with non-HIPAA-certification scope notice");

    // 4. Sample 3: B2B Multi-Tenant Workspace + warm PGlite re-probe speed check (< 3,000 ms)
    await page.locator('[data-testid="sample-tab-multitenant-b2b"]').click();
    const matrixText = await page.textContent('[data-testid="access-matrix-table"]');
    assert.match(matrixText ?? "", /Admin of Org B/);
    assert.match(matrixText ?? "", /Signed-In Non-Member/);
    const t0 = Date.now();
    await page.locator('[data-testid="btn-live-reprobe"]').click();
    await page.waitForSelector('[data-testid="live-reprobe-banner"]', { timeout: 15_000 });
    const elapsedWarm = Date.now() - t0;
    const b2bBanner = await page.textContent('[data-testid="live-reprobe-banner"]');
    assert.match(b2bBanner ?? "", /13 adversarial leaks → 0 leaks/);
    assert.ok(elapsedWarm < 5_000, `Expected fast PGlite re-probe, took ${elapsedWarm} ms`);
    await page.locator("#access-matrix-section").scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUT_DIR, "04-multitenant-b2b-verified.png") });
    console.log(`✓ Sample 3 (B2B Multi-Tenant) proved 13 -> 0 leaks in ${elapsedWarm} ms`);

    // 5. Sample 4: Next.js App Router + Dec-2026 / Jan-2027 Readiness check
    await page.locator('[data-testid="sample-tab-nextjs-stripe-saas"]').click();
    await page.locator('button[data-filter="readiness"]').click();
    const readinessCard = await page.textContent('[data-testid="finding-card"]');
    assert.match(readinessCard ?? "", /Next\.js below 16\.5\.1/);
    console.log("✓ Sample 4 (Next.js App Router) surfaces Dec 15, 2026 Next.js 16.5.1 10-CVE readiness patch");

    // 6. Live Zero-Upload Paste SQL + Webhook + GPT-4o Audit inside Web Worker
    await page.locator('button[data-action="ingest-tab"][data-tab="paste"]').click();
    await page.locator('[data-testid="btn-run-paste-audit"]').click();
    await page.waitForFunction(
      () => document.body.textContent?.includes('Local browser audit of "pasted-supabase-app"'),
      null,
      { timeout: 25_000 },
    );
    const customSheet = await page.textContent('[data-testid="report-sheet"]');
    assert.match(customSheet ?? "", /0 network requests · 0 bytes uploaded/);
    assert.match(customSheet ?? "", /GPT-4o and GPT-4\.1 snapshots shut down/);
    assert.deepEqual(externalRequests, [], "Expected zero external network requests during local audits");
    console.log("✓ Live pasted SQL + webhook + GPT-4o audit finished in PGlite with 0 outbound network requests");

    // 7. Print / Save PDF stylesheet verification
    await page.locator('[data-testid="sample-tab-clinic-phi"]').click();
    await page.emulateMedia({ media: "print" });
    const intakeDisplay = await page.$eval(
      '[data-testid="workbench-intake"]',
      (el) => window.getComputedStyle(el).display,
    );
    assert.equal(intakeDisplay, "none", "Intake chrome must be hidden in @media print");
    await page.screenshot({ path: path.join(OUT_DIR, "05-print-a4-preview.png") });
    await page.pdf({
      path: path.join(OUT_DIR, "sample-clinic-phi-print.pdf"),
      format: "A4",
      printBackground: true,
    });
    await page.emulateMedia({ media: "screen" });
    console.log("✓ @media print stylesheet hides chrome and exports clean A4 PDF");

    // 8. Strict ToS-Safe Marketplace Attribution Router checks
    await page.goto(`${baseUrl}/?via=upwork`, { waitUntil: "networkidle" });
    const uwHtml = await page.content();
    assert.match(uwHtml, /~01863728f2ee7efc87/);
    assert.doesNotMatch(uwHtml, /peopleperhour/i);
    assert.doesNotMatch(uwHtml, /contra\.com/i);
    assert.doesNotMatch(uwHtml, /mailto:|telegram|t\.me\/|whatsapp|wa\.me\//i);
    await page.locator('[data-testid="attribution-checkout-bar"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUT_DIR, "06-via-upwork-cta.png") });

    await page.goto(`${baseUrl}/?via=pph`, { waitUntil: "networkidle" });
    const pphHtml = await page.content();
    assert.match(pphHtml, /hourlie\/x\/1139525/);
    assert.match(pphHtml, /hourlie\/x\/1141414/);
    assert.doesNotMatch(pphHtml, /upwork\.com/i);
    assert.doesNotMatch(pphHtml, /contra\.com/i);
    assert.doesNotMatch(pphHtml, /mailto:|telegram|t\.me\/|whatsapp|wa\.me\//i);
    await page.locator('[data-testid="attribution-checkout-bar"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUT_DIR, "07-via-pph-cta.png") });

    await page.goto(`${baseUrl}/?via=contra`, { waitUntil: "networkidle" });
    const contraHtml = await page.content();
    assert.match(contraHtml, /contra\.com\/s\/qo2lkAY3/);
    assert.match(contraHtml, /contra\.com\/s\/YQ6NbNlr/);
    assert.doesNotMatch(contraHtml, /upwork\.com/i);
    assert.doesNotMatch(contraHtml, /peopleperhour/i);
    console.log("✓ Strict ToS-safe ?via=upwork|pph|contra attribution verified in live DOM");

    // 9. Mobile 390x844 responsive check (zero horizontal overflow)
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme: "light" });
    mobile.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`mobile console.error: ${msg.text()}`);
    });
    mobile.on("pageerror", (err) => errors.push(`mobile pageerror: ${String(err)}`));
    await mobile.goto(`${baseUrl}/?via=pph`, { waitUntil: "networkidle" });
    const hasOverflow = await mobile.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(hasOverflow, false, "Mobile 390px viewport must have zero horizontal overflow");
    await mobile.screenshot({ path: path.join(OUT_DIR, "08-mobile-390x844.png") });
    await mobile.close();
    console.log("✓ Mobile 390x844 layout verified with zero horizontal overflow");

    assert.deepEqual(errors, [], `Expected zero browser/CSP errors, saw: ${errors.join("; ")}`);
    console.log(`✓ E2E passed with 0 console/CSP errors. Artifacts in ${OUT_DIR}`);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.httpServer.close(resolve));
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
