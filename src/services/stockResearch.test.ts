import assert from "node:assert/strict";
import { it } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadAppConfigFromObject, toUserSettings } from "../config.js";
import {
  StockResearchService,
  parseResearchAnalysis,
  type ResearchPorts
} from "./stockResearch.js";
import {
  holdingScenario,
  researchOptions,
  trendMetrics,
  type ResearchPacket,
  type ResearchReport
} from "../domain/stockResearch.js";
import { parseFinancialRows, financialComparisons } from "../providers/stockResearch.js";
import type { DailyCandle, MarketDetail } from "../domain/types.js";

function analysis() {
  return {
    summary: "事实：样本有限；推断：等待验证",
    sections: Array.from({ length: 4 }, () => ({
      conclusion: "证据不足，不确定",
      evidenceIds: ["T"],
      counterEvidence: "可能出现反向变化",
      invalidation: "重大事项后复查"
    })),
    scenarios: Array.from({ length: 3 }, () => ({
      condition: "等待确认",
      action: "先观察",
      risk: "存在亏损风险",
      evidenceIds: ["T"]
    })),
    missing: ["缺少完整财报"]
  };
}
function candles(): DailyCandle[] {
  return Array.from({ length: 65 }, (_, i) => ({
    date: `2026-09-${String((i % 28) + 1).padStart(2, "0")}`,
    open: i + 10,
    close: i + 10,
    high: i + 11,
    low: i + 9,
    volume: 100,
    amount: null,
    bollMid: null,
    bollUpper: null,
    bollLower: null
  }));
}
async function fixture(
  run: (
    service: StockResearchService,
    ports: ResearchPorts,
    sent: unknown[],
    file: string
  ) => Promise<void>
) {
  const folder = await mkdtemp(path.join(tmpdir(), "moyu-research-test-"));
  const file = path.join(folder, "research.json");
  const config = loadAppConfigFromObject(
    {
      watchlist: ["000001", "600519"],
      holdings: [
        { securityCode: "000001", quantity: 100, costPrice: 12 },
        { securityCode: "600519", quantity: 5, costPrice: 1000 }
      ],
      ai: { enabled: true }
    },
    {}
  );
  let settings = toUserSettings(config);
  const sent: unknown[] = [];
  const detail: MarketDetail = {
    instrument: {
      kind: "stock",
      code: "000001",
      market: "SZ",
      key: "stock:SZ:000001",
      name: "平安银行"
    },
    previousClose: 10,
    fetchedAt: new Date().toISOString(),
    daily: {
      items: candles(),
      source: "eastmoney",
      stale: false,
      updatedAt: new Date().toISOString(),
      error: null
    },
    intraday: { items: [], source: null, stale: false, updatedAt: null, error: null }
  };
  const ports: ResearchPorts = {
    settings: () => structuredClone(settings),
    ai: () => ({ ...config.ai, enabled: true, apiKey: "test-secret" }),
    detail: () => Promise.resolve(detail),
    quotes: () => [
      {
        code: "000001",
        market: "SZ",
        name: "平安银行",
        price: 10,
        change: 0,
        changePercent: 0,
        open: 10,
        previousClose: 10,
        high: 10,
        low: 10,
        volume: 0,
        amount: 0,
        source: "eastmoney",
        updatedAt: new Date().toISOString()
      }
    ],
    news: () => [],
    saveSettings: (value) => {
      settings = value;
      return Promise.resolve(value);
    },
    sources: () => Promise.resolve({ sources: [], warnings: ["财报缺失"] }),
    request: (_ai, messages) => {
      sent.push(JSON.parse(messages[1].content));
      return Promise.resolve(
        messages[0].content.includes("回答追问")
          ? { answer: "需要更多证据", evidenceIds: ["T"] }
          : analysis()
      );
    }
  };
  try {
    await run(new StockResearchService(file, ports), ports, sent, file);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
const options = { horizon: "swing", includeHolding: false, reason: "", lossBudget: null };

it("public research excludes all holdings and credentials, validates citations and persists history", async () =>
  fixture(async (service, ports, sent, file) => {
    const r = (await service.handle({
      action: "analyze",
      code: "000001",
      options
    })) as ResearchReport;
    assert.equal(r.packet.holding, undefined);
    assert.equal(r.packet.holdingMetrics, undefined);
    const serialized = JSON.stringify(sent);
    assert.doesNotMatch(serialized, /test-secret|costPrice|quantity|600519/);
    assert.equal(
      ((await service.handle({ action: "history", code: "000001" })) as ResearchReport[]).length,
      1
    );
    const restored = new StockResearchService(file, ports);
    assert.equal(
      ((await restored.handle({ action: "history", code: "000001" })) as ResearchReport[])[0].id,
      r.id
    );
    assert.match(await readFile(file, "utf8"), /事实/);
    await service.handle({ action: "delete", id: r.id });
    assert.deepEqual(await service.handle({ action: "history", code: "000001" }), []);
  }));

it("only explicit holding consent sends selected stock and rechecks consent on follow-up", async () =>
  fixture(async (service, _ports, sent) => {
    const r = (await service.handle({
      action: "analyze",
      code: "000001",
      options: { ...options, includeHolding: true, reason: "等待经营改善", lossBudget: 100 }
    })) as ResearchReport;
    assert.deepEqual(r.packet.holding, { quantity: 100, costPrice: 12 });
    assert.equal(r.packet.holdingMetrics?.floatingPnl, -200);
    assert.equal(r.packet.holdingMetrics?.riskBudgetPrice, 9);
    assert.doesNotMatch(JSON.stringify(sent), /600519|test-secret/);
    await assert.rejects(
      service.handle({ action: "question", id: r.id, question: "怎么办", allowHolding: false }),
      /授权/
    );
    assert.equal(sent.length, 1);
    const next = (await service.handle({
      action: "question",
      id: r.id,
      question: "怎么办",
      allowHolding: true
    })) as ResearchReport;
    assert.equal(next.questions.length, 1);
  }));

it("does not save failed or uncited model output and retains earlier reports", async () =>
  fixture(async (service, ports) => {
    await service.handle({ action: "analyze", code: "000001", options });
    ports.request = () =>
      Promise.resolve({
        ...analysis(),
        sections: analysis().sections.map((s) => ({ ...s, evidenceIds: ["invented"] }))
      });
    await assert.rejects(service.handle({ action: "analyze", code: "000001", options }), /引用/);
    assert.equal(
      ((await service.handle({ action: "history", code: "000001" })) as ResearchReport[]).length,
      1
    );
    ports.request = () => Promise.reject(new Error("network"));
    await assert.rejects(
      service.handle({ action: "analyze", code: "000001", options }),
      /未生成报告/
    );
  }));

it("missing or stale prices disable holding calculations instead of pretending last close is live", async () =>
  fixture(async (service, ports) => {
    ports.quotes = () => [];
    const r = (await service.handle({
      action: "analyze",
      code: "000001",
      options: { ...options, includeHolding: true }
    })) as ResearchReport;
    assert.equal(r.packet.price, null);
    assert.equal(r.packet.holdingMetrics, undefined);
    assert.ok(r.packet.warnings.some((w) => w.includes("实时价格")));
  }));

it("reminder changes preserve unrelated rules and cannot silently enable dormant rules", async () =>
  fixture(async (service, ports) => {
    const r = (await service.handle({
      action: "analyze",
      code: "000001",
      options
    })) as ResearchReport;
    const settings = ports.settings();
    settings.holdings[0].alertRules.enabled = false;
    settings.holdings[0].alertRules.stopLossPrice = 8;
    await ports.saveSettings(settings);
    await assert.rejects(
      service.handle({
        action: "reminder",
        id: r.id,
        price: 11,
        direction: "above",
        expected: null
      }),
      /暂停/
    );
    settings.holdings[0].alertRules.enabled = true;
    await ports.saveSettings(settings);
    await service.handle({
      action: "reminder",
      id: r.id,
      price: 11,
      direction: "above",
      expected: null
    });
    assert.equal(ports.settings().holdings[0].alertRules.stopLossPrice, 8);
    assert.equal(ports.settings().holdings[0].alertRules.priceAbove, 11);
    await assert.rejects(
      service.handle({
        action: "reminder",
        id: r.id,
        price: 12,
        direction: "above",
        expected: null
      }),
      /已变化/
    );
  }));

it("financial records reject future disclosures, wrong stock and absent dates", () => {
  const rows = [
    {
      SECURITY_CODE: "000001",
      REPORT_DATE: "2026-09-30",
      NOTICE_DATE: "2026-10-30",
      PARENT_NETPROFIT: -100
    },
    { SECURITY_CODE: "000001", REPORT_DATE: "2026-12-31", NOTICE_DATE: "2027-03-01" },
    { SECURITY_CODE: "600519", REPORT_DATE: "2026-09-30", NOTICE_DATE: "2026-10-30" },
    { SECURITY_CODE: "000001", REPORT_DATE: "2026-09-30", NOTICE_DATE: "" }
  ];
  const clean = parseFinancialRows(
    { result: { data: rows } },
    "000001",
    new Date("2026-11-17T00:00:00Z")
  );
  assert.equal(clean.length, 1);
  assert.equal(clean[0].PARENT_NETPROFIT, -100);
});

it("calculates scenario totals and required recovery without hiding realized losses", () => {
  const result = holdingScenario({ quantity: 100, costPrice: 12 }, 10, 11, 50);
  assert.equal(result.realized, -100);
  assert.equal(result.unrealized, -50);
  assert.equal(result.total, -150);
  assert.equal(result.remainingBreakEvenPrice, 14);
  const exit = holdingScenario({ quantity: 100, costPrice: 12 }, 10, 30, 100);
  assert.equal(exit.total, -200);
  assert.equal(exit.remainingBreakEvenPrice, null);
  assert.throws(() => holdingScenario({ quantity: 100, costPrice: 12 }, 10, 11, 101));
  assert.equal(trendMetrics(candles()).count, 65);
  assert.equal(trendMetrics([]).ma20, null);
  assert.throws(() => researchOptions({ ...options, reason: "private" }));
  assert.throws(() =>
    parseResearchAnalysis(analysis(), { sources: [] } as unknown as ResearchPacket)
  );
});

it("rejects concurrent calls rather than charging for duplicate analysis", async () =>
  fixture(async (service, ports, sent) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const request = ports.request!;
    ports.request = async (...args) => {
      await gate;
      return request(...args);
    };
    const first = service.handle({ action: "analyze", code: "000001", options });
    await assert.rejects(
      service.handle({ action: "analyze", code: "000001", options }),
      /正在进行/
    );
    release();
    await first;
    assert.equal(sent.length, 1);
  }));

it("does not fetch data or submit a model request when AI is disabled", async () =>
  fixture(async (service, ports, sent) => {
    ports.ai = () => ({ ...loadAppConfigFromObject({}, {}).ai, enabled: false });
    ports.detail = () => {
      throw new Error("must not fetch");
    };
    await assert.rejects(
      service.handle({ action: "analyze", code: "000001", options }),
      /配置并启用/
    );
    assert.equal(sent.length, 0);
  }));

it("compares financials only against the same prior-year period and refuses misleading negative-base growth", () => {
  const rows = [
    {
      reportDate: "2026-09-30",
      TOTAL_OPERATE_INCOME: 150,
      PARENT_NETPROFIT: 5,
      TOTAL_ASSETS: 100,
      TOTAL_LIABILITIES: 20
    },
    { reportDate: "2026-06-30", TOTAL_OPERATE_INCOME: 90 },
    { reportDate: "2025-09-30", TOTAL_OPERATE_INCOME: 100, PARENT_NETPROFIT: -10 }
  ];
  const result = financialComparisons(rows);
  assert.equal((result[0].growthPercent as Record<string, number | null>).TOTAL_OPERATE_INCOME, 50);
  assert.equal((result[0].growthPercent as Record<string, number | null>).PARENT_NETPROFIT, null);
  assert.equal(result[0].debtRatioPercent, 20);
  assert.equal(
    (result[1].growthPercent as Record<string, number | null>).TOTAL_OPERATE_INCOME,
    null
  );
});

it("drops unrecognized option fields and does not turn a zero volume baseline into a trading signal", () => {
  assert.deepEqual(researchOptions({ ...options, unrelatedHoldings: [{ cost: 123 }] }), options);
  const rows = candles().map((r, i) => ({ ...r, volume: i >= 60 ? 100 : 0 }));
  assert.equal(trendMetrics(rows).volumeRatio, null);
});

it("gives research its own deadline and shorter follow-ups without modifying saved AI settings", async () =>
  fixture(async (service, ports) => {
    const calls: Array<{
      timeout: number | undefined;
      attempts: number | undefined;
      tokens: number;
    }> = [];
    const original = ports.request!;
    const before = ports.ai().timeoutSeconds;
    ports.request = (...args) => {
      calls.push({
        timeout: args[4].timeoutSeconds,
        attempts: args[4].maxAttempts,
        tokens: args[2]
      });
      return original(...args);
    };
    const report = (await service.handle({
      action: "analyze",
      code: "000001",
      options
    })) as ResearchReport;
    await service.handle({
      action: "question",
      id: report.id,
      question: "哪些变化需要复查",
      allowHolding: false
    });
    assert.deepEqual(calls, [
      { timeout: 180, attempts: 1, tokens: 3500 },
      { timeout: 90, attempts: 1, tokens: 1600 }
    ]);
    assert.equal(ports.ai().timeoutSeconds, before);
  }));

it("reports research timeouts clearly and preserves earlier reports without silently retrying", async () =>
  fixture(async (service, ports) => {
    await service.handle({ action: "analyze", code: "000001", options });
    let calls = 0;
    ports.request = () => {
      calls++;
      return Promise.reject(new DOMException("aborted", "AbortError"));
    };
    await assert.rejects(
      service.handle({ action: "analyze", code: "000001", options }),
      /超过 180 秒.*未保存/
    );
    assert.equal(calls, 1);
    assert.equal(
      ((await service.handle({ action: "history", code: "000001" })) as ResearchReport[]).length,
      1
    );
  }));
