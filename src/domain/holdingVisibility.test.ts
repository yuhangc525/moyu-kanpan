import assert from "node:assert/strict";
import { it } from "node:test";
import { loadAppConfigFromObject, toUserSettings } from "../config.js";
import { applyLedgerOperation } from "./localLedger.js";
import { isHoldingVisible } from "./holdingVisibility.js";
import { visibleWatchlistCodes, HOLDINGS_WATCHLIST_GROUP_ID } from "./watchlistGroups.js";

it("keeps today's closed position, hides it at Shanghai midnight and preserves manual watchlists", () => {
  const settings = toUserSettings(
    loadAppConfigFromObject(
      {
        securities: [{ code: "000001", market: "SZ", name: "测试股票" }],
        holdings: [{ securityCode: "000001", quantity: 100, costPrice: 10 }],
        watchlist: []
      },
      {}
    )
  );
  const at = new Date("2026-11-30T10:00:00+08:00");
  const initialized = applyLedgerOperation(
    settings.holdings[0]!,
    {
      type: "calibrate",
      quantity: 100,
      costPrice: 10,
      available: 100,
      boughtToday: 0,
      frozen: 0,
      tLimit: 0,
      reason: "测试"
    },
    at
  );
  const closed = applyLedgerOperation(
    initialized,
    {
      type: "trade",
      side: "sell",
      quantity: 100,
      price: 11,
      fee: 0
    },
    at
  );
  settings.holdings = [closed];
  const before = new Date("2026-11-30T23:59:59+08:00");
  const after = new Date("2026-12-01T00:00:00+08:00");
  const original = structuredClone(closed);
  assert.equal(isHoldingVisible(initialized, after), true);
  assert.equal(isHoldingVisible(closed, before), true);
  assert.equal(isHoldingVisible(closed, after), false);
  assert.deepEqual(visibleWatchlistCodes(settings, HOLDINGS_WATCHLIST_GROUP_ID, after), []);
  assert.deepEqual(visibleWatchlistCodes(settings, "", after), []);
  settings.watchlist.push({ securityCode: "000001", visible: true, order: 0, groupId: "all" });
  assert.deepEqual(visibleWatchlistCodes(settings, "", after), ["000001"]);
  assert.deepEqual(closed, original);
  const reopened = applyLedgerOperation(
    closed,
    {
      type: "trade",
      side: "buy",
      quantity: 100,
      price: 10,
      fee: 0
    },
    after
  );
  assert.equal(isHoldingVisible(reopened, after), true);
});
