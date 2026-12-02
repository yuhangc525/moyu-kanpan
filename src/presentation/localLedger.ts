import type { Holding } from "../config.js";
import {
  ledgerBalance,
  ledgerFingerprint,
  ledgerPerformance,
  estimateTradeFee,
  type LedgerOperation
} from "../domain/localLedger.js";
import { escapeAttr, escapeHtml } from "./format.js";

export interface LedgerDraft {
  code: string;
  expected: string;
  mode: "calibrate" | "trade" | "correct" | "history";
  id: string;
  values: Record<string, string>;
  pendingSide?: "buy" | "sell";
  timeEdited?: boolean;
}
export function createLedgerDraft(
  holding: Holding,
  mode: LedgerDraft["mode"],
  id = ""
): LedgerDraft {
  const b = holding.localLedger
    ? ledgerBalance(holding.localLedger)
    : {
        quantity: holding.quantity,
        costPrice: holding.costPrice,
        available: 0,
        boughtToday: 0,
        frozen: 0,
        tLimit: 0
      };
  const trade = holding.localLedger?.events.find((e) => e.kind === "trade" && e.id === id);
  return {
    code: holding.securityCode,
    expected: ledgerFingerprint(holding),
    mode,
    id,
    values: {
      quantity: String(mode === "calibrate" ? holding.quantity : (trade?.quantity ?? "")),
      costPrice: String(holding.costPrice),
      available: String(b.available),
      boughtToday: String(b.boughtToday),
      frozen: String(b.frozen),
      tLimit: String(b.tLimit),
      reason: "",
      side: trade?.kind === "trade" ? trade.side : "buy",
      price: trade?.kind === "trade" ? String(trade.price) : "",
      fee: trade?.kind === "trade" ? String(trade.fee) : "",
      feeMode: trade?.kind === "trade" && !trade.feeEstimated ? "actual" : "estimate",
      commission: "0.03",
      minimum: "5",
      sellTax: "0.05",
      transfer: "0.001",
      time: shanghaiInputTime(trade?.kind === "trade" ? new Date(trade.at) : new Date())
    }
  };
}
export function ledgerDraftOperation(draft: LedgerDraft): LedgerOperation {
  const v = draft.values;
  const n = (key: string) => (v[key]?.trim() ? Number(v[key]) : NaN);
  if (draft.mode === "calibrate")
    return {
      type: "calibrate",
      quantity: n("quantity"),
      costPrice: n("costPrice"),
      available: n("available"),
      boughtToday: n("boughtToday"),
      frozen: n("frozen"),
      tLimit: n("tLimit"),
      reason: v.reason ?? ""
    };
  const feeEstimated = v.feeMode !== "actual";
  if (
    feeEstimated &&
    !["commission", "minimum", "sellTax", "transfer"].every(
      (key) =>
        Number.isFinite(n(key)) && n(key) >= 0 && n(key) <= (key === "minimum" ? 100000 : 100)
    )
  )
    throw new Error("请填写有效费用参数，或选择实际费用");
  const fields = {
    quantity: n("quantity"),
    price: n("price"),
    fee: feeEstimated ? draftFee(draft) : n("fee"),
    feeEstimated,
    ...(draft.timeEdited ? { at: v.time + "+08:00" } : {})
  };
  return draft.mode === "correct"
    ? { type: "correct", id: draft.id, ...fields }
    : { type: "trade", side: v.side === "sell" ? "sell" : "buy", ...fields };
}

export function ledgerSummary(holding: Holding): string {
  if (!holding.localLedger) return "可卖：待校准 · 本地估算";
  try {
    const b = ledgerBalance(holding.localLedger);
    if (b.quantity !== holding.quantity || b.costPrice !== holding.costPrice)
      return "持仓与账本不一致，请重新校准";
    const last = holding.localLedger.events.filter((e) => e.kind === "calibration").at(-1);
    return `可卖 ${b.available} · 当日买入 ${b.boughtToday} · 冻结 ${b.frozen} · 本地估算 · 校准 ${last ? new Date(last.at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }) : "--"}`;
  } catch {
    return "账本数据异常，请校准";
  }
}

export function renderLedgerPanel(
  holding: Holding,
  draft: LedgerDraft,
  busy: boolean,
  message: string
): string {
  const disabled = busy ? "disabled" : "";
  const input = (key: string, label: string) =>
    `<label>${label}<input data-ledger-field="${key}" value="${escapeAttr(draft.values[key] ?? "")}" ${key === "reason" ? 'maxlength="120"' : 'inputmode="decimal"'} ${disabled}></label>`;
  const calibrating = draft.mode === "calibrate";
  const lastCalibration =
    holding.localLedger?.events.map((e) => e.kind === "calibration").lastIndexOf(true) ?? -1;
  const history =
    holding.localLedger?.events
      .map((e, index) => ({ e, index }))
      .slice(-30)
      .reverse()
      .map(({ e, index }) => {
        const date = new Date(e.at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });
        const text =
          e.kind === "calibration"
            ? `校准：总 ${e.quantity} / 可卖 ${e.available} / 成本 ${e.costPrice} · ${e.reason}`
            : `${e.voided ? "已撤销 · " : ""}${e.side === "buy" ? "买入" : "卖出"} ${e.quantity} 股 @ ${e.price} · 费用 ${e.fee}${e.feeEstimated ? "（估算）" : ""}`;
        const editable = e.kind === "trade" && !e.voided && index > lastCalibration;
        return `<li>${escapeHtml(date)} · ${escapeHtml(text)} ${editable ? `<button type="button" data-action="ledger-correct" data-id="${escapeAttr(e.id)}" ${disabled}>修改</button><button type="button" data-action="ledger-void" data-id="${escapeAttr(e.id)}" ${disabled}>撤销登记</button>` : ""}</li>`;
      })
      .join("") ?? "";
  const amendments =
    holding.localLedger?.amendments
      ?.slice(-30)
      .reverse()
      .map(
        (a) =>
          `<li>${escapeHtml(new Date(a.at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }))} · ${a.action === "void" ? "撤销登记" : "修改成交"} · 原记录 ${a.previous.quantity} 股 @ ${a.previous.price} · 费用 ${a.previous.fee}</li>`
      )
      .join("") ?? "";
  let performance = null;
  try {
    performance = ledgerPerformance(holding, null, null);
  } catch {
    /* Show history and allow repair. */
  }
  const amount = (value: number | null | undefined) =>
    value == null ? "--" : value.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
  const info = `<div class="ledger-detail-metrics"><span>持仓总成本 <b>${amount(performance?.costValue ?? holding.quantity * holding.costPrice)}</b></span><span>已实现盈亏 <b>${amount(performance?.realized)}</b></span><span>累计净投入 <b>${amount(performance?.netInvestment)}</b></span><span>回本参考价 <b>${amount(performance?.breakEven)}</b></span></div><p>累计自起始成本基准计算；回本参考价已计卖出现金，不代表新的买入均价。校准不计收益。</p>`;
  if (draft.mode === "history")
    return `<section class="holding-editor ledger-editor" aria-label="持仓详情">
    <strong>${escapeHtml(holding.securityCode)} · 持仓详情</strong><p>${escapeHtml(ledgerSummary(holding))}</p>${info}
    <div class="ledger-actions"><button type="button" data-action="edit-holding" data-code="${escapeAttr(holding.securityCode)}">编辑备注</button><button type="button" data-action="ledger-calibrate">校准持仓</button><button type="button" data-action="ledger-close">关闭</button></div>
    <p>校准用于账实偏差；正常买卖请用买入 / 卖出登记。</p><div role="status">${escapeHtml(message)}</div><details open><summary>最近30条成交与校准</summary><ul class="ledger-history">${history || "暂无记录"}</ul></details>${amendments ? `<details><summary>修订记录</summary><ul class="ledger-history">${amendments}</ul></details>` : ""}</section>`;
  const side = draft.values.side === "sell" ? "卖出" : "买入";
  const available = holdingAvailability(holding);
  return `<form class="holding-editor ledger-editor" aria-label="本地持仓账本">
    <strong>${escapeHtml(holding.securityCode)} · ${calibrating ? (holding.localLedger ? "校准持仓" : "首次确认持仓") : draft.mode === "correct" ? "修改成交" : side + "登记"} <small>本地估算 · 不下单</small></strong>
    ${calibrating ? `<p>请与账户核对初始持仓；日常买卖无需校准。</p>` : `<p>当前持仓 ${holding.quantity} 股 · 可卖 ${available ?? "待确认"} 股${draft.values.side === "sell" ? " · 不含冻结股份" : ""}</p>`}
    ${draft.values.tRoundId ? "<p>这笔登记将关联当前做 T 轮次；请填写实际成交数量与价格，部分成交可继续按配对提示登记。</p>" : ""}
    <div class="holding-edit-fields">
    ${input("quantity", calibrating ? "总持仓（股）" : side + "数量（股）")}
    ${calibrating ? input("costPrice", "持仓均价（元）") + input("available", "可卖数量（不含冻结）") + input("boughtToday", "当日买入数量") + input("frozen", "卖单冻结数量") + input("reason", "校准原因（可选）") : input("price", "实际成交价（元）")}</div>
    ${
      !calibrating && draft.values.side === "sell" && available !== null
        ? `<div class="ledger-actions" aria-label="快捷数量">${[
            ["1/4", Math.floor(available / 400) * 100],
            ["1/2", Math.floor(available / 200) * 100],
            ["全部", available]
          ]
            .map(
              ([label, q]) =>
                `<button type="button" data-action="ledger-quantity" data-quantity="${q}" ${busy || Number(q) <= 0 ? "disabled" : ""}>${label}</button>`
            )
            .join("")}</div>`
        : ""
    }
    ${
      !calibrating
        ? `<details class="ledger-extra"><summary>费用 <span data-ledger-fee-summary>${draft.values.feeMode === "actual" ? "实际 " + escapeHtml(draft.values.fee ?? "") : "估算 " + draftFee(draft).toFixed(2)} 元</span> · 成交时间</summary>
    <p>默认费率仅为示例，请按账户设置；可直接填写实际总费用，后续仍可修改。</p>
    <div class="holding-edit-fields"><label>费用口径<select data-ledger-field="feeMode" ${disabled}><option value="estimate" ${draft.values.feeMode !== "actual" ? "selected" : ""}>按示例费率估算</option><option value="actual" ${draft.values.feeMode === "actual" ? "selected" : ""}>实际费用</option></select></label>${input("fee", "实际总费用（仅实际口径生效）")}${input("commission", "佣金费率 %")}${input("minimum", "最低佣金（元）")}${input("sellTax", "卖出税率 %")}${input("transfer", "双向附加费率 %")}<label>成交时间（今天）<input data-ledger-field="time" type="datetime-local" step="1" value="${escapeAttr(draft.values.time ?? "")}" ${disabled}></label></div></details>`
        : ""
    }
    ${calibrating ? `<p>核对后点击「保存校准」即可生效。今日收益持续显示：首次确认按当日买入数量及持仓均价估算，历史持仓按昨收计价；后续校准按昨收调整数量并保留已登记买卖。校准估算可能缺少此前成交，请核对当日买入数量和含费成本。冻结数量需手动核对。</p>` : `<p>仅登记实际成交；行情价已预填时，请核对实际价格。当天买入按 T+1 解锁。</p>`}
    <div class="holding-edit-actions"><button type="submit" ${disabled}>${busy ? "保存中…" : calibrating ? "保存校准" : "确认" + side + "登记"}</button><button type="button" data-action="ledger-close" ${disabled}>取消</button></div>
    <div role="status">${escapeHtml(message)}</div>
  </form>`;
}

export function shanghaiInputTime(at: Date): string {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).format(at);
  return parts.replace(" ", "T");
}
export function draftFee(draft: LedgerDraft): number {
  const v = draft.values;
  const numeric = (key: string) => (v[key]?.trim() ? Number(v[key]) : NaN);
  return estimateTradeFee(
    v.side === "sell" ? "sell" : "buy",
    numeric("quantity"),
    numeric("price"),
    numeric("commission") / 100,
    numeric("minimum"),
    numeric("sellTax") / 100,
    numeric("transfer") / 100
  );
}
export function holdingAvailability(holding: Holding): number | null {
  try {
    if (!holding.localLedger) return null;
    const b = ledgerBalance(holding.localLedger);
    return b.quantity === holding.quantity && b.costPrice === holding.costPrice
      ? b.available
      : null;
  } catch {
    return null;
  }
}
