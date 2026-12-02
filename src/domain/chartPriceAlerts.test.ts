import assert from "node:assert/strict";
import { it } from "node:test";
import {
  updateChartAlerts,
  triggeredChartAlerts,
  type ChartPriceAlert
} from "./chartPriceAlerts.js";
import type { Quote } from "./types.js";
const now = new Date("2026-12-02T10:00:00+08:00");
const save = {
  action: "chart-alert",
  command: "save",
  code: "000001",
  direction: "above",
  price: 10
};
it("edits, pauses, rearms and removes price alerts without changing unrelated rules", () => {
  const first = updateChartAlerts([], save);
  const both = updateChartAlerts(first, { ...save, direction: "below", price: 8 });
  assert.equal(first.length, 1);
  assert.equal(both.length, 2);
  const paused = updateChartAlerts(both, { ...save, command: "toggle", enabled: false });
  assert.equal(paused.find((r) => r.direction === "above")?.enabled, false);
  const edited = updateChartAlerts(paused, { ...save, price: 11 });
  assert.equal(edited.find((r) => r.direction === "above")?.enabled, true);
  assert.equal(edited.find((r) => r.direction === "below")?.price, 8);
  const moved = updateChartAlerts(first, {
    ...save,
    direction: "below",
    previousDirection: "above"
  });
  assert.equal(moved.length, 1);
  assert.equal(moved[0]?.direction, "below");
  assert.equal(updateChartAlerts(edited, { ...save, command: "delete" }).length, 1);
  for (const price of [0, -1, NaN, Infinity, "10"])
    assert.throws(() => updateChartAlerts([], { ...save, price }));
});
it("triggers only reached thresholds on fresh quotes, including fallback, and stays off after persistence", () => {
  const rules = updateChartAlerts([], save);
  const quote = {
    code: "000001",
    price: 10,
    updatedAt: now.toISOString(),
    quality: { state: "fallback" }
  } as Quote;
  assert.equal(triggeredChartAlerts(rules, [quote], now).length, 1);
  assert.equal(triggeredChartAlerts(rules, [{ ...quote, price: 9 }], now).length, 0);
  assert.equal(
    triggeredChartAlerts(
      rules,
      [{ ...quote, updatedAt: new Date(+now - 31000).toISOString() }],
      now
    ).length,
    0
  );
  assert.equal(triggeredChartAlerts(rules, [{ ...quote, updatedAt: "invalid" }], now).length, 0);
  const persisted = JSON.parse(
    JSON.stringify(rules.map((r) => ({ ...r, enabled: false, triggeredAt: now.toISOString() })))
  ) as ChartPriceAlert[];
  assert.equal(triggeredChartAlerts(persisted, [quote], now).length, 0);
  const below = updateChartAlerts([], { ...save, direction: "below" });
  assert.equal(triggeredChartAlerts(below, [{ ...quote, price: 9 }], now).length, 1);
});
