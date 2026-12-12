import type { Metadata } from "next";
import { env } from "cloudflare:workers";
import { notFound } from "next/navigation";
import { AppShell } from "@/app/components/app-shell";
import { NavigationLink as Link } from "@/app/components/navigation-link";
import { requireAuthenticatedUser } from "@/app/auth";
import { listSupportTickets } from "@/db/support";
import { SupportInbox } from "./support-inbox";

export const dynamic = "force-dynamic";
export const runtime = "edge";

export const metadata: Metadata = {
  title: "Human Support Inbox",
  robots: { index: false, follow: false },
};

// Remove historical URL parameters before crossing the server/client boundary.
function sourcePathForClient(value: string): string {
  // Legacy records bypass current submission validation. Bound the canonical
  // pathname and reject unsafe raw Unicode before URL normalization or serialization.
  if (!/^\/(?!\/)/.test(value) ||
      /[\\\u0000-\u001f\u007f-\u009f\u061c\u200e-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(value) ||
      /[\ud800-\udfff]/u.test(value)) return "";
  try {
    const origin = "https://recomvia.invalid";
    const url = new URL(value, origin);
    return url.origin === origin && !url.pathname.startsWith("//") && url.pathname.length <= 500 ? url.pathname : "";
  } catch {
    return "";
  }
}

export default async function SupportInboxPage() {
  const user = await requireAuthenticatedUser();
  if (!env.RECOMVIA_ADMIN_USER_ID || user.userId !== env.RECOMVIA_ADMIN_USER_ID) notFound();
  const tickets = (await listSupportTickets()).map((ticket) => ({
    // Only fields needed by the staff UI may cross the server/client boundary.
    // Future storage columns (including credential hashes) must stay server-side.
    id: ticket.id,
    publicId: ticket.publicId,
    requesterName: ticket.requesterName,
    requesterEmail: ticket.requesterEmail,
    question: ticket.question,
    pageUrl: sourcePathForClient(ticket.pageUrl),
    status: ticket.status,
    humanReply: ticket.humanReply,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
    answeredAt: ticket.answeredAt,
  }));
  return <AppShell title="Human support inbox" description="Questions the grounded assistant could not answer. Review the original question and publish a reply that the visitor can retrieve privately."><><Link href="/support/fix-reviews" className="mb-6 inline-block text-sm font-bold text-blue-700 underline">Fix Review Queue · طلبات مراجعة الإصلاح</Link><SupportInbox initialTickets={tickets} /></></AppShell>;
}
