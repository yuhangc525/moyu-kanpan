import type { FloatingStockApi } from "../global.js";
import type { MarketInstrumentRequest } from "../domain/types.js";
import type { UserSettings } from "../config.js";
import {
  holdingScenario,
  reportNeedsReview,
  type ResearchReport,
  type ResearchOptions
} from "../domain/stockResearch.js";
import { escapeHtml as e, escapeAttr } from "./format.js";

export class StockResearchPanel {
  open = false;
  code = "";
  busy = false;
  message = "";
  reports: ResearchReport[] = [];
  selected = "";
  options: ResearchOptions = {
    horizon: "swing",
    includeHolding: false,
    reason: "",
    lossBudget: null
  };
  question = "";
  hypotheticalPercent = 0;
  sellQuantity = 0;
  reminderPrice = "";
  reminderDirection: "above" | "below" = "above";
  private version = 0;
  private questionFeedback = false;
  constructor(
    private readonly ports: {
      api: () => FloatingStockApi | undefined;
      render: () => void;
      settings: () => UserSettings;
      price: (code: string) => number | null;
      apply: (settings: UserSettings) => void;
    }
  ) {}
  reset(): void {
    this.version++;
    this.open = false;
    this.code = "";
    this.busy = false;
    this.reports = [];
    this.selected = "";
    this.options = {
      horizon: this.options.horizon,
      includeHolding: false,
      reason: "",
      lossBudget: null
    };
    this.question = "";
    this.hypotheticalPercent = 0;
    this.sellQuantity = 0;
    this.reminderPrice = "";
    this.reminderDirection = "above";
    this.message = "";
    this.questionFeedback = false;
  }
  private report(): ResearchReport | undefined {
    return this.reports.find((r) => r.id === this.selected);
  }
  private references(ids: string[], report: ResearchReport): string {
    return ids
      .map((id) => {
        const source = report.packet.sources.find((s) => s.id === id);
        return source
          ? `<button class="research-source-link" data-action="research-source" data-source-id="${escapeAttr(id)}" title="${escapeAttr(source.title)}">[${e(id)}]</button>`
          : "";
      })
      .join(" ");
  }
  render(): string {
    const report = this.report();
    const holding = this.ports.settings().holdings.find((h) => h.securityCode === this.code);
    const disabled = this.busy ? "disabled" : "";
    const options = this.options;
    const fmt = (value: number | null) =>
      value === null ? "--" : value.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
    const review = report
      ? reportNeedsReview(
          report,
          this.ports.price(this.code),
          holding?.quantity,
          holding?.costPrice
        )
      : [];
    let scenarios = "";
    if (report?.packet.holding && report.packet.price) {
      const h = report.packet.holding,
        p = report.packet.price;
      const result = holdingScenario(
        h,
        p,
        p * (1 + this.hypotheticalPercent / 100),
        Math.min(h.quantity, Math.max(0, Math.floor(this.sellQuantity)))
      );
      scenarios = `<details class="research-calculator" id="research-calculator" open><summary>持仓情景计算（程序计算，非价格预测）</summary>
        <p>分析时浮动盈亏 ${fmt((p - h.costPrice) * h.quantity)} 元；回到原成本需上涨 ${fmt(result.breakEvenRisePercent)}%。</p>
        <label>假设后续涨跌幅（%）<input id="research-future" data-research-field="future" type="number" min="-100" max="300" value="${this.hypotheticalPercent}"></label>
        <label>假设现在卖出数量（股）<input id="research-sell" data-research-field="sell" type="number" min="0" max="${h.quantity}" step="1" value="${this.sellQuantity}"></label>
        <p>假设现价 ${fmt(p)} 元卖出 ${this.sellQuantity} 股，后续价格 ${fmt(p * (1 + this.hypotheticalPercent / 100))} 元：已实现 ${fmt(result.realized)} 元，剩余浮动 ${fmt(result.unrealized)} 元，合计 ${fmt(result.total)} 元。合计回本所需剩余持仓价格 ${fmt(result.remainingBreakEvenPrice)} 元。</p>
        <p>仅模拟一次减仓及剩余持仓变化，不含费用、税费、分红与历史成交；未校验可卖数量或交易单位，减仓不会消除已发生亏损。</p></details>`;
    }
    return `<section class="stock-research" data-report-id="${escapeAttr(this.selected)}" aria-label="AI个股分析">
      <div class="research-toolbar"><button data-action="research-close">← 走势</button><strong>AI 个股分析 · ${e(this.code)}</strong></div>
      <div class="scroll-list research-body">
      <details id="research-options" ${report ? "" : "open"}><summary>分析参数与持仓授权 · ${options.includeHolding ? "本次已授权" : "默认仅公开数据"}</summary><form class="research-form" aria-label="个股分析参数">
        <label>分析周期<select id="research-horizon" data-research-field="horizon" ${disabled}><option value="short" ${options.horizon === "short" ? "selected" : ""}>短期观察</option><option value="swing" ${options.horizon === "swing" ? "selected" : ""}>波段</option><option value="long" ${options.horizon === "long" ? "selected" : ""}>中长期</option></select></label>
        <label class="research-consent"><input id="research-consent" data-research-field="consent" type="checkbox" ${options.includeHolding ? "checked" : ""} ${this.busy || (!holding && !report?.packet.holding) ? "disabled" : ""}>允许本次分析或追问将该股票的数量、成本、买入理由及风险预算发送给已配置的 AI 服务</label>
        <p>默认仅公开数据。不会发送账号、登录凭据或其他股票的持仓；分析报告和授权时使用的数据仅保存在本机，可删除，最多保留30份。新闻AI的隐私规则不变。</p>
        ${options.includeHolding ? `<label>买入理由（可选）<textarea id="research-reason" data-research-field="reason" maxlength="300" ${disabled}>${e(options.reason)}</textarea></label><label>从现在起可接受的新增亏损（元，可选）<input id="research-budget" data-research-field="budget" type="number" min="0.01" max="1000000000" step="any" value="${options.lossBudget ?? ""}" ${disabled}></label>` : ""}
        <button type="submit" ${disabled}>${this.busy ? "正在处理，请稍候…" : "生成新分析"}</button>
      </form></details>
      <div role="status" class="research-message">${e(this.message)}</div>
      ${this.reports.length ? `<label>本地历史<select id="research-history" data-research-field="history" ${disabled}>${this.reports.map((r) => `<option value="${escapeAttr(r.id)}" ${r.id === this.selected ? "selected" : ""}>${e(new Date(r.createdAt).toLocaleString("zh-CN"))} · ${r.packet.holding ? "含持仓" : "公开研究"}</option>`).join("")}</select></label>` : ""}
      ${
        report
          ? `<article class="research-report"><p>数据截止 ${e(new Date(report.createdAt).toLocaleString("zh-CN"))} · 模型 ${e(report.model)} · ${report.packet.options.horizon === "short" ? "短期" : report.packet.options.horizon === "long" ? "中长期" : "波段"}</p>
        ${review.length ? `<p class="research-warning">需要复查：${e(review.join("；"))}</p>` : ""}
        <p>本报告基于生成时的数据快照，尚未自动检查之后的新公告和财报；重大事件后请重新分析。</p>
        ${report.packet.warnings.map((w) => `<p class="research-warning">${e(w)}</p>`).join("")}
        <p>参考价格 ${fmt(report.packet.price)} 元 · 行情时间 ${e(report.packet.priceAt ?? "未知")} · 日K ${e(report.packet.metrics.start ?? "未知")} 至 ${e(report.packet.metrics.end ?? "未知")}（${report.packet.metrics.count}个交易日）</p><strong>模型推断，供核验</strong><p>${e(report.analysis.summary)}</p>
        ${report.analysis.sections.map((s, i) => `<details id="research-section-${i}" ${i === 0 ? "open" : ""}><summary>${e(s.title)}</summary><p>${e(s.conclusion)}</p>${this.references(s.evidenceIds, report)}<p>反向证据：${e(s.counterEvidence)}</p><p>失效条件：${e(s.invalidation)}</p></details>`).join("")}
        <details id="research-scenarios"><summary>三种情景与操作取舍</summary>${report.analysis.scenarios.map((s) => `<div><strong>${e(s.name)}</strong><p>条件：${e(s.condition)}</p><p>参考：${e(s.action)}</p><p>代价：${e(s.risk)}</p>${this.references(s.evidenceIds, report)}</div>`).join("")}</details>
        ${scenarios}
        <details id="research-missing"><summary>缺失信息与数据来源</summary>${report.analysis.missing.map((s) => `<p>${e(s)}</p>`).join("")}<p>前复权技术价不能直接当作交易价格；引用代表输入依据，模型推断仍需核验。</p>${report.packet.sources.map((s) => `<div id="research-source-${escapeAttr(s.id)}"><button data-url="${escapeAttr(s.url)}">[${e(s.id)}] ${e(s.title)}</button><small>披露/数据日期 ${e(s.publishedAt)}；获取 ${e(s.fetchedAt)}</small><p>${e(s.material)}</p></div>`).join("")}</details>
        ${holding ? `<details id="research-reminder"><summary>确认添加价格提醒</summary><p>使用你确认的价格，不自动采用模型推测价格。跳空或成交不足可能导致实际成交偏离提醒价。已有正式提醒模式保持不变。</p><label>方向<select id="research-reminder-direction" data-research-field="direction" ${disabled}><option value="above" ${this.reminderDirection === "above" ? "selected" : ""}>向上突破</option><option value="below" ${this.reminderDirection === "below" ? "selected" : ""}>向下跌破</option></select></label><label>价格（元）<input id="research-reminder-price" type="number" min="0.0001" max="10000000" step="any" data-research-field="reminder" value="${escapeAttr(this.reminderPrice)}" ${disabled}></label><button data-action="research-reminder" ${disabled}>确认保存提醒</button></details>` : ""}
        <div class="research-questions">${report.questions.map((q) => `<strong>${e(q.question)}</strong><p>${e(q.answer)}</p>${this.references(q.evidenceIds, report)}`).join("")}</div>
        <form class="research-question-form" aria-busy="${this.busy && this.questionFeedback}"><label>追问（沿用本报告快照）<textarea id="research-question" data-research-field="question" maxlength="500" ${disabled}>${e(this.question)}</textarea></label><button type="submit" ${disabled}>${this.busy && this.questionFeedback ? "正在等待回复…" : "发送追问"}</button><div role="status" class="research-message research-question-status">${this.questionFeedback ? e(this.message) : ""}</div></form>
        <button data-action="research-delete" ${disabled}>删除这份本地报告</button>
      </article>`
          : "<p>选择周期后生成分析。模型不可用时会显示错误，不用本地规则冒充 AI 报告。</p>"
      }
      </div></section>`;
  }
  input(element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): boolean {
    const field = element.dataset.researchField;
    if (!field || this.busy) return false;
    if (field === "horizon") this.options.horizon = element.value as ResearchOptions["horizon"];
    if (field === "consent") {
      this.options.includeHolding = (element as HTMLInputElement).checked;
      this.ports.render();
    }
    if (field === "reason") this.options.reason = element.value;
    if (field === "budget") this.options.lossBudget = element.value ? Number(element.value) : null;
    if (field === "question") this.question = element.value;
    if (field === "reminder") this.reminderPrice = element.value;
    if (field === "direction") this.reminderDirection = element.value as "above" | "below";
    if (field === "history") {
      this.selected = element.value;
      this.questionFeedback = false;
      this.message = "";
      this.options.includeHolding = false;
      this.question = "";
      this.sellQuantity = 0;
      this.hypotheticalPercent = 0;
      this.ports.render();
    }
    if (field === "future" || field === "sell") {
      const n = Number(element.value);
      if (!Number.isFinite(n)) return true;
      if (field === "future") this.hypotheticalPercent = Math.min(300, Math.max(-100, n));
      else
        this.sellQuantity = Math.min(
          this.report()?.packet.holding?.quantity ?? 0,
          Math.max(0, Math.floor(n))
        );
    }
    return true;
  }
  async start(instrument: MarketInstrumentRequest): Promise<void> {
    if (instrument.kind !== "stock") return;
    this.reset();
    this.open = true;
    this.code = instrument.code;
    const version = ++this.version;
    await this.run(async () => {
      const result = await this.ports.api()!.stockResearch({ action: "history", code: this.code });
      if (version !== this.version) return;
      this.reports = result as ResearchReport[];
      this.selected = this.reports[0]?.id ?? "";
    });
  }
  async submit(question = false): Promise<void> {
    if (this.busy || !this.ports.api()) return;
    this.questionFeedback = question;
    if (question && !this.question.trim()) {
      this.message = "请先输入追问内容";
      this.ports.render();
      return;
    }
    const version = this.version;
    const waitMessage = question
      ? `正在提交追问并等待 AI 回复，最长等待${Math.max(90, this.ports.settings().ai.timeoutSeconds)}秒，请勿重复提交。`
      : "正在获取资料并生成报告，模型最长等待180秒，请勿重复提交。";
    await this.run(async () => {
      const report = this.report();
      const result = (await this.ports.api()!.stockResearch(
        question
          ? {
              action: "question",
              id: report!.id,
              question: this.question,
              allowHolding: this.options.includeHolding
            }
          : {
              action: "analyze",
              code: this.code,
              options: {
                ...this.options,
                reason: this.options.includeHolding ? this.options.reason : "",
                lossBudget: this.options.includeHolding ? this.options.lossBudget : null
              }
            }
      )) as ResearchReport;
      if (version !== this.version) return;
      this.reports = [result, ...this.reports.filter((r) => r.id !== result.id)].slice(0, 30);
      this.selected = result.id;
      this.question = "";
      this.message = question ? "追问成功，AI 回复已收到并保存在本机" : "分析已保存在本机";
    }, waitMessage);
  }
  async click(element: HTMLElement, instrument: MarketInstrumentRequest | null): Promise<boolean> {
    const action = element.dataset.action;
    if (!action?.startsWith("research-")) return false;
    if (action === "research-open" && instrument) {
      await this.start(instrument);
      return true;
    }
    if (action === "research-close") {
      this.reset();
      this.ports.render();
      return true;
    }
    if (this.busy) return true;
    if (action === "research-source") {
      const source = document.getElementById(`research-source-${element.dataset.sourceId}`);
      const details = source?.closest("details");
      if (details) details.open = true;
      source?.scrollIntoView({ block: "nearest" });
      return true;
    }
    const report = this.report();
    if (!report) return true;
    if (action === "research-delete" && window.confirm("删除这份报告及其中保存的持仓快照与追问？"))
      await this.run(async () => {
        await this.ports.api()!.stockResearch({ action: "delete", id: report.id });
        this.reports = this.reports.filter((r) => r.id !== report.id);
        this.selected = this.reports[0]?.id ?? "";
        this.options.includeHolding = false;
      });
    if (action === "research-reminder") {
      const h = this.ports.settings().holdings.find((h) => h.securityCode === this.code);
      if (!h) return true;
      const expected =
        h.alertRules[this.reminderDirection === "above" ? "priceAbove" : "priceBelow"];
      if (
        !this.reminderPrice ||
        !window.confirm(
          `确认保存${this.reminderDirection === "above" ? "向上突破" : "向下跌破"} ${this.reminderPrice} 元的提醒？${expected !== null ? `将替换原价格 ${expected} 元。` : ""}当前为${this.ports.settings().risk.mode === "shadow" ? "影子计算模式，仍不会发正式通知" : "正式提醒模式"}。`
        )
      )
        return true;
      await this.run(async () => {
        const settings = (await this.ports.api()!.stockResearch({
          action: "reminder",
          id: report.id,
          price: Number(this.reminderPrice),
          direction: this.reminderDirection,
          expected
        })) as UserSettings;
        this.ports.apply(settings);
        this.message = "提醒已保存";
      });
    }
    return true;
  }
  private async run(task: () => Promise<void>, waitMessage = "正在处理…"): Promise<void> {
    const version = this.version;
    this.busy = true;
    this.message = waitMessage;
    this.ports.render();
    try {
      await task();
    } catch (error) {
      if (version === this.version)
        this.message =
          error instanceof Error
            ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "")
            : "操作失败，请重试";
    } finally {
      if (version === this.version) {
        this.busy = false;
        if (this.message === waitMessage) this.message = "";
        this.ports.render();
      }
    }
  }
}
