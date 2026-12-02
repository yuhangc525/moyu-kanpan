import type { Quote } from "./types.js";
export interface ChartPriceAlert {
  code: string;
  direction: "above" | "below";
  price: number;
  enabled: boolean;
  triggeredAt?: string;
}
export interface ChartAlertAction {
  action: "chart-alert";
  command: "save" | "toggle" | "delete";
  code: string;
  direction: "above" | "below";
  price?: number;
  enabled?: boolean;
  previousDirection?: "above" | "below";
}
export function updateChartAlerts(rules: ChartPriceAlert[], value: unknown): ChartPriceAlert[] {
  const r = value as ChartAlertAction | null;
  if (
    !r ||
    !/^\d{6}$/.test(r.code) ||
    !["above", "below"].includes(r.direction) ||
    !["save", "toggle", "delete"].includes(r.command)
  )
    throw new Error("价格提醒操作无效");
  const existing = rules.find((a) => a.code === r.code && a.direction === r.direction);
  if (r.command === "toggle" && (!existing || typeof r.enabled !== "boolean"))
    throw new Error("提醒已变化，请重试");
  if (
    r.command === "save" &&
    (typeof r.price !== "number" || !Number.isFinite(r.price) || r.price <= 0 || r.price > 10000000)
  )
    throw new Error("请输入有效的提醒价格");
  if (r.previousDirection !== undefined && !["above", "below"].includes(r.previousDirection))
    throw new Error("原提醒方向无效");
  const next = rules.filter(
    (a) =>
      a !== existing &&
      !(
        r.command === "save" &&
        r.previousDirection &&
        a.code === r.code &&
        a.direction === r.previousDirection
      )
  );
  if (r.command === "save")
    next.push({ code: r.code, direction: r.direction, price: r.price!, enabled: true });
  if (r.command === "toggle")
    next.push({ ...existing!, enabled: r.enabled!, triggeredAt: undefined });
  if (next.length > 100) throw new Error("价格提醒最多100条");
  return next;
}
export function triggeredChartAlerts(
  rules: ChartPriceAlert[],
  quotes: Quote[],
  now: Date
): ChartPriceAlert[] {
  return rules.filter((rule) => {
    const q = quotes.find((q) => q.code === rule.code);
    const age = q?.updatedAt ? +now - Date.parse(q.updatedAt) : Infinity;
    return (
      rule.enabled &&
      q?.price != null &&
      Number.isFinite(q.price) &&
      q.price > 0 &&
      ["fresh", "fallback"].includes(q.quality?.state ?? "") &&
      age >= -5000 &&
      age <= 30000 &&
      (rule.direction === "above" ? q.price >= rule.price : q.price <= rule.price)
    );
  });
}
