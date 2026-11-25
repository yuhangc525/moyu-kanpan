import type { TContext } from "./tContext.js";
import type { MarketSeries, IntradayPoint } from "./types.js";
export function daySeries(now: Date, trend = 0): MarketSeries<IntradayPoint> {
  const start = new Date(now.toISOString().slice(0, 10) + "T09:30:00+08:00");
  const count = Math.max(1, Math.floor((+now - +start) / 60000));
  const items = Array.from({ length: Math.min(count + 1, 121) }, (_, i) => ({
    time: new Date(+start + i * 60000).toISOString(),
    price: 100 + (i > count - 15 ? ((i - (count - 15)) * trend) / 15 : 0),
    average: null,
    volume: (i + 1) * 10,
    amount: (i + 1) * 100000
  }));
  return { items, source: "eastmoney", stale: false, updatedAt: items.at(-1)!.time, error: null };
}
export function neutralContext(now: Date): TContext {
  return {
    fetchedAt: now.toISOString(),
    stock: daySeries(now),
    benchmark: daySeries(now),
    industry: daySeries(now),
    benchmarkName: "基准",
    industryName: "示例行业",
    upRatio: 0.5,
    errors: []
  };
}
