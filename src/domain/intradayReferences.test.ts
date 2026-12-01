import assert from "node:assert/strict";
import { it } from "node:test";
import { intradayReferences, intradayReferenceRange } from "./intradayReferences.js";
import type { MarketDetail } from "./types.js";
import type { Holding } from "../config.js";

it("shows nearby costs without allowing distant costs to flatten the chart", () => {
  const previous = { kind: "previous" as const, label: "昨收", value: 10 };
  const nearby = { kind: "cost" as const, label: "成本", value: 9.8 };
  const far = { ...nearby, value: 20 };
  const range = intradayReferenceRange(10.1, 10.5, [previous, nearby]);
  assert.ok(range.min < 9.8 && range.max > 10.5);
  assert.ok(range.visible.includes(nearby));
  const distant = intradayReferenceRange(10.1, 10.5, [previous, far]);
  assert.deepEqual(distant.visible, [previous]);
  assert.ok(distant.max < 11);
});

it("uses the chart's trading date for opening price and excludes closed positions", () => {
  const detail = {
    instrument: { kind: "stock", code: "000001", market: "SZ", name: "测试" },
    previousClose: 10,
    intraday: { items: [{ time: "2026-12-01T09:31:00+08:00", price: 10.2 }] },
    daily: { items: [{ date: "2026-11-30", open: 9 }] }
  } as MarketDetail;
  const holding = { quantity: 100, costPrice: 10.1 } as Holding;
  assert.deepEqual(
    intradayReferences(detail, holding).map((item) => item.kind),
    ["previous", "cost"]
  );
  detail.daily.items.push({ ...detail.daily.items[0]!, date: "2026-12-01", open: 10.15 });
  assert.equal(
    intradayReferences(detail, holding).find((item) => item.kind === "open")?.value,
    10.15
  );
  assert.equal(
    intradayReferences(detail, { ...holding, quantity: 0 }).some((item) => item.kind === "cost"),
    false
  );
  detail.previousClose = NaN;
  assert.equal(
    intradayReferences(detail).some((item) => item.kind === "previous"),
    false
  );
});
