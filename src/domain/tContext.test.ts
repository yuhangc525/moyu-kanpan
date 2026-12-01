import assert from "node:assert/strict";
import { it } from "node:test";
import { dayStats, assessTContext } from "./tContext.js";
import { neutralContext, daySeries } from "./tContext.testFixtures.js";
import { TTradingEngine, DEFAULT_T_SETTINGS } from "./tTrading.js";
import { applyLedgerOperation } from "./localLedger.js";
import { loadAppConfigFromObject, toUserSettings } from "../config.js";
import type { Quote } from "./types.js";
const now = new Date("2026-11-25T10:00:00+08:00");
it("uses cumulative amount and lot volume for VWAP, with an explicit arithmetic fallback", () => {
  const series = daySeries(now);
  assert.equal(dayStats(series, now)?.mean, 100);
  assert.equal(dayStats(series, now)?.meanType, "VWAP");
  const fallback = {
    ...series,
    items: series.items.map((p) => ({ ...p, amount: null, volume: null }))
  };
  assert.equal(dayStats(fallback, now)?.meanType, "分时均价");
});
it("rejects missing morning history, large gaps, stale days and malformed timestamps", () => {
  const series = daySeries(now);
  assert.equal(dayStats({ ...series, items: series.items.slice(15) }, now), null);
  assert.equal(
    dayStats({ ...series, items: series.items.filter((_, i) => i < 5 || i > 20) }, now),
    null
  );
  assert.equal(dayStats({ ...series, updatedAt: "invalid" }, now), null);
  assert.equal(dayStats(series, new Date(+now + 240000)), null);
  assert.equal(dayStats(series, new Date("2026-11-26T10:00:00+08:00")), null);
});
it("accepts fresh fallback data carrying a primary-source warning but rejects stale fallback data", () => {
  const series = { ...daySeries(now), source: "tencent" as const, error: "eastmoney:fetch failed" };
  assert.ok(dayStats(series, now));
  assert.equal(dayStats({ ...series, stale: true }, now), null);
  assert.equal(dayStats(series, new Date(+now + 240000)), null);
  const context = { ...neutralContext(now), benchmark: series };
  assert.equal(assessTContext(context, now, 100).ready, true);
});
it("suppresses buying when market and industry fall together, and selling when both strengthen", () => {
  const falling = neutralContext(now);
  falling.benchmark = daySeries(now, -1);
  falling.industry = daySeries(now, -1);
  const a = assessTContext(falling, now, 100);
  assert.equal(a.ready, true);
  assert.equal(a.buyBlocked, true);
  assert.equal(a.sellBlocked, false);
  const rising = neutralContext(now);
  rising.benchmark = daySeries(now, 1);
  rising.industry = daySeries(now, 1);
  assert.equal(assessTContext(rising, now, 100).sellBlocked, true);
  const missing = neutralContext(now);
  missing.industry = null;
  assert.equal(assessTContext(missing, now, 100).ready, false);
  assert.match(assessTContext(missing, now, 100).summary, /行业/);
});
it("missing context cancels an unfilled entry while preserving loss management for an actual open round", () => {
  let h = toUserSettings(
    loadAppConfigFromObject(
      {
        securities: [{ code: "002407", market: "SZ", name: "测试" }],
        holdings: [{ securityCode: "002407", quantity: 1000, costPrice: 100 }]
      },
      {}
    )
  ).holdings[0]!;
  h = applyLedgerOperation(
    h,
    {
      type: "calibrate",
      quantity: 1000,
      costPrice: 100,
      available: 1000,
      boughtToday: 0,
      frozen: 0,
      tLimit: 100,
      reason: ""
    },
    new Date("2026-11-24T10:00:00+08:00")
  );
  h.tSettings = { ...DEFAULT_T_SETTINGS, mode: "active" };
  const engine = new TTradingEngine();
  const quote = {
    code: "002407",
    price: 97,
    updatedAt: now.toISOString(),
    quality: { state: "fresh" }
  } as Quote;
  engine.evaluate(h, quote, now, true);
  assert.match(engine.states[h.securityCode]!.status, /背景数据不完整/);
  h = applyLedgerOperation(
    h,
    { type: "trade", side: "buy", quantity: 100, price: 100, fee: 0, tRoundId: "t-002407-1" },
    now
  );
  const signals = engine.evaluate(h, quote, now, true);
  assert.equal(signals[0]?.kind, "risk");
  assert.equal(signals[0]?.side, "sell");
});

it("excludes auction points while retaining continuous-session morning coverage", () => {
  const series = daySeries(now);
  const auction = { ...series.items[0]!, time: "2026-11-25T01:25:00.000Z" };
  assert.equal(
    dayStats({ ...series, items: [auction, ...series.items] }, now)?.points,
    series.items.length
  );
});
