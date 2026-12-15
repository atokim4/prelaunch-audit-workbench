export type AttributionChannel = "upwork" | "pph" | "contra" | "default";

export interface CheckoutOfferLink {
  id: string;
  platform: "Upwork" | "PeoplePerHour" | "Contra";
  label: string;
  priceTag: string;
  turnaround: string;
  url: string;
  primary?: boolean;
}

export interface AttributionConfig {
  channel: AttributionChannel;
  heading: string;
  subcopy: string;
  note?: string;
  offers: CheckoutOfferLink[];
  /** Only show open-source repository reference in default (non-marketplace) mode so marketplace views stay 100% single-platform. */
  showOssRepoLink: boolean;
}

const UPWORK_OFFERS: CheckoutOfferLink[] = [
  {
    id: "upwork-catalog-audit",
    platform: "Upwork",
    label: "Supabase + Stripe Security Audit (Catalog)",
    priceTag: "$49",
    turnaround: "2 days",
    url: "https://www.upwork.com/services/product/development-it-a-security-audit-of-your-supabase-and-stripe-app-before-launch-2119630318413044276",
    primary: true,
  },
  {
    id: "upwork-catalog-phi",
    platform: "Upwork",
    label: "Health-App Patient Data (PHI) Leak Check (Catalog)",
    priceTag: "$95",
    turnaround: "3 days",
    url: "https://www.upwork.com/services/product/development-it-a-patient-data-phi-leak-check-of-your-supabase-or-lovable-health-app-2122320274043519442",
  },
  {
    id: "upwork-catalog-bugfix",
    platform: "Upwork",
    label: "One Bug Fixed in React / Next.js / Node (Catalog)",
    priceTag: "$30",
    turnaround: "1 day",
    url: "https://www.upwork.com/services/product/development-it-a-bug-fixed-in-your-react-vue-next-js-or-node-js-web-app-2117813508364959520",
  },
  {
    id: "upwork-profile",
    platform: "Upwork",
    label: "Message Sunnatulla E. on Upwork",
    priceTag: "Upwork Chat",
    turnaround: "UTC+5",
    url: "https://www.upwork.com/freelancers/~01863728f2ee7efc87",
  },
];

const PPH_OFFERS: CheckoutOfferLink[] = [
  {
    id: "pph-1139525",
    platform: "PeoplePerHour",
    label: "Supabase + Stripe RLS & Webhook Audit (Offer #1139525)",
    priceTag: "$50",
    turnaround: "2 days",
    url: "https://www.peopleperhour.com/hourlie/x/1139525",
    primary: true,
  },
  {
    id: "pph-1141414",
    platform: "PeoplePerHour",
    label: "Health-App Patient Data (PHI) Leak Audit (Offer #1141414)",
    priceTag: "$95",
    turnaround: "3 days",
    url: "https://www.peopleperhour.com/hourlie/x/1141414",
  },
  {
    id: "pph-chat-check",
    platform: "PeoplePerHour",
    label: "Message on PeoplePerHour for a Free 3-Point Surface Check",
    priceTag: "PPH Chat",
    turnaround: "Send live URL",
    url: "https://www.peopleperhour.com/freelancer/technology-programming/sunnatulla-erkinov-full-stack-developer-react-next-js-zxnwxjxx",
  },
];

const CONTRA_OFFERS: CheckoutOfferLink[] = [
  {
    id: "contra-s4",
    platform: "Contra",
    label: "Pre-Launch Security Audit for Supabase + Stripe Apps",
    priceTag: "$49",
    turnaround: "2 days",
    url: "https://contra.com/s/qo2lkAY3-pre-launch-security-audit-for-supabase-stripe-apps",
    primary: true,
  },
  {
    id: "contra-s5",
    platform: "Contra",
    label: "Supabase Health-App Patient Data (PHI) Leak Audit",
    priceTag: "$95",
    turnaround: "3 days",
    url: "https://contra.com/s/YQ6NbNlr-check-your-supabase-health-app-for-patient-data-leaks",
  },
  {
    id: "contra-profile",
    platform: "Contra",
    label: "Book or Message Sunnatulla E. on Contra",
    priceTag: "Contra",
    turnaround: "0% client fee",
    url: "https://contra.com/sunnatulla_dev",
  },
];

/** Parse `?via=upwork|pph|contra` from a query string (`window.location.search`). */
export function parseAttributionChannel(search: string): AttributionChannel {
  const params = new URLSearchParams(search.startsWith("?") ? search : `?${search}`);
  const raw = (params.get("via") ?? "").trim().toLowerCase();
  if (raw === "upwork" || raw === "uw") return "upwork";
  if (raw === "pph" || raw === "peopleperhour") return "pph";
  if (raw === "contra") return "contra";
  return "default";
}

/**
 * Resolve strict Rule-2 ToS-safe marketplace attribution config:
 * - `?via=upwork`: ONLY Upwork Project Catalog + Upwork profile ~01863728f2ee7efc87 (hides PPH and Contra completely).
 * - `?via=pph`: ONLY PeoplePerHour offers 1139525 ($50) & 1141414 ($95) + PPH chat check CTA (hides Upwork and Contra).
 * - `?via=contra`: ONLY Contra services S4 ($49) & S5 ($95) + Contra profile (hides Upwork and PPH).
 * - Default: Clean multi-platform checkout bar listing Contra, PeoplePerHour, and Upwork Project Catalog.
 * Zero email, Telegram, WhatsApp, or off-platform payment links exist in any mode.
 */
export function resolveAttribution(search: string): AttributionConfig {
  const channel = parseAttributionChannel(search);

  if (channel === "upwork") {
    return {
      channel: "upwork",
      heading: "Order via Upwork Project Catalog or message Sunnatulla in Upwork chat",
      subcopy:
        "Want a hand-reviewed audit report, verified migration fixes, and optional read-only live PostgREST verification on your project? All communication and checkout stay strictly on Upwork.",
      offers: UPWORK_OFFERS,
      showOssRepoLink: false,
    };
  }

  if (channel === "pph") {
    return {
      channel: "pph",
      heading: "Book this audit on PeoplePerHour or message with your live URL",
      subcopy:
        "Message on PeoplePerHour with your live URL for a free 3-point surface check, or order a fixed-price audit + verified patch pack directly through PeoplePerHour escrow.",
      offers: PPH_OFFERS,
      showOssRepoLink: false,
    };
  }

  if (channel === "contra") {
    return {
      channel: "contra",
      heading: "Book a hand-reviewed audit & patch delivery on Contra",
      subcopy:
        "Order the fixed-price Supabase + Stripe security audit ($49) or health-app PHI technical gap check ($95) directly on Contra, with optional custom fix implementation.",
      offers: CONTRA_OFFERS,
      showOssRepoLink: false,
    };
  }

  return {
    channel: "default",
    heading: "Need a hand-reviewed audit + applied fixes on your app?",
    subcopy:
      "Book a fixed-price audit report (including manual review, verified migration & webhook patches, and optional consented read-only live Supabase drift check) on your preferred marketplace:",
    offers: [
      CONTRA_OFFERS[0]!,
      CONTRA_OFFERS[1]!,
      PPH_OFFERS[0]!,
      PPH_OFFERS[1]!,
      UPWORK_OFFERS[2]!,
      UPWORK_OFFERS[0]!,
      UPWORK_OFFERS[1]!,
      UPWORK_OFFERS[3]!,
    ],
    showOssRepoLink: true,
  };
}

/** Preserve `?via=` when updating `?sample=` in the browser address bar so marketplace attribution never drops. */
export function buildShareQuery(currentSearch: string, updates: Record<string, string | null>): string {
  const params = new URLSearchParams(currentSearch.startsWith("?") ? currentSearch : `?${currentSearch}`);
  for (const [key, value] of Object.entries(updates)) {
    if (value === null || value === "") params.delete(key);
    else params.set(key, value);
  }
  const str = params.toString();
  return str ? `?${str}` : "";
}
