import type { Holding } from "../config.js";
import { ledgerBalance } from "./localLedger.js";
import { shanghaiDateKey } from "./marketClock.js";

/** Keep a closed position for today's reconciliation without deleting its ledger. */
export function isHoldingVisible(holding: Holding, now = new Date()): boolean {
  if (!holding.localLedger) return holding.quantity > 0;
  if (ledgerBalance(holding.localLedger, now).quantity > 0) return true;
  const today = shanghaiDateKey(now);
  return holding.localLedger.events.some(
    (event) =>
      Date.parse(event.at) <= now.getTime() &&
      shanghaiDateKey(new Date(event.at)) === today &&
      (event.kind === "calibration" || !event.voided)
  );
}
