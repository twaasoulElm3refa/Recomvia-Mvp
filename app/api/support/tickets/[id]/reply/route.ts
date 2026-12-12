import { env } from "cloudflare:workers";
import { getAuthenticatedUser, type AuthUser } from "@/app/auth";
import { replyToSupportTicket } from "@/db/support";

export const runtime = "edge";

const MAX_BODY_BYTES = 16_384;
const BODY_TIMEOUT = Symbol("body_timeout");
const noStore = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const json = (body: unknown, status: number) => Response.json(body, { status, headers: noStore });

function rejectUpload(request: Request, error: string, status: number): Response {
  // Do not wait for upstream cleanup of an upload rejected before body parsing.
  void request.body?.cancel().catch(() => undefined);
  return json({ error }, status);
}

async function readBoundedBody(request: Request): Promise<string | null | typeof BODY_TIMEOUT> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let result = "";
  let timedOut = false;
  // One deadline for the entire upload, not renewed by individual chunks.
  const timer = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => undefined);
  }, 5_000);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (timedOut) return BODY_TIMEOUT;
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      result += decoder.decode(value, { stream: true });
    }
    return result + decoder.decode();
  } catch (error) {
    if (timedOut) return BODY_TIMEOUT;
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  let user: AuthUser | null;
  try {
    user = await getAuthenticatedUser();
  } catch {
    // Never read or publish a reply when staff identity cannot be verified.
    return rejectUpload(request, "Support is temporarily unavailable.", 503);
  }
  if (!user || !env.RECOMVIA_ADMIN_USER_ID || user.userId !== env.RECOMVIA_ADMIN_USER_ID) {
    return rejectUpload(request, "Not found.", 404);
  }

  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) {
    return rejectUpload(request, "Invalid request origin.", 403);
  }
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return rejectUpload(request, "JSON content type required.", 415);
  }
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    if (!/^(0|[1-9]\d*)$/.test(declaredLength)) {
      return rejectUpload(request, "Invalid request size.", 400);
    }
    if (Number(declaredLength) > MAX_BODY_BYTES) {
      return rejectUpload(request, "Request body is too large.", 413);
    }
  }

  let rawId: unknown;
  try {
    ({ id: rawId } = await context.params);
  } catch {
    // Route resolution can fail before the upload is read. Keep the error
    // private and release the unread body without attempting a staff write.
    return rejectUpload(request, "Support is temporarily unavailable.", 503);
  }
  if (typeof rawId !== "string" || !/^[1-9][0-9]*$/.test(rawId) || rawId.length > 15) {
    return rejectUpload(request, "Invalid ticket.", 400);
  }
  const id = Number(rawId);
  if (!Number.isSafeInteger(id)) {
    return rejectUpload(request, "Invalid ticket.", 400);
  }

  let rawReply = "";
  try {
    const text = await readBoundedBody(request);
    if (text === BODY_TIMEOUT) return json({ error: "Request body timed out." }, 408);
    if (text === null) return json({ error: "Request body is too large." }, 413);
    const payload: unknown = JSON.parse(text);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return json({ error: "Invalid request body." }, 400);
    }
    const value = (payload as Record<string, unknown>).reply;
    rawReply = typeof value === "string" ? value : "";
  } catch {
    return json({ error: "Invalid request body." }, 400);
  }
  // Validate the original reply so trimming cannot erase forbidden boundary controls.
  // Keep normal tabs and line breaks for readable Arabic and English responses.
  const unsafeReply = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/;
  const reply = rawReply.trim();
  // Escaped lone surrogates survive strict UTF-8 decoding of the JSON body.
  // Unicode mode rejects unpaired surrogates without rejecting valid supplementary characters.
  if (reply.length < 5 || reply.length > 4000 || unsafeReply.test(rawReply) || /[\ud800-\udfff]/u.test(rawReply)) {
    return json({ error: "Reply must be between 5 and 4,000 characters." }, 400);
  }

  try {
    const updated = await replyToSupportTicket(id, reply, user.userId);
    if (!updated) return json({ error: "Ticket not found." }, 404);
    return json({ ok: true, status: "answered", ticketId: id }, 200);
  } catch {
    return json({ error: "Reply could not be saved." }, 503);
  }
}
