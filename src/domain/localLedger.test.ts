import { calculateRiskSnapshot } from "./risk.js";
import type { Quote } from "./types.js";
import { exportProfile, previewProfileImport } from "../settings/profile.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { loadAppConfigFromObject, toUserSettings, assertSavableSettings } from "../config.js";
import {
  applyLedgerOperation,
  ledgerBalance,
  ledgerPerformance,
  estimateTradeFee,
  ledgerFingerprint,
  normalizeLocalLedger,
  type LedgerOperation
} from "./localLedger.js";
import { applyPortfolioAction } from "./portfolioActions.js";
import {
  createLedgerDraft,
  ledgerDraftOperation,
  ledgerSummary,
  renderLedgerPanel
} from "../presentation/localLedger.js";

const monday = new Date("2026-11-23T10:00:00+08:00");
const tuesday = new Date("2026-11-24T10:00:00+08:00");
function settings() {
  return toUserSettings(
    loadAppConfigFromObject(
      {
        securities: [{ code: "002407", market: "SZ", name: "多氟多" }],
        holdings: [{ securityCode: "002407", quantity: 5000, costPrice: 20 }]
      },
      {}
    )
  );
}
const calibration: LedgerOperation = {
  type: "calibrate",
  quantity: 5000,
  costPrice: 20,
  available: 5000,
  boughtToday: 0,
  frozen: 0,
  tLimit: 1000,
  reason: "初次核对"
};
function holding() {
  return applyLedgerOperation(settings().holdings[0]!, calibration, monday);
}

it("requires initialization, leaves legacy holdings untouched and rejects stale requests", () => {
  const s = settings();
  assert.match(ledgerSummary(s.holdings[0]!), /待校准/);
  assert.throws(
    () =>
      applyLedgerOperation(
        s.holdings[0]!,
        { type: "trade", side: "buy", quantity: 100, price: 10, fee: 0 },
        monday
      ),
    /先校准/
  );
  assert.throws(
    () =>
      applyPortfolioAction(s, {
        action: "ledger",
        code: "002407",
        expected: "old",
        operation: calibration
      }),
    /已变化/
  );
  const next = applyPortfolioAction(s, {
    action: "ledger",
    code: "002407",
    expected: ledgerFingerprint(s.holdings[0]!),
    operation: calibration
  });
  assert.ok(next.holdings[0]?.localLedger);
  assert.equal(s.holdings[0]?.localLedger, undefined);
});

it("implements T+1 and keeps sellable inventory consumed after a completed round trip", () => {
  let h = holding();
  h = applyLedgerOperation(
    h,
    { type: "trade", side: "buy", quantity: 1000, price: 10, fee: 5 },
    monday
  );
  assert.equal(ledgerBalance(h.localLedger!, monday).quantity, 6000);
  assert.equal(ledgerBalance(h.localLedger!, monday).available, 5000);
  h = applyLedgerOperation(
    h,
    { type: "trade", side: "sell", quantity: 1000, price: 10.2, fee: 8 },
    monday
  );
  assert.equal(h.quantity, 5000);
  assert.equal(ledgerBalance(h.localLedger!, monday).available, 4000);
  assert.equal(ledgerBalance(h.localLedger!, tuesday).available, 5000);
  assert.equal(ledgerBalance(h.localLedger!, tuesday).boughtToday, 0);
});

it("rejects invalid balances, empty numeric input and overselling; frozen shares stay frozen", () => {
  for (const fields of [
    { available: 5001 },
    { available: 4900, frozen: 200 },
    { available: -1 },
    { quantity: 1.5 },
    { costPrice: NaN },
    { tLimit: Infinity }
  ]) {
    assert.throws(() =>
      applyLedgerOperation(holding(), { ...calibration, ...fields } as LedgerOperation, monday)
    );
  }
  const h = applyLedgerOperation(
    holding(),
    { ...calibration, available: 4000, frozen: 1000 },
    monday
  );
  assert.equal(ledgerBalance(h.localLedger!, tuesday).available, 4000);
  assert.throws(
    () =>
      applyLedgerOperation(
        h,
        { type: "trade", side: "sell", quantity: 4001, price: 20, fee: 0 },
        monday
      ),
    /超过/
  );
  const d = createLedgerDraft(h, "trade");
  d.values.quantity = " ";
  assert.throws(() => applyLedgerOperation(h, ledgerDraftOperation(d), monday));
});

it("calibration creates a checkpoint without replaying prior trades or manufacturing gains", () => {
  const first = applyLedgerOperation(
    holding(),
    { type: "trade", side: "buy", quantity: 100, price: 10, fee: 0 },
    monday
  );
  const next = applyLedgerOperation(
    first,
    { ...calibration, quantity: 7000, available: 6000, boughtToday: 1000, costPrice: 18 },
    tuesday
  );
  assert.equal(next.quantity, 7000);
  assert.equal(next.costPrice, 18);
  assert.equal(next.localLedger?.events.length, 3);
  assert.equal(ledgerBalance(next.localLedger!, tuesday).available, 6000);
  const tradeId = first.localLedger!.events.at(-1)!.id;
  assert.throws(
    () => applyLedgerOperation(next, { type: "void", id: tradeId }, tuesday),
    /纳入后续校准/
  );
});

it("corrects and voids trades by replay, preserving audit and rejecting dependent oversells", () => {
  let h = applyLedgerOperation(
    holding(),
    { type: "trade", side: "buy", quantity: 100, price: 10, fee: 0 },
    monday
  );
  const id = h.localLedger!.events.at(-1)!.id;
  h = applyLedgerOperation(h, { type: "correct", id, quantity: 200, price: 12, fee: 5 }, monday);
  assert.equal(h.quantity, 5200);
  assert.equal(h.localLedger?.amendments?.[0]?.previous.quantity, 100);
  h = applyLedgerOperation(h, { type: "void", id }, monday);
  assert.equal(h.quantity, 5000);
  assert.equal(h.costPrice, 20);
  const sold = applyLedgerOperation(
    holding(),
    { type: "trade", side: "sell", quantity: 4000, price: 20, fee: 0 },
    monday
  );
  const twice = applyLedgerOperation(
    sold,
    { type: "trade", side: "sell", quantity: 1000, price: 20, fee: 0 },
    monday
  );
  assert.throws(
    () =>
      applyLedgerOperation(
        twice,
        {
          type: "correct",
          id: sold.localLedger!.events.at(-1)!.id,
          quantity: 4500,
          price: 20,
          fee: 0
        },
        monday
      ),
    /超过/
  );
});

it("persists zero positions and complete ledger history through settings round trips", () => {
  const s = settings();
  s.holdings[0] = applyLedgerOperation(
    holding(),
    { type: "trade", side: "sell", quantity: 5000, price: 21, fee: 10 },
    monday
  );
  assertSavableSettings(s);
  const preview = previewProfileImport(s, exportProfile(s), "replace");
  assert.equal(preview.valid, true, JSON.stringify(preview.issues));
  assert.deepEqual(preview.nextSettings!.holdings[0]?.localLedger, s.holdings[0]?.localLedger);
  const restored = toUserSettings(loadAppConfigFromObject(JSON.parse(JSON.stringify(s)), {}));
  assert.equal(restored.holdings[0]?.quantity, 0);
  assert.deepEqual(restored.holdings[0]?.localLedger, s.holdings[0]?.localLedger);
  restored.holdings[0]!.localLedger!.events[0]!.id = "changed";
  assert.notEqual(
    restored.holdings[0]!.localLedger!.events[0]!.id,
    s.holdings[0]!.localLedger!.events[0]!.id
  );
  assert.throws(() => normalizeLocalLedger({ version: 1, revision: 1, events: [{}] }));
});

it("does not unlock on weekends, holidays or an unverified calendar year", () => {
  const h = applyLedgerOperation(
    settings().holdings[0]!,
    { ...calibration, available: 4000, boughtToday: 1000 },
    new Date("2026-09-30T10:00:00+08:00")
  );
  assert.equal(
    ledgerBalance(h.localLedger!, new Date("2026-10-01T10:00:00+08:00")).available,
    4000
  );
  assert.equal(
    ledgerBalance(h.localLedger!, new Date("2026-10-08T10:00:00+08:00")).available,
    5000
  );
  assert.equal(
    ledgerBalance(h.localLedger!, new Date("2027-01-04T10:00:00+08:00")).available,
    4000
  );
  assert.throws(
    () =>
      applyLedgerOperation(
        holding(),
        { type: "trade", side: "buy", quantity: 100, price: 20, fee: 0 },
        new Date("2026-11-28T10:00:00+08:00")
      ),
    /交易日/
  );
});

it("renders a direct save action and escapes calibration input", () => {
  const h = holding();
  const d = createLedgerDraft(h, "calibrate");
  d.values.reason = '<script>alert("x")</script>';
  const html = renderLedgerPanel(h, d, false, "<失败>");
  assert.match(html, /保存校准/);
  assert.doesNotMatch(html, /预览校准|确认校准/);
  assert.match(html, /本地估算/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;失败&gt;/);
});

it("counts same-day cashflows and realized gains in both daily and total PnL", () => {
  let h = holding();
  h = applyLedgerOperation(
    h,
    { type: "trade", side: "buy", quantity: 1000, price: 18, fee: 5 },
    tuesday
  );
  h = applyLedgerOperation(
    h,
    { type: "trade", side: "sell", quantity: 1000, price: 21, fee: 10 },
    tuesday
  );
  const p = ledgerPerformance(h, 20, 20, tuesday)!;
  assert.equal(p.dailyPnl, 2985);
  assert.equal(p.totalPnl, 2985);
  assert.equal(p.dailyStatus, "complete");
  assert.equal(p.netInvestment, 97015);
  assert.equal(p.breakEven, 97015 / 5000);
  assert.ok(p.realized > 0);
  assert.ok(Math.abs(100000 - p.costValue + p.realized - 2985) < 1);
  const s = settings();
  s.holdings[0] = h;
  const quote = {
    code: "002407",
    price: 20,
    previousClose: 20,
    quality: { state: "fresh", reasons: [] },
    updatedAt: tuesday.toISOString()
  } as unknown as Quote;
  const risk = calculateRiskSnapshot({
    settings: s,
    quotes: [quote],
    feedHealthy: true,
    now: tuesday
  });
  assert.equal(risk.holdings[0]?.dailyPnl, 2985);
  assert.equal(risk.portfolio.dailyPnl, 2985);
  assert.equal(risk.portfolio.totalPnl, 2985);
});

it("retains realized PnL after liquidation even without a current price", () => {
  const h = applyLedgerOperation(
    holding(),
    { type: "trade", side: "sell", quantity: 5000, price: 21, fee: 10 },
    tuesday
  );
  const p = ledgerPerformance(h, null, 20, tuesday)!;
  assert.equal(h.quantity, 0);
  assert.equal(p.dailyPnl, 4990);
  assert.equal(p.totalPnl, 4990);
  assert.equal(p.realized, 4990);
  assert.equal(p.costValue, 0);
  assert.equal(p.breakEven, null);
});

it("shows calibration estimates and requires opening market data", () => {
  const h = holding();
  assert.equal(ledgerPerformance(h, 20, 20, monday)?.dailyStatus, "calibrated");
  assert.equal(ledgerPerformance(h, 20, 20, monday)?.dailyPnl, 0);
  assert.equal(ledgerPerformance(h, 20, null, tuesday)?.dailyStatus, "missing");
  assert.equal(ledgerPerformance(h, 20, 20, tuesday)?.dailyPnl, 0);
  const calibrated = applyLedgerOperation(
    h,
    { ...calibration, quantity: 6000, available: 6000 },
    tuesday
  );
  assert.equal(ledgerPerformance(calibrated, 20, 20, tuesday)?.dailyPnl, 0);
  assert.equal(ledgerPerformance(calibrated, 20, 20, tuesday)?.realized, 0);
  assert.equal(ledgerPerformance(calibrated, 20, 20, tuesday)?.totalPnl, 0);
  assert.equal(
    ledgerPerformance(calibrated, 20, 20, new Date("2026-11-25T10:00:00+08:00"))?.dailyPnl,
    0
  );
});

it("updates PnL after correcting fees or undoing a trade, marking estimated fees", () => {
  let h = applyLedgerOperation(
    holding(),
    { type: "trade", side: "sell", quantity: 100, price: 21, fee: 5, feeEstimated: true },
    tuesday
  );
  const id = h.localLedger!.events.at(-1)!.id;
  assert.equal(ledgerPerformance(h, 20, 20, tuesday)?.dailyPnl, 95);
  assert.equal(ledgerPerformance(h, 20, 20, tuesday)?.feeEstimated, true);
  h = applyLedgerOperation(
    h,
    { type: "correct", id, quantity: 100, price: 21, fee: 10, feeEstimated: false },
    tuesday
  );
  assert.equal(ledgerPerformance(h, 20, 20, tuesday)?.dailyPnl, 90);
  assert.equal(ledgerPerformance(h, 20, 20, tuesday)?.feeEstimated, false);
  h = applyLedgerOperation(h, { type: "void", id }, tuesday);
  assert.equal(ledgerPerformance(h, 20, 20, tuesday)?.dailyPnl, 0);
  assert.equal(ledgerPerformance(h, 20, 20, tuesday)?.totalPnl, 0);
});

it("orders backfilled same-day trades and rejects future, prior-day and pre-checkpoint times", () => {
  let h = applyLedgerOperation(
    holding(),
    { type: "trade", side: "sell", quantity: 100, price: 21, fee: 0 },
    tuesday
  );
  h = applyLedgerOperation(
    h,
    {
      type: "trade",
      side: "buy",
      quantity: 100,
      price: 19,
      fee: 0,
      at: "2026-11-24T09:40:00+08:00"
    },
    tuesday
  );
  assert.equal(h.localLedger!.events[1]!.kind, "trade");
  assert.equal(h.localLedger!.events[1]!.at, "2026-11-24T01:40:00.000Z");
  assert.equal(ledgerPerformance(h, 20, 20, tuesday)?.dailyPnl, 200);
  for (const at of ["invalid", "2026-11-24T11:00:00+08:00", "2026-11-23T10:00:00+08:00"])
    assert.throws(
      () =>
        applyLedgerOperation(
          h,
          { type: "trade", side: "buy", quantity: 100, price: 20, fee: 0, at },
          tuesday
        ),
      /成交时间/
    );
});

it("supports direct fixed-side tickets, actual fee entry and collapses exceptional calibration into details", () => {
  const h = holding();
  const draft = createLedgerDraft(h, "trade");
  draft.values.side = "sell";
  draft.values.quantity = "100";
  draft.values.price = "21";
  const html = renderLedgerPanel(h, draft, false, "");
  assert.match(html, /卖出登记/);
  assert.doesNotMatch(html, /data-ledger-field="side"/);
  assert.match(html, /data-action="ledger-quantity"/);
  assert.equal(ledgerDraftOperation(draft).type, "trade");
  draft.values.feeMode = "actual";
  draft.values.fee = "7";
  const operation = ledgerDraftOperation(draft);
  assert.equal(operation.type === "trade" && operation.fee, 7);
  assert.equal(operation.type === "trade" && operation.feeEstimated, false);
  const details = renderLedgerPanel(h, createLedgerDraft(h, "history"), false, "错误");
  assert.match(details, /校准持仓/);
  assert.match(details, /已实现盈亏/);
  assert.match(details, /错误/);
  assert.equal(estimateTradeFee("sell", 1000, 20, 0.0003, 5, 0.0005, 0.00001), 16.2);
});

it("estimates today's initial purchase from cost without requiring previous close", () => {
  let h = applyLedgerOperation(
    settings().holdings[0]!,
    {
      ...calibration,
      quantity: 300,
      costPrice: 13.324,
      available: 0,
      boughtToday: 300,
      frozen: 0
    },
    monday
  );
  const p = ledgerPerformance(h, 14.07, null, monday)!;
  assert.equal(p.dailyStatus, "complete");
  assert.ok(Math.abs(p.dailyPnl! - 223.8) < 0.000001);
  assert.equal(p.feeEstimated, true);
  assert.equal(ledgerPerformance(h, null, null, monday)?.dailyStatus, "missing");
  h = applyLedgerOperation(
    h,
    {
      type: "trade",
      side: "buy",
      quantity: 100,
      price: 14,
      fee: 5
    },
    monday
  );
  assert.ok(Math.abs(ledgerPerformance(h, 14.07, null, monday)!.dailyPnl! - 225.8) < 0.000001);
  assert.equal(ledgerPerformance(h, 14.07, 14, tuesday)?.dailyPnl, 28);
  const recalibrated = applyLedgerOperation(
    h,
    {
      ...calibration,
      quantity: 400,
      costPrice: 13.5,
      available: 0,
      boughtToday: 400
    },
    monday
  );
  assert.equal(ledgerPerformance(recalibrated, 14.07, 14, monday)?.dailyStatus, "calibrated");
});

it("calculates purchases after initializing an empty position today", () => {
  let h = applyLedgerOperation(
    settings().holdings[0]!,
    {
      ...calibration,
      quantity: 0,
      available: 0,
      boughtToday: 0
    },
    monday
  );
  h = applyLedgerOperation(
    h,
    {
      type: "trade",
      side: "buy",
      quantity: 100,
      price: 10,
      fee: 5
    },
    monday
  );
  assert.equal(ledgerPerformance(h, 11, null, monday)?.dailyPnl, 95);
});

it("keeps mixed initial holdings, sales, calibration and portfolio daily totals numeric", () => {
  let h = applyLedgerOperation(
    settings().holdings[0]!,
    {
      ...calibration,
      quantity: 300,
      costPrice: 10,
      available: 200,
      boughtToday: 100
    },
    monday
  );
  assert.equal(ledgerPerformance(h, 12, 11, monday)?.dailyPnl, 400);
  h = applyLedgerOperation(
    h,
    {
      type: "trade",
      side: "sell",
      quantity: 100,
      price: 12.5,
      fee: 5
    },
    monday
  );
  assert.equal(ledgerPerformance(h, 12, 11, monday)?.dailyPnl, 445);
  h = applyLedgerOperation(
    h,
    {
      ...calibration,
      quantity: 250,
      costPrice: 8,
      available: 150,
      boughtToday: 100
    },
    monday
  );
  const p = ledgerPerformance(h, 12, 11, monday)!;
  assert.equal(p.dailyPnl, 495);
  assert.equal(p.dailyStatus, "calibrated");
  const s = settings();
  s.holdings[0] = h;
  const snapshot = calculateRiskSnapshot({
    settings: s,
    quotes: [
      {
        code: "002407",
        price: 12,
        previousClose: 11,
        quality: { state: "fresh", reasons: [] },
        updatedAt: monday.toISOString()
      } as unknown as Quote
    ],
    feedHealthy: true,
    now: monday
  });
  assert.equal(snapshot.holdings[0]?.dailyPnl, 495);
  assert.equal(snapshot.portfolio.dailyPnl, 495);
  assert.equal(ledgerPerformance(h, 12, null, monday)?.dailyPnl, null);
});

it("requires yesterday's close for inventory adjustments even with zero opening inventory", () => {
  let h = applyLedgerOperation(
    settings().holdings[0]!,
    {
      ...calibration,
      quantity: 100,
      costPrice: 10,
      available: 0,
      boughtToday: 100
    },
    monday
  );
  h = applyLedgerOperation(
    h,
    {
      ...calibration,
      quantity: 200,
      costPrice: 10,
      available: 0,
      boughtToday: 200
    },
    monday
  );
  assert.equal(ledgerPerformance(h, 12, null, monday)?.dailyStatus, "missing");
  assert.equal(ledgerPerformance(h, 12, 11, monday)?.dailyPnl, 300);
});
