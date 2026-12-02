import type { Metadata } from "next";
import { SITE_URL } from "@/lib/site-config";
import { ScanExperience } from "./scan-experience";
import { isPayPalPaymentsEnabled } from "@/lib/paypal/availability";

// The public entry page also hosts private identity-resume selectors.
export const metadata: Metadata = { referrer: "origin", alternates: { canonical: SITE_URL, languages: { "en": SITE_URL, "ar": `${SITE_URL}/ar` } } };
export const dynamic = "force-dynamic";

export default function Home() {
  return <ScanExperience paymentsEnabled={isPayPalPaymentsEnabled()} />;
}

