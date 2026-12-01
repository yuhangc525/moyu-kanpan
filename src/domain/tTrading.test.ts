import { neutralContext } from "./tContext.testFixtures.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import {
  TTradingEngine as BaseTTradingEngine,
  DEFAULT_T_SETTINGS,
  normalizeTSettings,
  tSignalNotification,
  type TSignal,
  tActualRounds,
  type TSettings
} from "./tTrading.js";
import { applyLedgerOperation } from "./localLedger.js";
import { loadAppConfigFromObject, toUserSettings, assertSavableSettings } from "../config.js";
import { applyPortfolioAction } from "./portfolioActions.js";
import type { Quote } from "./types.js";
import { exportProfile, previewProfileImport } from "../settings/profile.js";
class TTradingEngine extends BaseTTradingEngine {
  override evaluate(
    h: Parameters<BaseTTradingEngine["evaluate"]>[0],
    q: Quote | undefined,
    now: Date,
    safe: boolean
  ) {
    return super.evaluate(h, q, now, safe, neutralContext(now));
  }
}
const start = new Date("2026-11-25T10:00:00+08:00");
it("notifies simulated signals explicitly and honors desktop, sound and mode settings", () => {
  const signal: TSignal = {
    id: "test",
    roundId: "test",
    at: start.toISOString(),
    expiresAt: new Date(+start + 60000).toISOString(),
    side: "buy",
    quantity: 100,
    price: 20,
    limit: 20.02,
    reason: "满足条件",
    kind: "open",
    mode: "shadow"
  };
  const settings = { ...DEFAULT_T_SETTINGS, mode: "shadow" as const };
  const simulated = tSignalNotification("000001", settings, signal)!;
  assert.match(simulated.title, /模拟做 T/);
  assert.match(simulated.body, /不下单、不修改真实持仓/);
  assert.equal(simulated.silent, true);
  assert.equal(tSignalNotification("000001", { ...settings, desktop: false }, signal), null);
  assert.equal(tSignalNotification("000001", { ...settings, mode: "off" }, signal), null);
  assert.equal(tSignalNotification("000001", { ...settings, mode: "active" }, signal), null);
  const active = tSignalNotification(
    "000001",
    { ...settings, mode: "active", sound: true },
    { ...signal, mode: "active" }
  )!;
  assert.doesNotMatch(active.title, /模拟/);
  assert.match(active.body, /登记实际成交/);
  assert.equal(active.silent, false);
});
function holding(mode: TSettings["mode"] = "shadow") {
  const s = toUserSettings(
    loadAppConfigFromObject(
      {
        securities: [{ code: "002407", market: "SZ", name: "示例" }],
        holdings: [{ securityCode: "002407", quantity: 1000, costPrice: 100 }]
      },
      {}
    )
  );
  const h = applyLedgerOperation(
    s.holdings[0]!,
    {
      type: "calibrate",
      quantity: 1000,
      costPrice: 100,
      available: 1000,
      boughtToday: 0,
      frozen: 0,
      tLimit: 200,
      reason: ""
    },
    new Date("2026-11-24T10:00:00+08:00")
  );
  h.tSettings = {
    ...DEFAULT_T_SETTINGS,
    mode,
    quantity: 100,
    maxRounds: 1,
    minNetPercent: 0.1,
    commissionRate: 0,
    minimumFee: 0,
    sellTaxRate: 0,
    transferRate: 0
  };
  return h;
}
function quote(price: number, now: Date): Quote {
  return {
    code: "002407",
    market: "SZ",
    name: "示例",
    price,
    previousClose: 100,
    change: price - 100,
    changePercent: price - 100,
    high: 102,
    low: 98,
    open: 100,
    amount: 0,
    volume: 0,
    source: "eastmoney",
    updatedAt: now.toISOString(),
    quality: { state: "fresh", receivedAt: now.toISOString(), reasons: [] }
  };
}
function warm(e: TTradingEngine, h: ReturnType<typeof holding>) {
  for (let i = 0; i < 45; i++) {
    const now = new Date(+start + i * 3000);
    e.evaluate(h, quote(100, now), now, true);
  }
  const high = new Date(+start + 138000);
  e.evaluate(h, quote(102, high), high, true);
  const now = new Date(+start + 141000);
  return { signals: e.evaluate(h, quote(101.8, now), now, true), now };
}
it("validates settings and preserves through configuration and profile import", () => {
  for (const patch of [
    { quantity: 101 },
    { mode: "unknown" },
    { maxCash: -1 },
    { minNetPercent: 0 },
    { maxRounds: 1.5 }
  ])
    assert.throws(() => normalizeTSettings({ ...DEFAULT_T_SETTINGS, ...patch }));
  const h = holding();
  const s = toUserSettings(
    loadAppConfigFromObject(
      { securities: [{ code: h.securityCode, market: "SZ", name: "示例" }], holdings: [h] },
      {}
    )
  );
  const changed = applyPortfolioAction(s, {
    action: "t-settings",
    code: h.securityCode,
    settings: h.tSettings
  });
  assertSavableSettings(changed);
  const p = previewProfileImport(changed, exportProfile(changed), "replace");
  assert.equal(p.valid, true, JSON.stringify(p.issues));
  assert.equal(p.nextSettings!.holdings[0]?.tSettings?.mode, "shadow");
});
it("waits for a deviation and reversal, and does not fill simulation on its signal tick", () => {
  const h = holding(),
    e = new TTradingEngine();
  const { signals, now } = warm(e, h);
  assert.equal(signals.length, 1);
  assert.equal(signals[0]?.side, "sell");
  assert.equal(e.states[h.securityCode]?.simulation, undefined);
  const next = new Date(+now + 3000);
  e.evaluate(h, quote(101.8, next), next, true);
  assert.equal(e.states[h.securityCode]?.simulation?.side, "sell");
  assert.equal(h.quantity, 1000);
  assert.equal(h.localLedger?.events.length, 1);
});
it("completes a separate simulated round, deducts fees and stops at the round limit", () => {
  const h = holding(),
    e = new TTradingEngine();
  const { now } = warm(e, h);
  for (const [offset, price] of [
    [3000, 101.8],
    [6000, 100],
    [9000, 100]
  ]) {
    const t = new Date(+now + offset!);
    e.evaluate(h, quote(price!, t), t, true);
  }
  const st = e.states[h.securityCode]!;
  assert.equal(st.simulatedRounds, 1);
  assert.ok(Math.abs(st.simulatedPnl - 180) < 0.0001);
  assert.equal(st.simulatedAvailable, 900);
  assert.equal(st.simulation, undefined);
  const t = new Date(+now + 12000);
  assert.equal(e.evaluate(h, quote(102, t), t, true).length, 0);
  assert.match(st.status, /次数/);
});
it("formal signal waits for tagged actual deals; unrelated trades do not advance a round", () => {
  let h = holding("active");
  const e = new TTradingEngine();
  const { signals, now } = warm(e, h);
  const signal = signals[0]!;
  const t = new Date(+now + 3000);
  assert.equal(e.evaluate(h, quote(100, t), t, true).length, 0);
  assert.match(e.states[h.securityCode]!.status, /等待登记/);
  h = applyLedgerOperation(
    h,
    { type: "trade", side: "sell", quantity: 100, price: 101.8, fee: 0, tRoundId: signal.roundId },
    t
  );
  const next = new Date(+now + 6000);
  const close = e.evaluate(h, quote(100, next), next, true)[0]!;
  assert.equal(close.kind, "close");
  assert.equal(close.roundId, signal.roundId);
  assert.equal(close.side, "buy");
  h = applyLedgerOperation(
    h,
    { type: "trade", side: "buy", quantity: 100, price: 100, fee: 0, tRoundId: signal.roundId },
    next
  );
  const actual = tActualRounds(h, next);
  assert.equal(actual.closed, 1);
  assert.ok(Math.abs(actual.pnl - 180) < 0.001);
});
it("suppresses stale data and out-of-session signals, invalidates pending and never creates unbacked buys", () => {
  const h = holding(),
    e = new TTradingEngine();
  const { now } = warm(e, h);
  const stale = new Date(+now + 40000);
  e.evaluate(h, quote(100, now), stale, true);
  assert.equal(e.states[h.securityCode]!.pending, undefined);
  assert.match(e.states[h.securityCode]!.status, /新鲜/);
  const closed = new Date("2026-11-25T15:10:00+08:00");
  assert.equal(e.evaluate(h, quote(100, closed), closed, true).length, 0);
  const tiny = holding();
  tiny.localLedger!.events[0] = {
    ...tiny.localLedger!.events[0]!,
    at: start.toISOString(),
    available: 0,
    boughtToday: 1000
  } as import("./localLedger.js").LedgerCalibration;
  const en = new TTradingEngine();
  assert.equal(warm(en, tiny).signals.length, 0);
  assert.match(en.states[h.securityCode]!.status, /不足/);
});
it("ignores a signal without changing holdings and does not repeat immediately", () => {
  const h = holding("active"),
    e = new TTradingEngine();
  const { signals, now } = warm(e, h);
  e.dismiss(h.securityCode, signals[0]!.id);
  assert.equal(e.states[h.securityCode]!.pending, undefined);
  assert.equal(h.quantity, 1000);
  const t = new Date(+now + 3000);
  assert.equal(e.evaluate(h, quote(101.8, t), t, true).length, 0);
  assert.match(e.states[h.securityCode]!.status, /冷却/);
});

it("checks buy-first cash limits and emits loss handling instead of opening another round", () => {
  const h = holding("active");
  h.tSettings!.direction = "buy";
  const e = new TTradingEngine();
  for (let i = 0; i < 45; i++) {
    const t = new Date(+start + i * 3000);
    e.evaluate(h, quote(100, t), t, true);
  }
  const low = new Date(+start + 138000);
  e.evaluate(h, quote(98, low), low, true);
  const now = new Date(+start + 141000);
  const signal = e.evaluate(h, quote(98.2, now), now, true)[0]!;
  assert.equal(signal.side, "buy");
  const traded = applyLedgerOperation(
    h,
    { type: "trade", side: "buy", quantity: 100, price: 98.2, fee: 0, tRoundId: signal.roundId },
    now
  );
  const later = new Date(+now + 3000);
  const risk = e.evaluate(traded, quote(96, later), later, true)[0]!;
  assert.equal(risk.kind, "risk");
  assert.equal(risk.side, "sell");
  const blocked = holding();
  blocked.tSettings!.maxCash = 1;
  blocked.tSettings!.direction = "buy";
  const en = new TTradingEngine();
  for (let i = 0; i < 45; i++) {
    const t = new Date(+start + i * 3000);
    en.evaluate(blocked, quote(100, t), t, true);
  }
  en.evaluate(blocked, quote(98, low), low, true);
  assert.equal(en.evaluate(blocked, quote(98.2, now), now, true).length, 0);
  assert.match(en.states[h.securityCode]!.status, /资金上限/);
});
