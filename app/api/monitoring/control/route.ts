import { getAuthenticatedUser, type AuthUser } from "@/app/auth";
import { MonitoringControlError, setMonitoringScheduleState } from "@/db/monitoring-controls";

export const runtime = "edge";
const respond = (data: unknown, status: number) => Response.json(data, {
  status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});

// Reject before reading any bytes; transport cleanup must not delay the reply.
function rejectUpload(request: Request, code: string, status: number) {
  void request.body?.cancel().catch(() => undefined);
  return respond({ code }, status);
}

export async function POST(request: Request) {
  let user: AuthUser | null;
  try {
    user = await getAuthenticatedUser();
  } catch {
    // Fail closed before reading the upload or changing a monitoring schedule.
    return rejectUpload(request, "temporarily_unavailable", 503);
  }
  if (!user) return rejectUpload(request, "sign_in", 401);
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) return rejectUpload(request, "invalid_origin", 403);
  if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get("content-type") ?? "")) {
    return rejectUpload(request, "invalid_request", 415);
  }
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    if (!/^(0|[1-9]\d*)$/.test(declaredLength)) return rejectUpload(request, "invalid_request", 400);
    if (Number(declaredLength) > 300) return rejectUpload(request, "invalid_request", 413);
  }
  let body: unknown;
  try {
    const reader = request.body?.getReader();
    if (!reader) return respond({ code: "invalid_request" }, 400);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0;
    let text = "";
    let timedOut = false;
    // One deadline for the entire upload; cancellation must not hold the response open.
    const timer = setTimeout(() => {
      timedOut = true;
      void reader.cancel().catch(() => undefined);
    }, 5_000);
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (timedOut) return respond({ code: "invalid_request" }, 408);
        if (done) break;
        size += value.byteLength;
        if (size > 300) {
          void reader.cancel().catch(() => undefined);
          return respond({ code: "invalid_request" }, 413);
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } catch (error) {
      if (timedOut) return respond({ code: "invalid_request" }, 408);
      void reader.cancel().catch(() => undefined);
      throw error;
    } finally {
      clearTimeout(timer);
      reader.releaseLock();
    }
    body = JSON.parse(text);
  } catch {
    return respond({ code: "invalid_request" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return respond({ code: "invalid_request" }, 400);
  const { scheduleId, action } = body as { scheduleId?: unknown; action?: unknown };
  if (typeof scheduleId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(scheduleId) ||
      (action !== "pause" && action !== "resume")) {
    return respond({ code: "invalid_request" }, 400);
  }

  try {
    const result = await setMonitoringScheduleState(user.userId, scheduleId, action);
    // Keep the client contract separate from the storage projection: future
    // internal schedule fields must not be serialized into a customer response.
    return respond({
      scheduleId,
      state: result.state,
      nextRunAt: result.nextRunAt,
      changed: result.changed,
      scanStarted: false,
    }, 200);
  } catch (error) {
    if (error instanceof MonitoringControlError) {
      return respond({ code: error.code }, error.code === "subscription_required" ? 403 : 404);
    }
    return respond({ code: "temporarily_unavailable" }, 503);
  }
}
