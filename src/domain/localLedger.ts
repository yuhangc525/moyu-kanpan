import type { Holding } from "../config.js";
import { getAShareMarketState, isTradingCalendarVerified, shanghaiDateKey } from "./marketClock.js";

export interface LedgerBalance {
  quantity: number;
  costPrice: number;
  available: number;
  boughtToday: number;
  frozen: number;
  tLimit: number;
}
export interface LedgerCalibration extends LedgerBalance {
  kind: "calibration";
  id: string;
  at: string;
  reason: string;
}
export interface LedgerTrade {
  kind: "trade";
  id: string;
  at: string;
  side: "buy" | "sell";
  quantity: number;
  price: number;
  fee: number;
  voided: boolean;
}
export interface LocalLedger {
  version: 1;
  revision: number;
  events: (LedgerCalibration | LedgerTrade)[];
  amendments?: { at: string; previous: LedgerTrade; action: "correct" | "void" }[];
}
export type LedgerOperation =
  | ({ type: "calibrate"; reason: string } & LedgerBalance)
  | { type: "trade"; side: "buy" | "sell"; quantity: number; price: number; fee: number }
  | { type: "correct"; id: string; quantity: number; price: number; fee: number }
  | { type: "void"; id: string };

const MAX_QUANTITY = 1_000_000_000;
function integer(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_QUANTITY)
    throw new Error(`${label}须为 0–${MAX_QUANTITY} 的整数`);
  return value;
}
function money(value: unknown, label: string, positive = false): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < (positive ? 0.0001 : 0) ||
    value > 10_000_000
  )
    throw new Error(`${label}无效`);
  return value;
}
function validateBalance(b: LedgerBalance): void {
  for (const key of ["quantity", "available", "boughtToday", "frozen", "tLimit"] as const)
    integer(b[key], key);
  money(b.costPrice, "成本价", true);
  if (b.available + b.frozen + b.boughtToday > b.quantity)
    throw new Error("可卖数量、冻结数量与当日买入数量之和不能超过总持仓");
}
function validateTrade(t: LedgerTrade): void {
  if (t.side !== "buy" && t.side !== "sell") throw new Error("买卖方向无效");
  if (!integer(t.quantity, "成交数量")) throw new Error("成交数量须大于零");
  money(t.price, "成交价格", true);
  money(t.fee, "交易费用");
}

/** Strictly validate persisted/imported data; never silently discard an account ledger. */
export function normalizeLocalLedger(value: unknown): LocalLedger {
  if (!value || typeof value !== "object") throw new Error("本地账本无效");
  const l = value as LocalLedger;
  if (
    l.version !== 1 ||
    !Number.isSafeInteger(l.revision) ||
    l.revision < 1 ||
    !Array.isArray(l.events) ||
    !l.events.length ||
    l.events.length > 5000
  )
    throw new Error("本地账本版本或记录数量无效");
  if (l.amendments !== undefined) {
    if (!Array.isArray(l.amendments) || l.amendments.length > 5000)
      throw new Error("账本修订记录无效");
    for (const a of l.amendments) {
      if (
        !a ||
        !Number.isFinite(Date.parse(a.at)) ||
        !["correct", "void"].includes(a.action) ||
        !a.previous ||
        a.previous.kind !== "trade"
      )
        throw new Error("账本修订记录无效");
      validateTrade(a.previous);
    }
  }
  const ids = new Set<string>();
  let last = -Infinity;
  for (const e of l.events) {
    if (
      !e ||
      typeof e.id !== "string" ||
      e.id.length > 100 ||
      ids.has(e.id) ||
      typeof e.at !== "string" ||
      !Number.isFinite(Date.parse(e.at)) ||
      Date.parse(e.at) < last
    )
      throw new Error("本地账本记录标识或时间无效");
    ids.add(e.id);
    last = Date.parse(e.at);
    if (e.kind === "calibration") {
      validateBalance(e);
      if (typeof e.reason !== "string" || e.reason.length > 120)
        throw new Error("校准原因最多120字");
    } else if (e.kind === "trade") {
      validateTrade(e);
      if (typeof e.voided !== "boolean") throw new Error("成交状态无效");
    } else throw new Error("账本记录类型无效");
  }
  if (l.events[0]?.kind !== "calibration") throw new Error("账本缺少初始校准");
  return structuredClone(l);
}

function advance(b: LedgerBalance, from: string, to: Date): LedgerBalance {
  const state = getAShareMarketState(to);
  if (
    shanghaiDateKey(to) > from &&
    isTradingCalendarVerified(to) &&
    state !== "holiday" &&
    state !== "weekend"
  )
    return { ...b, available: b.quantity - b.frozen, boughtToday: 0 };
  return shanghaiDateKey(to) > from ? { ...b, boughtToday: 0 } : b;
}

export function ledgerBalance(ledger: LocalLedger, now = new Date()): LedgerBalance {
  let balance: LedgerBalance | undefined;
  let day = "";
  for (const event of ledger.events) {
    if (event.kind === "calibration") {
      balance = {
        quantity: event.quantity,
        costPrice: event.costPrice,
        available: event.available,
        boughtToday: event.boughtToday,
        frozen: event.frozen,
        tLimit: event.tLimit
      };
      day = shanghaiDateKey(new Date(event.at));
      continue;
    }
    if (!balance || event.voided) continue;
    const date = new Date(event.at);
    balance = advance(balance, day, date);
    day = shanghaiDateKey(date);
    if (event.side === "buy") {
      const q = balance.quantity + event.quantity;
      // Average acquisition cost; sales and calibrations never manufacture T profits.
      balance.costPrice =
        Math.round(
          ((balance.quantity * balance.costPrice + event.quantity * event.price + event.fee) / q) *
            10000
        ) / 10000;
      balance.quantity = q;
      balance.boughtToday += event.quantity;
    } else {
      if (event.quantity > balance.available)
        throw new Error("成交卖出数量超过本地可卖数量，请先核对并校准（挂单成交前应释放对应冻结）");
      balance.quantity -= event.quantity;
      balance.available -= event.quantity;
    }
    validateBalance(balance);
  }
  if (!balance) throw new Error("请先校准持仓");
  return advance(balance, day, now);
}

export function ledgerFingerprint(holding: Holding): string {
  return JSON.stringify([
    holding.quantity,
    holding.costPrice,
    holding.localLedger?.revision ?? 0,
    holding.localLedger?.events.length ?? 0,
    holding.localLedger?.events.at(-1)?.id ?? ""
  ]);
}

export function applyLedgerOperation(
  holding: Holding,
  operation: LedgerOperation,
  now = new Date()
): Holding {
  if (!operation || typeof operation !== "object") throw new Error("账本操作无效");
  const ledger: LocalLedger = holding.localLedger
    ? normalizeLocalLedger(holding.localLedger)
    : { version: 1, revision: 0, events: [] };
  if (ledger.events.length >= 5000 || (ledger.amendments?.length ?? 0) >= 5000)
    throw new Error("账本已达5000条，请备份后处理，不会自动删除历史");
  const at = now.toISOString();
  const last = ledger.events.at(-1);
  if (last && at < last.at) throw new Error("系统时间早于最近记录，请核对系统时间");
  const id = `${at}:${ledger.revision + 1}`;
  if (operation.type === "calibrate") {
    validateBalance(operation);
    if (typeof operation.reason !== "string" || operation.reason.length > 120)
      throw new Error("校准原因最多120字");
    ledger.events.push({
      kind: "calibration",
      id,
      at,
      quantity: operation.quantity,
      costPrice: operation.costPrice,
      available: operation.available,
      boughtToday: operation.boughtToday,
      frozen: operation.frozen,
      tLimit: operation.tLimit,
      reason: operation.reason
    });
  } else {
    if (!ledger.events.length) throw new Error("请先校准持仓，再登记成交");
    if (
      holding.quantity !== ledgerBalance(ledger, now).quantity ||
      holding.costPrice !== ledgerBalance(ledger, now).costPrice
    )
      throw new Error("持仓已被其他入口修改，请先校准持仓");
    if (operation.type === "trade") {
      const state = getAShareMarketState(now);
      if (!isTradingCalendarVerified(now) || state === "weekend" || state === "holiday")
        throw new Error("当前不是已核实的交易日；历史遗漏请通过持仓校准修正");
      const trade: LedgerTrade = {
        kind: "trade",
        id,
        at,
        side: operation.side,
        quantity: operation.quantity,
        price: operation.price,
        fee: operation.fee,
        voided: false
      };
      validateTrade(trade);
      ledger.events.push(trade);
    } else if (operation.type === "correct" || operation.type === "void") {
      const index = ledger.events.findIndex((e) => e.id === operation.id);
      const target = ledger.events[index];
      if (!target || target.kind !== "trade" || target.voided)
        throw new Error("成交记录不存在或已撤销");
      if (ledger.events.slice(index + 1).some((e) => e.kind === "calibration"))
        throw new Error("该成交已纳入后续校准，请通过新的校准修正");
      (ledger.amendments ??= []).push({
        at,
        previous: structuredClone(target),
        action: operation.type
      });
      if (operation.type === "void") target.voided = true;
      else {
        target.quantity = operation.quantity;
        target.price = operation.price;
        target.fee = operation.fee;
        validateTrade(target);
      }
    } else throw new Error("未知账本操作");
  }
  ledger.revision++;
  const b = ledgerBalance(ledger, now);
  return { ...holding, quantity: b.quantity, costPrice: b.costPrice, localLedger: ledger };
}
