# prelaunch-audit-workbench

An in-browser security and readiness audit workbench for Next.js, Vite, Lovable, Bolt, and Cursor apps built on Supabase and Stripe.

Live workbench: [https://prelaunch-audit-workbench.netlify.app](https://prelaunch-audit-workbench.netlify.app)

Most web scanners only poke your public `/rest/v1/` endpoint as an anonymous visitor. That misses cross-account reads between signed-in users, multi-tenant role escalation across organizations, `SECURITY DEFINER` RPC functions, patient health columns sent to third-party APIs without a Business Associate Agreement, and Stripe webhook handlers that parse JSON before checking `stripe-signature`.

This workbench runs those checks locally inside your browser tab. When you drop a project folder, unpack a `.zip` export, or paste SQL migrations and a webhook route, zero bytes are uploaded to any server. Postgres 18 (`@electric-sql/pglite`) boots in WebAssembly inside a dedicated Web Worker, loads a Supabase role, auth, and storage stand-in plus your SQL migrations, seeds synthetic test accounts (and organizations when a membership table exists), runs each adversarial read and write inside a rolled-back transaction, writes unified-diff patches, and re-runs the attack matrix on the patched schema to verify leaks drop to zero without locking owners out of their own rows.

## What runs in the browser tab

You can load code four ways: a local project folder (`webkitdirectory` picker or drag-and-drop), a `.zip` archive (`fflate` in-memory extraction), a public GitHub repository (`owner/repo` or `owner/repo@ref` over GitHub Commits, Trees, and raw file fetches with rate-limit handling), or pasted SQL migrations alongside a webhook route and `package.json`.

The behavioural Row Level Security probe tests `anon`, a second signed-in user, and positive owner reads and updates across every `public` table and view. When the schema defines multi-tenant membership tables (`organizations`, `organization_members`, role columns, or role lookup tables), it probes cross-organization reads and writes, signed-in non-members, self-join inserts, and member self-promotion. Clicking the patch verifier button applies the generated SQL unified diffs inside the Web Worker PGlite instance and re-runs the matrix in under three seconds.

Turning on `--phi` runs a health-data technical gap pass. It maps clinical and patient-identifier columns (`diagnosis`, `medications`, `mrn`, `date_of_birth`, insurance IDs) across migrations and generated Supabase types, then flags patient rows readable by visitors or other signed-in accounts, public storage buckets, session-replay scripts on PHI screens, unlogged mutations, and PHI fields sent to AI or messaging APIs that need a signed BAA. This lists technical code and policy gaps only, not HIPAA compliance certification or legal review.

Static and readiness passes also check Stripe webhook verification across Next.js App Router, Pages Router, Express, NestJS, and Supabase Deno Edge Functions (`constructEvent`, `constructEventAsync`, raw body vs parsed JSON, and `verify_jwt = false` in `supabase/config.toml`), scan working-tree files for leaked credentials (`service_role` JWTs, `sb_secret_`, Stripe live and test keys, `whsec_`, OpenAI, Anthropic, AWS, GitHub PATs, and private keys), and flag December 2026 and January 2027 dependency cutoffs:

- `next < 16.5.2` (and `15.x < 15.5.31`) against the December 15, 2026 8-advisory security release (6 high, 2 medium, with a `package.json` diff patch and a note on Next.js 15 LTS maintenance ending January 31, 2027)
- Google Custom Search JSON API hard sunset on January 1, 2027
- OpenAI `/v1/audio/speech` and `tts-1`, `tts-1-hd`, and `gpt-4o-mini-tts` retirement on January 6, 2027 (moving to `gpt-realtime-2.1-mini` over Realtime WebSockets or WebRTC)
- OpenAI `gpt-4o`, `gpt-4o-mini`, `gpt-4.1`, and `gpt-4.1-mini` shutdown on January 14, 2027 (moving to `gpt-6-luna`, where Chat Completions calls with `tools` or `temperature` require `reasoning_effort: "none"` or the Responses API)
- Anthropic `claude-opus-4-5` retirement on January 22, 2027 (returning HTTP 404 on the Claude API; replaced by `claude-opus-5-5`)

Four preloaded interactive sample reports let you inspect real outputs right away: Pipeline CRM (Lovable Vite + Supabase Edge Functions), Clinic Intake Portal (`--phi` health-data technical gap report), Team Workspace SaaS (B2B multi-tenant organizations and roles), and Notes Pro SaaS (Next.js App Router + Stripe + 2027 readiness). Every sample report is a run on my own deliberately broken demo app with synthetic test records, not a client project.

## Privacy guarantee

`public/_headers` ships a strict Content Security Policy:

```text
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self' https://api.github.com https://raw.githubusercontent.com; ...
```

The browser blocks outbound connections to any host other than same-origin static assets and read-only public GitHub fetches when you scan a GitHub URL. Local folder, `.zip`, and pasted audits make zero network requests.

## Local development

Requires Node.js 22.18 or newer.

```bash
npm install --legacy-peer-deps
npm run dev      # start Vite dev server
npm run check    # tsc --noEmit, eslint, prettier, vitest unit + PGlite integration suite, vite build
npm run e2e      # headless Chromium E2E against vite preview (verifies CSP, 0 outbound uploads, live PGlite re-probe)
```

## Module layout

```text
src/vfs/                  VirtualRepo + folder, .zip (fflate), GitHub REST/raw, and multi-file paste ingestion
src/engine/audit.ts       Browser audit orchestrator and <3s live unified-diff PGlite re-probe verifier
src/engine/probe/         PGlite Postgres 18 behavioural RLS & multi-tenant probe + Supabase SQL stand-in
src/engine/preflight/     Pure-TS static SQL, client bundle env, and Stripe webhook AST/lexer rules
src/engine/scanners/      Secret scanner, PHI column/BAA/tracker pass, Edge/Express/Nest webhook context, 2027 readiness
src/engine/patches/       Pure-TS Myers/LCS unified diff generator, parser, applicator, and 19 automated fixers
src/engine/rubric.ts      Severity rubric, CWE mapping, effort estimates, and plain-language founder summaries
src/worker/               Dedicated Web Worker protocol, serialized PGlite runner, and main-thread client
src/samples/              Deterministic precomputed reports + full VirtualRepo snapshots for the 4 demo apps
src/attribution/          Marketplace attribution router (?via=upwork | pph | contra)
src/ui/                   Inspection dossier sheet, interactive Role x Table Access Matrix, and A4 @media print styles
```

## Want me to run this on your app and fix what comes up?

If you don't want to run the audit or patch migrations yourself, I offer fixed-price audits and bug fixes on [Contra ($49 Supabase + Stripe audit)](https://contra.com/s/qo2lkAY3-pre-launch-security-audit-for-supabase-stripe-apps), [Contra ($95 health-app PHI leak check)](https://contra.com/s/YQ6NbNlr-check-your-supabase-health-app-for-patient-data-leaks), [PeoplePerHour ($50 Supabase + Stripe audit)](https://www.peopleperhour.com/hourlie/x/1139525), [PeoplePerHour ($95 health-app PHI audit)](https://www.peopleperhour.com/hourlie/x/1141414), and Upwork Project Catalog ([security audit, $49](https://www.upwork.com/services/product/development-it-a-security-audit-of-your-supabase-and-stripe-app-before-launch-2119630318413044276), [PHI leak check, $95](https://www.upwork.com/services/product/development-it-a-patient-data-phi-leak-check-of-your-supabase-or-lovable-health-app-2122320274043519442), [one bug fixed, $30](https://www.upwork.com/services/product/development-it-a-bug-fixed-in-your-react-vue-next-js-or-node-js-web-app-2117813508364959520)), or through my [Upwork profile](https://www.upwork.com/freelancers/~01863728f2ee7efc87).

If you'd rather fix it yourself, the companion [Claude Code & Cursor Rules Kit for Next.js, Supabase & Stripe ($29 on Gumroad)](https://sunnatulladev.gumroad.com/l/vibe-app-production-kit) packages drop-in RLS migrations, verified webhook route templates, and agent review rules alongside the free [vibe-preflight](https://github.com/atokim4/vibe-preflight) CLI and GitHub Action.

## Licence

MIT, see [LICENSE](LICENSE). Built on `@electric-sql/pglite` (Apache-2.0 / PostgreSQL), `fflate` (MIT), and self-hosted Source Serif 4 and IBM Plex fonts (SIL Open Font License).
