import type { IntradayPoint, MarketSeries } from "./types.js";
import { shanghaiDateKey } from "./marketClock.js";
export interface TContext {
  fetchedAt: string;
  stock: MarketSeries<IntradayPoint> | null;
  benchmark: MarketSeries<IntradayPoint> | null;
  benchmarkName: string;
  industry: MarketSeries<IntradayPoint> | null;
  industryName: string;
  upRatio: number | null;
  errors: string[];
}
export interface DayStats {
  mean: number;
  meanType: "VWAP" | "分时均价";
  move: number;
  trend: number;
  points: number;
  range: number;
}
const minuteClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23"
});
const statsCache = new WeakMap<
  MarketSeries<IntradayPoint>,
  { minute: number; stats: DayStats | null }
>();
export function dayStats(series: MarketSeries<IntradayPoint> | null, now: Date): DayStats | null {
  if (
    !series ||
    !series.updatedAt ||
    !Number.isFinite(Date.parse(series.updatedAt)) ||
    Math.abs(+now - Date.parse(series.updatedAt)) > 180000 ||
    series.stale ||
    series.error
  )
    return null;
  const minute = Math.floor(+now / 60000),
    cached = statsCache.get(series);
  if (cached?.minute === minute) return cached.stats;
  const stats = calculateDayStats(series, now);
  statsCache.set(series, { minute, stats });
  return stats;
}
function calculateDayStats(series: MarketSeries<IntradayPoint> | null, now: Date): DayStats | null {
  if (
    !series ||
    series.stale ||
    series.error ||
    !series.updatedAt ||
    !Number.isFinite(Date.parse(series.updatedAt)) ||
    Math.abs(+now - Date.parse(series.updatedAt)) > 180000
  )
    return null;
  const day = shanghaiDateKey(now);
  const points = series.items
    .filter(
      (p) =>
        Number.isFinite(Date.parse(p.time)) &&
        shanghaiDateKey(new Date(p.time)) === day &&
        Number.isFinite(p.price) &&
        p.price > 0 &&
        Number.isFinite(Date.parse(p.time)) &&
        Date.parse(p.time) <= +now &&
        tradingBar(p.time)
    )
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  const unique = [...new Map(points.map((p) => [p.time, p])).values()];
  if (unique.length < 10) return null;
  const first = unique[0]!,
    last = unique[unique.length - 1]!;
  if (
    sessionMinute(first.time) > 5 ||
    sessionMinute(first.time) < 0 ||
    +now - Date.parse(last.time) > 180000
  )
    return null;
  if (
    unique.some((p, i) => i > 0 && sessionMinute(p.time) - sessionMinute(unique[i - 1]!.time) > 5)
  )
    return null;
  const recent = unique.filter((p) => Date.parse(p.time) >= Date.parse(last.time) - 15 * 60000);
  if (recent.length < 5 || Date.parse(last.time) - Date.parse(recent[0]!.time) < 5 * 60000)
    return null;
  // Providers normalize cumulative volumes to lots and cumulative amounts to yuan.
  const cumulative = unique.every(
    (p, i) =>
      i === 0 ||
      ((p.volume ?? 0) >= (unique[i - 1]!.volume ?? 0) &&
        (p.amount ?? 0) >= (unique[i - 1]!.amount ?? 0))
  );
  const vwap =
    cumulative && last.volume && last.volume > 0 && last.amount && last.amount > 0
      ? last.amount / (last.volume * 100)
      : null;
  const mean =
    vwap &&
    vwap >= Math.min(...unique.map((p) => p.price)) * 0.99 &&
    vwap <= Math.max(...unique.map((p) => p.price)) * 1.01
      ? vwap
      : unique.reduce((a, p) => a + p.price, 0) / unique.length;
  return {
    mean,
    meanType: mean === vwap ? "VWAP" : "分时均价",
    move: (last.price / first.price - 1) * 100,
    trend: (last.price / recent[0]!.price - 1) * 100,
    points: unique.length,
    range:
      (Math.max(...unique.map((p) => p.price)) / Math.min(...unique.map((p) => p.price)) - 1) * 100
  };
}
export function assessTContext(context: TContext | undefined, now: Date, price: number) {
  const stock = dayStats(context?.stock ?? null, now),
    market = dayStats(context?.benchmark ?? null, now),
    industry = dayStats(context?.industry ?? null, now);
  const ready =
    !!context &&
    Math.abs(+now - Date.parse(context.fetchedAt)) <= 180000 &&
    !!stock &&
    !!market &&
    !!industry;
  const missing = [
    !stock ? "全天个股走势" : "",
    !market ? "大盘走势" : "",
    !industry ? "所属行业走势" : ""
  ].filter(Boolean);
  const summary = ready
    ? `全天${stock!.meanType} ${stock!.mean.toFixed(3)}（${stock!.points}点）；近15分钟：个股 ${stock!.trend.toFixed(2)}%，${context!.benchmarkName} ${market!.trend.toFixed(2)}%，${context!.industryName} ${industry!.trend.toFixed(2)}%；个股相对行业全天 ${(stock!.move - industry!.move).toFixed(2)} 个百分点${context!.upRatio === null ? "；涨跌家数缺失" : `；上涨占比 ${(context!.upRatio * 100).toFixed(0)}%`}`
    : `背景数据不完整：${missing.join("、") || "数据已过期"}${context?.errors.length ? "；" + context.errors.join("；") : ""}，暂停新开一轮，保留已有轮次处理`;
  const buyBlocked =
    ready &&
    ((stock!.trend <= -0.7 && price < stock!.mean * 0.996) ||
      (market!.trend <= -0.35 && industry!.trend <= -0.35) ||
      (context!.upRatio !== null && context!.upRatio < 0.25 && market!.trend < -0.2));
  const sellBlocked =
    ready &&
    ((stock!.trend >= 0.7 && price > stock!.mean * 1.004) ||
      (market!.trend >= 0.35 && industry!.trend >= 0.35) ||
      (context!.upRatio !== null && context!.upRatio > 0.75 && market!.trend > 0.2));
  return { ready, stock, market, industry, buyBlocked, sellBlocked, summary };
}

function sessionMinute(time: string): number {
  const text = minuteClock.format(new Date(time));
  const [h, m] = text.split(":").map(Number);
  const minutes = h! * 60 + m!;
  return minutes <= 690 ? minutes - 570 : minutes - 660;
}

function tradingBar(time: string): boolean {
  const [h, m] = minuteClock.format(new Date(time)).split(":").map(Number);
  const minute = h! * 60 + m!;
  return (minute >= 570 && minute <= 690) || (minute >= 780 && minute <= 900);
}
