import type { MarketDetail, Quote } from "./types.js";
import type { Holding } from "../config.js";
import { shanghaiDateKey } from "./marketClock.js";

export interface IntradayReference {
  kind: "previous" | "open" | "cost";
  label: string;
  value: number;
}

export function intradayReferences(
  detail: MarketDetail,
  holding?: Holding,
  quote?: Quote
): IntradayReference[] {
  const time = detail.intraday.items.at(-1)?.time;
  if (!time || !Number.isFinite(Date.parse(time))) return [];
  const day = shanghaiDateKey(new Date(time));
  const candle = detail.daily.items.find((item) => item.date === day);
  const matchingQuote =
    quote?.updatedAt &&
    Number.isFinite(Date.parse(quote.updatedAt)) &&
    shanghaiDateKey(new Date(quote.updatedAt)) === day
      ? quote
      : undefined;
  const references: IntradayReference[] = [
    { kind: "previous", label: "昨收", value: detail.previousClose ?? NaN },
    { kind: "open", label: "今开", value: candle?.open ?? matchingQuote?.open ?? NaN }
  ];
  if (detail.instrument.kind === "stock" && holding && holding.quantity > 0)
    references.push({ kind: "cost", label: "持仓成本", value: holding.costPrice });
  return references.filter((item) => Number.isFinite(item.value) && item.value > 0);
}

export function intradayReferenceRange(low: number, high: number, references: IntradayReference[]) {
  const market = references.filter((item) => item.kind !== "cost").map((item) => item.value);
  const baseLow = Math.min(low, ...market);
  const baseHigh = Math.max(high, ...market);
  // Nearby costs may expand the range by one daily span; distant costs stay in the legend.
  const margin = Math.max(baseHigh - baseLow, baseHigh * 0.01);
  const visible = references.filter(
    (item) =>
      item.kind !== "cost" || (item.value >= baseLow - margin && item.value <= baseHigh + margin)
  );
  const minValue = Math.min(baseLow, ...visible.map((item) => item.value));
  const maxValue = Math.max(baseHigh, ...visible.map((item) => item.value));
  const padding = Math.max((maxValue - minValue) * 0.08, Math.abs(maxValue) * 0.001, 0.01);
  return { min: minValue - padding, max: maxValue + padding, visible };
}
