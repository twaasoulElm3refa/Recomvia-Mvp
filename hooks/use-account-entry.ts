"use client";

import { useEffect, useState } from "react";

export function useAccountEntry() {
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    // The public navigation must not keep a stalled session request alive.
    const timer = setTimeout(() => controller.abort(), 5_000);
    fetch("/api/session", {
      cache: "no-store",
      signal: controller.signal,
      // This GET requires neither page identifiers nor a redirected destination.
      referrerPolicy: "no-referrer",
      redirect: "error",
    })
      .then((response): Promise<unknown> =>
        !controller.signal.aborted && response.status === 200 ? response.json() : Promise.resolve(null))
      .then((data) => {
        // Only the complete, expected session response can change navigation.
        // A timed-out or superseded effect must never update it.
        if (controller.signal.aborted || !data || typeof data !== "object" || Array.isArray(data)) return;
        const session = data as Record<string, unknown>;
        if (Object.keys(session).length === 1 && typeof session.signedIn === "boolean") {
          setSignedIn(session.signedIn);
        }
      })
      .catch(() => {})
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, []);
  return signedIn;
}
