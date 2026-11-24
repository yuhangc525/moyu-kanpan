import type { Holding } from "../config.js";
import { ledgerBalance, ledgerFingerprint, type LedgerOperation } from "../domain/localLedger.js";
import { escapeAttr, escapeHtml } from "./format.js";

export interface LedgerDraft {
  code: string;
  expected: string;
  mode: "calibrate" | "trade" | "correct";
  id: string;
  values: Record<string, string>;
  preview: boolean;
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
    preview: false,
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
      fee: trade?.kind === "trade" ? String(trade.fee) : "0"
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
  const fields = { quantity: n("quantity"), price: n("price"), fee: n("fee") };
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
    return `可卖 ${b.available} · 当日买入 ${b.boughtToday} · 冻结 ${b.frozen} · 做 T 上限 ${b.tLimit} · 本地估算 · 校准 ${last ? new Date(last.at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }) : "--"}`;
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
    `<label>${label}<input data-ledger-field="${key}" value="${escapeAttr(draft.values[key] ?? "")}" ${key === "reason" ? 'maxlength="120"' : 'inputmode="decimal" required'} ${disabled}></label>`;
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
            : `${e.voided ? "已撤销 · " : ""}${e.side === "buy" ? "买入" : "卖出"} ${e.quantity} 股 @ ${e.price} · 费用 ${e.fee}`;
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
  return `<form class="holding-editor ledger-editor" aria-label="本地持仓账本">
    <strong>${escapeHtml(holding.securityCode)} · ${calibrating ? "校准持仓" : draft.mode === "correct" ? "修改成交" : "登记成交"}</strong>
    <p>本地估算，不连接券商。仅登记实际成交；未登记的交易和挂单不会自动同步。</p>
    <div class="holding-edit-fields">${!calibrating ? `<label>方向<select data-ledger-field="side" ${draft.mode === "correct" ? "disabled" : disabled}><option value="buy" ${draft.values.side === "buy" ? "selected" : ""}>买入</option><option value="sell" ${draft.values.side === "sell" ? "selected" : ""}>卖出</option></select></label>` : ""}
    ${input("quantity", calibrating ? "总持仓（股）" : "成交数量（股）")}
    ${calibrating ? input("costPrice", "持仓均价（元）") + input("available", "可卖数量（不含冻结）") + input("boughtToday", "当日买入数量") + input("frozen", "卖单冻结数量") + input("tLimit", "做 T 数量上限（0 为不启用）") + input("reason", "校准原因（可选）") : input("price", "成交价格（元）") + input("fee", "费用（元，可后补）")}</div>
    <p>${calibrating ? "保存为新的计算基准，历史保留，不记为成交或收益。存在未完成做 T 时，请先核对实际成交；当前版本不自动配对。冻结数量需手动释放。" : "新成交按当前登记时间记入；历史遗漏请校准。卖出冻结股份前，先校准释放对应冻结数量。成本采用买入加权均价，卖出不回摊；盈亏显示不含已实现损益。"}</p>
    ${draft.preview ? `<p role="status">确认校准：总持仓 ${holding.quantity} → ${escapeHtml(draft.values.quantity ?? "")}；成本 ${holding.costPrice} → ${escapeHtml(draft.values.costPrice ?? "")}；可卖 ${escapeHtml(draft.values.available ?? "")}；冻结 ${escapeHtml(draft.values.frozen ?? "")}；当日买入 ${escapeHtml(draft.values.boughtToday ?? "")}；做 T 上限 ${escapeHtml(draft.values.tLimit ?? "")}</p>` : ""}
    <div class="holding-edit-actions"><button type="submit" ${disabled}>${busy ? "保存中…" : calibrating ? (draft.preview ? "确认校准" : "预览校准") : "保存成交"}</button><button type="button" data-action="ledger-close" ${disabled}>关闭</button></div>
    <div role="status">${escapeHtml(message)}</div>
    <details><summary>最近30条账本记录（校准前成交仅保留供核对）</summary><ul class="ledger-history">${history || "暂无记录"}</ul></details>
    ${amendments ? `<details><summary>最近30条成交修订记录</summary><ul class="ledger-history">${amendments}</ul></details>` : ""}
  </form>`;
}
