import { normalizeVirtualPath, VirtualRepo, type VirtualFileEntry } from "./virtual-repo.ts";

export interface PasteDraft {
  projectName?: string;
  migrationPath?: string;
  migrationSql: string;
  routePath?: string;
  routeCode?: string;
  packageJson?: string;
  supabaseConfigToml?: string;
  extraFiles?: VirtualFileEntry[];
}

export class PasteIngestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PasteIngestError";
  }
}

export const DEFAULT_PASTE_DRAFT: Required<
  Pick<PasteDraft, "projectName" | "migrationPath" | "migrationSql" | "routePath" | "routeCode" | "packageJson">
> = {
  projectName: "pasted-supabase-app",
  migrationPath: "supabase/migrations/20261215090000_init.sql",
  migrationSql: `create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  customer_email text not null,
  plan text not null default 'free',
  role text not null default 'member',
  created_at timestamptz not null default now()
);

alter table public.subscriptions enable row level security;

-- Deliberate bugs for quick testing:
-- 1) USING (true) leaks every user's row to visitors and other signed-in users
-- 2) Plain users can update their own 'plan' and 'role' columns
create policy "Anyone can read subscriptions"
  on public.subscriptions for select
  using (true);

create policy "Users can update own subscription"
  on public.subscriptions for update
  to authenticated
  using (auth.uid() = user_id);
`,
  routePath: "app/api/stripe/webhook/route.ts",
  routeCode: `import Stripe from "stripe";
import { NextResponse } from "next/server";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

export async function POST(req: Request) {
  // Deliberate bug: parses JSON body directly without stripe.webhooks.constructEvent signature check
  const event = await req.json();
  if (event.type === "checkout.session.completed") {
    return NextResponse.json({ upgraded: true, model: "gpt-4o" });
  }
  return NextResponse.json({ received: true });
}
`,
  packageJson: `{
  "name": "pasted-supabase-app",
  "private": true,
  "dependencies": {
    "next": "16.4.2",
    "react": "19.2.0",
    "@supabase/supabase-js": "^2.58.0",
    "stripe": "^19.3.0",
    "openai": "^6.1.0"
  }
}
`,
};

/** Turn pasted SQL migration + webhook route + optional package.json into an auditable VirtualRepo (0 network calls). */
export function ingestPastedFiles(draft: PasteDraft): VirtualRepo {
  const entries: VirtualFileEntry[] = [];

  const sql = draft.migrationSql.trim();
  const route = (draft.routeCode ?? "").trim();
  const pkg = (draft.packageJson ?? "").trim();
  const toml = (draft.supabaseConfigToml ?? "").trim();

  if (!sql && !route && !pkg && !draft.extraFiles?.length) {
    throw new PasteIngestError(
      "Paste at least a SQL migration, a webhook route, or a package.json manifest to audit.",
    );
  }

  if (sql) {
    const rawPath = normalizeVirtualPath(draft.migrationPath || "supabase/migrations/20261215090000_schema.sql");
    const path = rawPath.endsWith(".sql") ? rawPath : `${rawPath}.sql`;
    entries.push({ path, text: `${sql}\n` });
  }

  if (route) {
    const path = normalizeVirtualPath(draft.routePath || "app/api/stripe/webhook/route.ts");
    entries.push({ path, text: `${route}\n` });
  }

  if (pkg) {
    try {
      JSON.parse(pkg);
    } catch {
      throw new PasteIngestError(
        "Pasted package.json is not valid JSON. Fix syntax errors or clear the package.json box.",
      );
    }
    entries.push({ path: "package.json", text: `${pkg}\n` });
  } else if (sql) {
    // Provide minimal @supabase/supabase-js hint so the probe knows this pasted SQL targets Supabase roles.
    entries.push({
      path: "package.json",
      text: JSON.stringify(
        {
          name: draft.projectName || "pasted-supabase-app",
          private: true,
          dependencies: { "@supabase/supabase-js": "^2.58.0" },
        },
        null,
        2,
      ),
    });
  }

  if (toml) {
    entries.push({ path: "supabase/config.toml", text: `${toml}\n` });
  }

  for (const extra of draft.extraFiles ?? []) {
    const clean = normalizeVirtualPath(extra.path);
    if (clean && extra.text.trim()) {
      entries.push({ path: clean, text: extra.text });
    }
  }

  return VirtualRepo.fromEntries({
    name: (draft.projectName ?? "").trim() || "pasted-supabase-app",
    sourceKind: "paste",
    entries,
    stripRoot: false,
    outboundRequests: 0,
  });
}
