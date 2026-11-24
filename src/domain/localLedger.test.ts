import { exportProfile, previewProfileImport } from "../settings/profile.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { loadAppConfigFromObject, toUserSettings, assertSavableSettings } from "../config.js";
import {
  applyLedgerOperation,
  ledgerBalance,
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

it("renders explicit local estimates and escapes reasons in calibration preview", () => {
  const h = holding();
  const d = createLedgerDraft(h, "calibrate");
  d.values.reason = '<script>alert("x")</script>';
  d.preview = true;
  const html = renderLedgerPanel(h, d, false, "<失败>");
  assert.match(html, /确认校准/);
  assert.match(html, /本地估算/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;失败&gt;/);
});
