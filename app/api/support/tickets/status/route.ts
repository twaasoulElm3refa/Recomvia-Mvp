import { findTicketForRequester } from "@/db/support";

export const runtime = "edge";

const MAX_BODY_BYTES = 512;
const BODY_TIMEOUT_MS = 5_000;
const BODY_TIMED_OUT = Symbol("ticket status body timed out");
const noStore = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const json = (body: unknown, status: number) => Response.json(body, { status, headers: noStore });

function rejectUpload(request: Request, error: string, status: number): Response {
  // Release unread uploads without waiting for upstream cleanup.
  void request.body?.cancel().catch(() => undefined);
  return json({ error }, status);
}

async function readBoundedBody(request: Request): Promise<string | null | typeof BODY_TIMED_OUT> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytesRead = 0;
  let result = "";
  let timedOut = false;
  // Bound the entire upload, including partial chunks, before private ticket lookup.
  const timer = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => undefined);
  }, BODY_TIMEOUT_MS);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (timedOut) return BODY_TIMED_OUT;
      if (done) break;
      bytesRead += value.byteLength;
      if (bytesRead > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      result += decoder.decode(value, { stream: true });
    }
    return result + decoder.decode();
  } catch (error) {
    if (timedOut) return BODY_TIMED_OUT;
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

// SQLite CURRENT_TIMESTAMP produces canonical UTC strings. Validate the
// runtime projection before exposing timestamps or comparing ticket versions.
function isTicketTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return false;
  const iso = value.replace(" ", "T") + ".000Z";
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) && date.toISOString() === iso;
}

async function hash(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) {
    return rejectUpload(request, "Invalid request origin.", 403);
  }
  const mediaType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/json") {
    return rejectUpload(request, "JSON content type required.", 415);
  }
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null && !/^(0|[1-9]\d*)$/.test(declaredLength)) {
    return rejectUpload(request, "Invalid request body.", 400);
  }
  if (declaredLength !== null && Number(declaredLength) > MAX_BODY_BYTES) {
    return rejectUpload(request, "Request too large.", 413);
  }

  let payload: { reference?: unknown; accessKey?: unknown };
  try {
    const body = await readBoundedBody(request);
    if (body === BODY_TIMED_OUT) return json({ error: "Request body timed out." }, 408);
    if (body === null) return json({ error: "Request too large." }, 413);
    const value: unknown = JSON.parse(body);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return json({ error: "Invalid request body." }, 400);
    }
    payload = value;
  } catch {
    return json({ error: "Invalid request body." }, 400);
  }

  const rawReference = typeof payload.reference === "string" ? payload.reference.trim() : "";
  const accessKey = typeof payload.accessKey === "string" ? payload.accessKey.trim() : "";
  // Validate the ASCII credential before case normalization: Unicode characters
  // such as sharp S and dotless i must not alias a server-issued reference.
  if (!/^[Rr][Cc][Vv]-[A-Za-z0-9]+-[A-Fa-f0-9]{6}$/.test(rawReference) || !/^[a-f0-9]{36}$/.test(accessKey)) {
    return json({ error: "Ticket not found." }, 404);
  }
  const reference = rawReference.toUpperCase();

  try {
    const ticket = await findTicketForRequester(reference, await hash(accessKey));
    if (!ticket || ticket.publicId !== reference) return json({ error: "Ticket not found." }, 404);
    // Fail closed on contradictory storage records instead of exposing a reply
    // that the ticket state does not authorize or confirming a nonexistent reply.
    // Legacy or corrupted replies must also meet the current text safety bound.
    if (
      (ticket.status !== "open" && ticket.status !== "answered") ||
      (ticket.status === "open" && ticket.humanReply !== null) ||
      (ticket.status === "answered" && (
        typeof ticket.humanReply !== "string" || !ticket.humanReply.trim() ||
        ticket.humanReply.length > 4000 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(ticket.humanReply) ||
        /[\ud800-\udfff]/u.test(ticket.humanReply)
      ))
    ) {
      return json({ error: "Support status is temporarily unavailable." }, 503);
    }
    if (
      !isTicketTimestamp(ticket.createdAt) || !isTicketTimestamp(ticket.updatedAt) ||
      ticket.updatedAt < ticket.createdAt ||
      (ticket.status === "open" && ticket.answeredAt !== null) ||
      (ticket.status === "answered" && (
        !isTicketTimestamp(ticket.answeredAt) ||
        ticket.answeredAt < ticket.createdAt || ticket.answeredAt > ticket.updatedAt
      ))
    ) {
      return json({ error: "Support status is temporarily unavailable." }, 503);
    }
    // Keep the public tracking response independent of the storage projection.
    // Internal columns added to the lookup must never become public by accident.
    return json({
      publicId: ticket.publicId,
      status: ticket.status,
      humanReply: ticket.humanReply,
      createdAt: ticket.createdAt,
      updatedAt: ticket.updatedAt,
      answeredAt: ticket.answeredAt,
    }, 200);
  } catch {
    return json({ error: "Support status is temporarily unavailable." }, 503);
  }
}
