import { assessTContext, type TContext } from "./tContext.js";
import type { Holding } from "../config.js";
import type { Quote } from "./types.js";
import { ledgerBalance, estimateTradeFee } from "./localLedger.js";
import { isAShareTradingSession, shanghaiDateKey } from "./marketClock.js";

export interface TSettings {
  industryCode: string;
  mode: "off" | "shadow" | "active";
  direction: "both" | "buy" | "sell";
  quantity: number;
  maxQuantity: number;
  maxCash: number;
  minNetPercent: number;
  deviationPercent: number;
  reversalPercent: number;
  maxLoss: number;
  maxRounds: number;
  cooldownMinutes: number;
  commissionRate: number;
  minimumFee: number;
  sellTaxRate: number;
  transferRate: number;
  desktop: boolean;
  sound: boolean;
}
export const DEFAULT_T_SETTINGS: TSettings = {
  industryCode: "",
  mode: "off",
  direction: "both",
  quantity: 100,
  maxQuantity: 100,
  maxCash: 10000,
  minNetPercent: 0.8,
  deviationPercent: 0.6,
  reversalPercent: 0.15,
  maxLoss: 100,
  maxRounds: 2,
  cooldownMinutes: 15,
  commissionRate: 0.0003,
  minimumFee: 5,
  sellTaxRate: 0.0005,
  transferRate: 0.00001,
  desktop: true,
  sound: false
};
export function normalizeTSettings(value: unknown): TSettings {
  if (!value || typeof value !== "object") throw new Error("做 T 设置无效");
  const s = { ...DEFAULT_T_SETTINGS, ...value } as TSettings;
  if (
    typeof s.industryCode !== "string" ||
    (s.industryCode !== "" && !/^BK[0-9]{4}$/.test(s.industryCode))
  )
    throw new Error("行业板块代码须为空或 BK 开头的四位数字");
  if (
    !["off", "shadow", "active"].includes(s.mode) ||
    !["both", "buy", "sell"].includes(s.direction)
  )
    throw new Error("做 T 模式无效");
  for (const [key, min, max] of [
    ["quantity", 100, 1000000],
    ["maxQuantity", 100, 1000000],
    ["maxCash", 0, 1e9],
    ["minNetPercent", 0.1, 20],
    ["deviationPercent", 0.1, 10],
    ["reversalPercent", 0.01, 5],
    ["maxLoss", 1, 1e7],
    ["maxRounds", 1, 20],
    ["cooldownMinutes", 1, 240],
    ["commissionRate", 0, 0.01],
    ["minimumFee", 0, 1000],
    ["sellTaxRate", 0, 0.01],
    ["transferRate", 0, 0.01]
  ] as const) {
    if (typeof s[key] !== "number" || !Number.isFinite(s[key]) || s[key] < min || s[key] > max)
      throw new Error(`做 T 参数 ${key} 超出范围 ${min}–${max}`);
  }
  if (
    !Number.isInteger(s.maxQuantity) ||
    s.maxQuantity % 100 ||
    !Number.isInteger(s.quantity) ||
    s.quantity % 100 ||
    !Number.isInteger(s.maxRounds) ||
    typeof s.desktop !== "boolean" ||
    typeof s.sound !== "boolean"
  )
    throw new Error("做 T 数量须为100股整数倍，次数须为整数");
  return s;
}
export interface TSignal {
  id: string;
  at: string;
  expiresAt: string;
  side: "buy" | "sell";
  quantity: number;
  price: number;
  limit: number;
  reason: string;
  roundId: string;
  kind: "open" | "close" | "risk";
  mode: "shadow" | "active";
}
export interface TSimulation {
  roundId: string;
  side: "buy" | "sell";
  quantity: number;
  price: number;
  fee: number;
  at: string;
}

export function tSignalNotification(code: string, settings: TSettings, signal: TSignal) {
  if (!settings.desktop || settings.mode === "off" || signal.mode !== settings.mode) return null;
  const simulated = signal.mode === "shadow";
  return {
    title: `${code} ${simulated ? "模拟做 T" : "做 T"} ${signal.side === "buy" ? "买入" : "卖出"}机会`,
    body: `参考 ${signal.price}，数量上限 ${signal.quantity} 股。${signal.reason}；60秒失效。${simulated ? "仅模拟观察，不下单、不修改真实持仓。" : "请核对后登记实际成交。"}`,
    silent: !settings.sound
  };
}
export interface TState {
  contextSummary?: string;
  day: string;
  signature: string;
  samples: { at: number; price: number }[];
  signals: TSignal[];
  pending?: TSignal;
  simulation?: TSimulation;
  simulatedPnl: number;
  simulatedRounds: number;
  simulatedAvailable?: number;
  lastSignalAt: number;
  ignored: string[];
  status: string;
}
export type TSnapshot = Record<string, TState>;
function fee(s: TSettings, side: "buy" | "sell", q: number, p: number): number {
  return estimateTradeFee(
    side,
    q,
    p,
    s.commissionRate,
    s.minimumFee,
    s.sellTaxRate,
    s.transferRate
  );
}
export function tActualRounds(h: Holding, now: Date) {
  const groups = new Map<
    string,
    {
      net: number;
      cash: number;
      first: "buy" | "sell";
      q: number;
      price: number;
      fee: number;
      at: string;
    }
  >();
  for (const e of h.localLedger?.events ?? []) {
    if (e.kind !== "trade" || e.voided || !e.tRoundId) continue;
    let g = groups.get(e.tRoundId);
    if (!g) {
      g = { net: 0, cash: 0, first: e.side, q: e.quantity, price: e.price, fee: e.fee, at: e.at };
      groups.set(e.tRoundId, g);
    }
    g.net += e.side === "buy" ? e.quantity : -e.quantity;
    g.cash += e.side === "buy" ? -e.quantity * e.price - e.fee : e.quantity * e.price - e.fee;
  }
  const today = shanghaiDateKey(now);
  const closed = [...groups.values()].filter(
    (g) => g.net === 0 && shanghaiDateKey(new Date(g.at)) === today
  );
  const open = [...groups.entries()].filter(([, g]) => g.net !== 0);
  return { closed: closed.length, pnl: closed.reduce((sum, g) => sum + g.cash, 0), open };
}
export class TTradingEngine {
  states: TSnapshot = {};
  dismiss(code: string, id: string): void {
    const st = this.states[code];
    if (st?.pending?.id === id) {
      st.ignored.push(id);
      st.pending = undefined;
      st.status = "已忽略本次机会，等待新的条件";
    }
  }
  endSimulation(h: Holding, quote: Quote | undefined, now: Date): void {
    const st = this.states[h.securityCode],
      first = st?.simulation;
    if (!st || !first) return;
    const price = quote?.price;
    if (
      !price ||
      !quote?.updatedAt ||
      Math.abs(now.getTime() - Date.parse(quote.updatedAt)) > 30000 ||
      !["fresh", "fallback"].includes(quote.quality?.state ?? "")
    )
      throw new Error("需要新鲜行情才能结算模拟仓位，请稍后重试");
    const side = first.side === "buy" ? "sell" : "buy";
    st.simulatedPnl +=
      (first.side === "buy" ? price - first.price : first.price - price) * first.quantity -
      first.fee -
      fee(h.tSettings ?? DEFAULT_T_SETTINGS, side, first.quantity, price);
    if (first.side === "buy")
      st.simulatedAvailable = Math.max(0, (st.simulatedAvailable ?? 0) - first.quantity);
    st.simulatedRounds++;
    st.simulation = undefined;
    st.pending = undefined;
    st.status = "已按当前行情手动结束模拟";
  }
  evaluate(
    h: Holding,
    quote: Quote | undefined,
    now: Date,
    feedSafe: boolean,
    context?: TContext
  ): TSignal[] {
    const s = h.tSettings ?? DEFAULT_T_SETTINGS;
    const date = shanghaiDateKey(now),
      signature = JSON.stringify(s);
    let st = this.states[h.securityCode];
    if (!st)
      st = this.states[h.securityCode] = {
        day: date,
        signature,
        samples: [],
        signals: [],
        simulatedPnl: 0,
        simulatedRounds: 0,
        lastSignalAt: 0,
        ignored: [],
        status: "未启用"
      };
    if (st.day !== date) {
      st.day = date;
      st.samples = [];
      st.pending = undefined;
      st.simulatedPnl = 0;
      st.simulatedRounds = 0;
      st.simulatedAvailable = undefined;
      st.lastSignalAt = 0;
      st.ignored = [];
    }
    if (st.signature !== signature) {
      st.signature = signature;
      st.samples = [];
      st.pending = undefined;
    }
    const actual = tActualRounds(h, now);
    if (st.simulation && s.mode === "active") {
      st.status = "请先在设置中结束未完成模拟，再启用正式提醒";
      return [];
    }
    const lastCalibration = h.localLedger?.events.filter((e) => e.kind === "calibration").at(-1);
    if (
      lastCalibration &&
      actual.open.some(([, g]) => Date.parse(g.at) < Date.parse(lastCalibration.at))
    ) {
      st.status = "未完成操作之后发生过校准，请先核对该轮成交记录";
      return [];
    }
    if (s.mode === "off") {
      st.status = "已关闭";
      return [];
    }
    let balance;
    try {
      if (!h.localLedger) throw new Error();
      balance = ledgerBalance(h.localLedger, now);
      if (balance.quantity !== h.quantity || balance.costPrice !== h.costPrice) throw new Error();
    } catch {
      st.status = "请先确认或校准持仓";
      return [];
    }
    if (st.simulation && shanghaiDateKey(new Date(st.simulation.at)) !== date) {
      st.status = "模拟仓位未在当天完成，请在设置中结束并复核";
      return [];
    }
    if (
      actual.open.length > 1 ||
      actual.open.some(([, g]) => shanghaiDateKey(new Date(g.at)) !== date)
    ) {
      st.status = "有多轮或隔夜未完成操作，请先核对实际成交";
      return [];
    }
    const valid =
      feedSafe &&
      isAShareTradingSession(now) &&
      quote?.price &&
      quote.price > 0 &&
      ["fresh", "fallback"].includes(quote.quality?.state ?? "") &&
      quote.updatedAt &&
      now.getTime() - Date.parse(quote.updatedAt) >= -5000 &&
      now.getTime() - Date.parse(quote.updatedAt) <= 30000 &&
      shanghaiDateKey(new Date(quote.updatedAt)) === date;
    if (!valid) {
      st.samples = [];
      st.pending = undefined;
      st.status = "交易时段及新鲜行情可用后恢复观察";
      return [];
    }
    const price = quote!.price!;
    const ms = now.getTime();
    st.samples = st.samples.filter((p) => ms - p.at <= 300000);
    if (!st.samples.length || ms - st.samples[st.samples.length - 1]!.at >= 3000)
      st.samples.push({ at: ms, price });
    const background = assessTContext(context, now, price);
    st.contextSummary = background.summary;
    const hasRound = s.mode === "shadow" ? !!st.simulation : actual.open.length > 0;
    if (
      !hasRound &&
      (!background.ready ||
        (st.pending?.side === "buy" && background.buyBlocked) ||
        (st.pending?.side === "sell" && background.sellBlocked))
    ) {
      if (st.pending?.kind === "open") st.pending = undefined;
      st.status = background.ready ? "市场或行业方向变化，撤销新开信号" : background.summary;
      return [];
    }
    if (st.pending && Date.parse(st.pending.expiresAt) <= ms) st.pending = undefined;
    const pending = st.pending;
    // Simulation fills only on a later quote, and only within the published price limit.
    if (
      s.mode === "shadow" &&
      pending &&
      ms > Date.parse(pending.at) &&
      (pending.side === "buy" ? price <= pending.limit : price >= pending.limit)
    ) {
      if (pending.kind === "open") {
        st.simulation = {
          roundId: pending.roundId,
          side: pending.side,
          quantity: pending.quantity,
          price,
          fee: fee(s, pending.side, pending.quantity, price),
          at: now.toISOString()
        };
        if (pending.side === "sell") st.simulatedAvailable! -= pending.quantity;
      } else if (st.simulation) {
        const first = st.simulation;
        st.simulatedPnl +=
          (first.side === "buy" ? price - first.price : first.price - price) * first.quantity -
          first.fee -
          fee(s, pending.side, first.quantity, price);
        if (first.side === "buy") st.simulatedAvailable! -= first.quantity;
        st.simulatedRounds++;
        st.simulation = undefined;
      }
      st.pending = undefined;
    }
    if (
      s.mode === "active" &&
      st.pending &&
      actual.open.some(([id]) => id === st.pending!.roundId) &&
      st.pending.kind === "open"
    )
      st.pending = undefined;
    if (
      s.mode === "active" &&
      st.pending?.kind !== "open" &&
      st.pending &&
      !actual.open.some(([id]) => id === st.pending!.roundId)
    )
      st.pending = undefined;
    if (st.pending) {
      st.status =
        s.mode === "shadow" ? "模拟信号等待后续报价成交" : "机会已提示，等待登记实际成交或忽略";
      return [];
    }
    st.simulatedAvailable ??= balance.available;
    const opening =
      s.mode === "shadow"
        ? st.simulation
        : actual.open[0]
          ? {
              roundId: actual.open[0][0],
              side: actual.open[0][1].net > 0 ? ("buy" as const) : ("sell" as const),
              quantity: Math.abs(actual.open[0][1].net),
              price: Math.abs(actual.open[0][1].cash) / Math.abs(actual.open[0][1].net),
              fee: 0,
              at: actual.open[0][1].at
            }
          : undefined;
    const minute = Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Shanghai",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
      })
        .format(now)
        .replace(":", "")
    );
    const available =
      s.mode === "shadow" ? Math.min(balance.available, st.simulatedAvailable) : balance.available;
    let side: "buy" | "sell",
      q: number,
      reason: string,
      kind: TSignal["kind"] = "open",
      roundId = `t-${h.securityCode}-${ms}`;
    if (opening) {
      side = opening.side === "buy" ? "sell" : "buy";
      q = opening.quantity;
      roundId = opening.roundId;
      if (side === "sell" && available < q) {
        st.status = "待配对，但可卖数量不足，请核对持仓";
        return [];
      }
      const net =
        (opening.side === "buy" ? price - opening.price : opening.price - price) * q -
        opening.fee -
        fee(s, side, q, price);
      const loss =
        net <= -s.maxLoss ||
        net + (s.mode === "shadow" ? st.simulatedPnl : actual.pnl) <= -s.maxLoss;
      if (!loss && minute < 1445 && net < (opening.price * q * s.minNetPercent) / 100) {
        st.status = `等待${side === "buy" ? "买回" : "卖出"}配对，当前净价差 ${net.toFixed(2)} 元`;
        return [];
      }
      kind = loss || minute >= 1445 ? "risk" : "close";
      reason = loss
        ? "本轮达到亏损限制，请处理未完成仓位"
        : minute >= 1445
          ? "临近收盘，请处理未完成仓位"
          : `配对价差满足条件，按当前价格估算净收益 ${net.toFixed(2)} 元`;
    } else {
      const rounds = s.mode === "shadow" ? st.simulatedRounds : actual.closed,
        pnl = s.mode === "shadow" ? st.simulatedPnl : actual.pnl;
      if (rounds >= s.maxRounds || pnl <= -s.maxLoss) {
        st.status = "达到单日次数或亏损限制，停止新开一轮";
        return [];
      }
      if (minute >= 1430) {
        st.status = "14:30 后不再开启新一轮";
        return [];
      }
      if (ms - st.lastSignalAt < s.cooldownMinutes * 60000) {
        st.status = "提醒冷却中";
        return [];
      }
      const samples = st.samples;
      if (samples.length < 10 || ms - samples[0]!.at < 120000) {
        st.status = "采集至少2分钟报价，最长使用近5分钟均价";
        return [];
      }
      const mean = samples.reduce((sum, p) => sum + p.price, 0) / samples.length,
        low = Math.min(...samples.map((p) => p.price)),
        high = Math.max(...samples.map((p) => p.price));
      const deviation = (price / mean - 1) * 100;
      const deviationThreshold = Math.max(
        s.deviationPercent,
        Math.min(3, background.stock!.range * 0.15)
      );
      const reversalThreshold = Math.max(
        s.reversalPercent,
        Math.min(0.5, background.stock!.range * 0.05)
      );
      if (
        s.direction !== "sell" &&
        deviation <= -deviationThreshold &&
        (price / low - 1) * 100 >= reversalThreshold
      )
        side = "buy";
      else if (
        s.direction !== "buy" &&
        deviation >= deviationThreshold &&
        (1 - price / high) * 100 >= reversalThreshold
      )
        side = "sell";
      else {
        st.status = "等待偏离近5分钟采样均价并出现回稳 / 回落确认";
        return [];
      }
      if (
        (side === "buy" && background.buyBlocked) ||
        (side === "sell" && background.sellBlocked)
      ) {
        st.status = `${side === "buy" ? "个股持续走弱或大盘行业同步下行，抑制先买后卖" : "个股持续走强或大盘行业同步上行，抑制先卖后买"}；${background.summary}`;
        return [];
      }
      q = Math.min(s.quantity, s.maxQuantity, available);
      q = Math.floor(q / 100) * 100;
      if (q <= 0) {
        st.status = "可卖底仓或做 T 数量上限不足100股";
        return [];
      }
      if (side === "buy" && q * price + fee(s, side, q, price) > s.maxCash) {
        st.status = "临时加仓超过资金上限";
        return [];
      }
      const target =
        side === "buy"
          ? Math.min(mean, background.stock!.mean)
          : Math.max(mean, background.stock!.mean);
      const net =
        Math.abs(target - price) * q -
        fee(s, side, q, price) -
        fee(s, side === "buy" ? "sell" : "buy", q, target);
      if (net < (q * price * s.minNetPercent) / 100) {
        st.status = "回归短期 / 全天参考均价的保守价差不足以覆盖费用和最小净价差";
        return [];
      }
      reason = `${background.summary}；全天振幅 ${background.stock!.range.toFixed(2)}%，有效偏离门槛 ${deviationThreshold.toFixed(2)}%；偏离近5分钟采样均价 ${deviation.toFixed(2)}%，已出现${side === "buy" ? "回稳" : "回落"}；若回归均价，扣费价差估算 ${net.toFixed(2)} 元（非收益保证）`;
    }
    const limit = Math.round(price * (side === "buy" ? 1.001 : 0.999) * 100) / 100;
    const signal: TSignal = {
      id: `${roundId}-${kind}-${ms}`,
      roundId,
      at: now.toISOString(),
      expiresAt: new Date(ms + 60000).toISOString(),
      side,
      quantity: q,
      price,
      limit,
      reason,
      kind,
      mode: s.mode
    };
    st.pending = signal;
    st.signals = [signal, ...st.signals].slice(0, 50);
    st.lastSignalAt = ms;
    st.status = reason;
    return [signal];
  }
}
