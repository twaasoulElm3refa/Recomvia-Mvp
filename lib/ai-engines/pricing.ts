/** Converts provider-reported USD cost to integer microdollars without estimating missing data. */
export function actualProviderCostMicros(costUsd: unknown): number | null {
  if (typeof costUsd !== "number" || !Number.isFinite(costUsd) || costUsd < 0) return null;
  const micros = Math.round(costUsd * 1_000_000);
  // A finite USD value can still overflow or lose integer precision in micros.
  // Treat unrepresentable provider data as unknown, not as a ledger amount.
  return Number.isSafeInteger(micros) ? micros : null;
}
