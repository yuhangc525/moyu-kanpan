import type { Holding } from "../config.js";
import { DEFAULT_T_SETTINGS, type TSettings, type TState } from "../domain/tTrading.js";
import { escapeAttr, escapeHtml } from "./format.js";
export function renderTSettings(
  h: Holding,
  state: TState | undefined,
  busy: boolean,
  message: string
): string {
  const s = h.tSettings ?? DEFAULT_T_SETTINGS;
  const select = (key: string, label: string, options: string[][]) =>
    `<label>${label}<select data-t-field="${key}">${options.map(([v, t]) => `<option value="${v}" ${String(s[key as keyof TSettings]) === v ? "selected" : ""}>${t}</option>`).join("")}</select></label>`;
  const input = (key: keyof TSettings, label: string) =>
    `<label>${label}<input data-t-field="${key}" ${key === "industryCode" ? 'inputmode="text"' : 'inputmode="decimal"'} value="${escapeAttr(String(s[key]))}"></label>`;
  const pending = state?.pending;
  return `<form class="holding-editor t-settings" data-code="${h.securityCode}" aria-label="做 T 提醒设置"><strong>${h.securityCode} · 做 T 提醒</strong><p>默认关闭。先用模拟观察验证；软件运行且行情新鲜时才计算。模拟记录不改变真实持仓。</p><div class="holding-edit-fields">
 ${select("mode", "启用状态", [
   ["off", "关闭"],
   ["shadow", "模拟观察"],
   ["active", "正式提醒"]
 ])}${select("direction", "首笔方向", [
   ["both", "两者都允许"],
   ["buy", "先买后卖"],
   ["sell", "先卖后买"]
 ])}
 ${input("quantity", "单次数量（100股倍数）")}${input("maxQuantity", "做 T 数量上限（股）")}${input("maxCash", "临时加仓资金上限（元）")}${input("minNetPercent", "最小扣费净价差 %")}${input("maxLoss", "单日 / 单轮亏损上限（元）")}${input("maxRounds", "单日完成轮次上限")}${input("cooldownMinutes", "新一轮提醒间隔（分钟）")}
 </div><details><summary>触发条件与费用假设</summary><p>先检查全天个股、大盘与所属行业走势；全天成交量额有效时计算 VWAP，否则标记分时均价。近5分钟只用于最后的偏离和回稳触发。至少采样2分钟；14:30后不新开，14:45后提示处理未完成仓位。费用为示例，须按账户调整。</p><div class="holding-edit-fields">${input("industryCode", "行业板块代码（可留空自动识别，例如 BKxxxx）")}${input("deviationPercent", "偏离采样均价 %")}${input("reversalPercent", "回稳 / 回落幅度 %")}${input("commissionRate", "佣金比例（0.0003=万三）")}${input("minimumFee", "最低佣金（元）")}${input("sellTaxRate", "卖出税费比例")}${input("transferRate", "双向附加费比例")}</div></details>
 <label><input type="checkbox" data-t-field="desktop" ${s.desktop ? "checked" : ""}>桌面通知（模拟和正式模式，模拟会明确标注）</label><label><input type="checkbox" data-t-field="sound" ${s.sound ? "checked" : ""}>通知声音（系统可能静音）</label>
 <p>开启不代表立即产生信号：须先确认持仓，具备交易时段的新鲜行情及完整的个股、大盘、行业走势，再满足偏离、回稳和扣费价差条件。数据缺失时暂停新开，请查看下方状态；模拟信号只做模拟记录，不下单。</p>
 ${state?.contextSummary ? `<p>背景分析：${escapeHtml(state.contextSummary)}</p>` : ""}
 <p>状态：${escapeHtml(state?.status ?? "未启用")}。数量上限在本页设置，还受可卖底仓限制；旧校准页的预留上限不再用于新策略。</p>
 ${state ? `<p>今日模拟完成 ${state.simulatedRounds} 轮 · 扣费收益 ${state.simulatedPnl.toFixed(2)} 元${state.simulation ? " · 有未完成模拟仓位（切换模式不清除）" : ""}</p>` : ""}
 ${pending ? `<p>当前${pending.mode === "shadow" ? "模拟" : "正式"}信号：${pending.side === "buy" ? "买" : "卖"} ${pending.quantity} 股，参考 ${pending.price}，${pending.side === "buy" ? "最高买价" : "最低卖价"} ${pending.limit}；有效至 ${new Date(pending.expiresAt).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai" })}。${escapeHtml(pending.reason)}</p>` : ""}
 ${pending ? `<button type="button" data-action="t-dismiss" data-code="${h.securityCode}" data-id="${escapeAttr(pending.id)}">忽略本次机会</button>` : ""}${state?.simulation ? `<button type="button" data-action="t-end" data-code="${h.securityCode}">按当前行情结束模拟</button>` : ""}
 <div class="holding-edit-actions"><button type="submit" ${busy ? "disabled" : ""}>${busy ? "保存中…" : "保存设置"}</button><button type="button" data-action="t-close">关闭</button></div><div role="status">${escapeHtml(message)}</div>
 <details><summary>最近50次信号（含已过期记录）</summary><ul class="ledger-history">${state?.signals.map((e) => `<li>${escapeHtml(new Date(e.at).toLocaleString("zh-CN"))} · ${e.mode === "shadow" ? "模拟" : "正式"} ${e.side === "buy" ? "买" : "卖"} ${e.quantity} @ ${e.price} · ${escapeHtml(e.reason)}</li>`).join("") || "暂无信号"}</ul></details></form>`;
}
