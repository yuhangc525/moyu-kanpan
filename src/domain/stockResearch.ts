import type { Security } from "../config.js";
import type { DailyCandle } from "./types.js";

export interface ResearchOptions {
  horizon: "short" | "swing" | "long";
  includeHolding: boolean;
  reason: string;
  lossBudget: number | null;
}
export interface ResearchSource {
  id: string;
  title: string;
  url: string;
  publishedAt: string;
  fetchedAt: string;
  material: string;
}
export interface ResearchHolding {
  quantity: number;
  costPrice: number;
}
export interface ResearchPacket {
  security: Security;
  asOf: string;
  options: ResearchOptions;
  price: number | null;
  priceAt: string | null;
  holding?: ResearchHolding;
  holdingMetrics?: {
    marketValue: number;
    floatingPnl: number;
    floatingPnlPercent: number;
    breakEvenRisePercent: number;
    riskBudgetPrice: number | null;
  };
  metrics: ReturnType<typeof trendMetrics>;
  sources: ResearchSource[];
  warnings: string[];
}
export interface ResearchSection {
  title: string;
  conclusion: string;
  evidenceIds: string[];
  counterEvidence: string;
  invalidation: string;
}
export interface ResearchAnalysis {
  summary: string;
  sections: ResearchSection[];
  scenarios: Array<{
    name: string;
    condition: string;
    action: string;
    risk: string;
    evidenceIds: string[];
  }>;
  missing: string[];
}
export interface ResearchReport {
  id: string;
  createdAt: string;
  model: string;
  packet: ResearchPacket;
  analysis: ResearchAnalysis;
  questions: Array<{ question: string; answer: string; evidenceIds: string[] }>;
}
export type ResearchRequest =
  | { action: "history"; code: string }
  | { action: "analyze"; code: string; options: ResearchOptions }
  | { action: "question"; id: string; question: string; allowHolding: boolean }
  | { action: "delete"; id: string }
  | {
      action: "reminder";
      id: string;
      price: number;
      direction: "above" | "below";
      expected: number | null;
    };

export function researchOptions(value: unknown): ResearchOptions {
  if (!value || typeof value !== "object") throw new Error("分析参数无效");
  const v = value as Record<string, unknown>;
  if (
    !["short", "swing", "long"].includes(String(v.horizon)) ||
    typeof v.includeHolding !== "boolean" ||
    typeof v.reason !== "string" ||
    v.reason.length > 300 ||
    (v.lossBudget !== null &&
      (typeof v.lossBudget !== "number" ||
        !Number.isFinite(v.lossBudget) ||
        v.lossBudget <= 0 ||
        v.lossBudget > 1e9))
  )
    throw new Error("请检查分析周期、买入理由和风险预算");
  if (!v.includeHolding && (v.reason || v.lossBudget !== null))
    throw new Error("未授权使用持仓时，不发送个人理由或风险预算");
  return {
    horizon: v.horizon as ResearchOptions["horizon"],
    includeHolding: v.includeHolding,
    reason: v.reason,
    lossBudget: v.lossBudget as number | null
  };
}

export function trendMetrics(candles: DailyCandle[]) {
  const rows = candles.filter(
    (r) => Number.isFinite(r.close) && r.close > 0 && Number.isFinite(r.volume) && r.volume >= 0
  );
  const last = rows.at(-1);
  const mean = (n: number) =>
    rows.length < n ? null : rows.slice(-n).reduce((sum, r) => sum + r.close, 0) / n;
  const change = (n: number) =>
    rows.length <= n ? null : (last!.close / rows[rows.length - n - 1]!.close - 1) * 100;
  let peak = 0,
    drawdown = 0;
  for (const r of rows) {
    peak = Math.max(peak, r.close);
    drawdown = Math.min(drawdown, (r.close / peak - 1) * 100);
  }
  const recent = rows.slice(-20);
  const baselineVolume = rows.slice(-25, -5).reduce((sum, r) => sum + r.volume, 0) / 20;
  return {
    count: rows.length,
    start: rows[0]?.date ?? null,
    end: last?.date ?? null,
    adjustment: "前复权，仅用于走势比较，不直接当作实时交易价",
    ma20: mean(20),
    ma60: mean(60),
    change20Percent: change(20),
    change60Percent: change(60),
    maxDrawdownPercent: rows.length ? drawdown : null,
    recent20High: recent.length ? Math.max(...recent.map((r) => r.high)) : null,
    recent20Low: recent.length ? Math.min(...recent.map((r) => r.low)) : null,
    volumeRatio:
      rows.length >= 25 && baselineVolume > 0
        ? rows.slice(-5).reduce((sum, r) => sum + r.volume, 0) / 5 / baselineVolume
        : null
  };
}

/** Hypothetical liquidation at the current price, then repricing the remainder; fees excluded. */
export function holdingScenario(
  holding: ResearchHolding,
  currentPrice: number,
  futurePrice: number,
  sellQuantity: number
) {
  if (
    ![holding.quantity, holding.costPrice, currentPrice, futurePrice, sellQuantity].every(
      Number.isFinite
    ) ||
    holding.quantity <= 0 ||
    holding.costPrice <= 0 ||
    currentPrice <= 0 ||
    futurePrice < 0 ||
    !Number.isInteger(sellQuantity) ||
    sellQuantity < 0 ||
    sellQuantity > holding.quantity
  )
    throw new Error("情景参数无效");
  const remaining = holding.quantity - sellQuantity;
  const realized = (currentPrice - holding.costPrice) * sellQuantity;
  return {
    remaining,
    realized,
    unrealized: (futurePrice - holding.costPrice) * remaining,
    total: realized + (futurePrice - holding.costPrice) * remaining,
    breakEvenRisePercent: Math.max(0, (holding.costPrice / currentPrice - 1) * 100),
    remainingBreakEvenPrice:
      remaining > 0 ? (holding.costPrice * remaining - realized) / remaining : null
  };
}

export function reportNeedsReview(
  report: ResearchReport,
  price: number | null,
  quantity?: number,
  costPrice?: number
): string[] {
  const reasons: string[] = [];
  if (Date.now() - Date.parse(report.createdAt) > 24 * 60 * 60_000)
    reasons.push("报告已超过24小时");
  if (price && report.packet.price && Math.abs(price / report.packet.price - 1) >= 0.05)
    reasons.push("价格较分析时变化超过5%");
  if (
    report.packet.holding &&
    (quantity !== report.packet.holding.quantity || costPrice !== report.packet.holding.costPrice)
  )
    reasons.push("持仓数量或成本已变化");
  return reasons;
}
