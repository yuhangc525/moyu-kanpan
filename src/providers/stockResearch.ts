import { fetchEastmoneyDaily, fetchTencentDaily } from "./market.js";
import type { MarketDetail, MarketInstrument } from "../domain/types.js";
import type { Security } from "../config.js";
import type { ResearchSource } from "../domain/stockResearch.js";
import { fetchSseAnnouncements, fetchSzseAnnouncements } from "./exchangeAnnouncements.js";
import { fetchWithTimeout } from "./fetch.js";
import { asRecord, asText, asNumber } from "./parseUtils.js";

const TABLES = [
  ["RPT_DMSK_FN_INCOME", "利润表", "TOTAL_OPERATE_INCOME,PARENT_NETPROFIT,DEDUCT_PARENT_NETPROFIT"],
  ["RPT_DMSK_FN_CASHFLOW", "现金流量表", "NETCASH_OPERATE"],
  ["RPT_DMSK_FN_BALANCE", "资产负债表", "TOTAL_ASSETS,TOTAL_LIABILITIES"]
] as const;

export function financialComparisons(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.map((row) => {
    const date = String(row.reportDate);
    const priorDate = `${Number(date.slice(0, 4)) - 1}${date.slice(4)}`;
    const prior = rows.find((r) => r.reportDate === priorDate);
    const growth: Record<string, number | null> = {};
    for (const key of [
      "TOTAL_OPERATE_INCOME",
      "PARENT_NETPROFIT",
      "DEDUCT_PARENT_NETPROFIT",
      "NETCASH_OPERATE"
    ]) {
      const value = row[key],
        base = prior?.[key];
      if (key in row)
        growth[key] =
          typeof value === "number" && typeof base === "number" && base > 0
            ? (value / base - 1) * 100
            : null;
    }
    const assets = row.TOTAL_ASSETS,
      debt = row.TOTAL_LIABILITIES;
    return {
      reportDate: date,
      samePeriodPriorYear: prior ? priorDate : null,
      growthPercent: growth,
      debtRatioPercent:
        typeof assets === "number" && assets > 0 && typeof debt === "number"
          ? (debt / assets) * 100
          : null
    };
  });
}

export function parseFinancialRows(
  payload: unknown,
  code: string,
  now: Date
): Record<string, unknown>[] {
  const data = asRecord(asRecord(payload).result).data;
  if (!Array.isArray(data)) throw new Error("财务数据格式不可用");
  return data.slice(0, 12).flatMap((raw: unknown) => {
    const row = asRecord(raw);
    const reportDate = asText(row.REPORT_DATE).slice(0, 10);
    const noticeDate = asText(row.NOTICE_DATE).slice(0, 10);
    if (
      row.SECURITY_CODE !== code ||
      !/^\d{4}-\d{2}-\d{2}$/.test(reportDate) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(noticeDate) ||
      reportDate > noticeDate ||
      noticeDate > now.toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" })
    )
      return [];
    const clean: Record<string, unknown> = { reportDate, noticeDate };
    for (const key of TABLES.flatMap((t) => t[2].split(",")))
      if (key in row) clean[key] = asNumber(row[key]);
    return [clean];
  });
}

export async function fetchResearchSources(
  security: Security,
  fetcher: typeof fetch = fetch,
  now = new Date()
): Promise<{ sources: ResearchSource[]; warnings: string[] }> {
  const sources: ResearchSource[] = [],
    warnings: string[] = [];
  const fetchedAt = now.toISOString();
  await Promise.all(
    TABLES.map(async ([reportName, title, columns], index) => {
      try {
        const url = new URL("https://datacenter-web.eastmoney.com/api/data/v1/get");
        for (const [key, value] of Object.entries({
          reportName,
          columns: `SECURITY_CODE,REPORT_DATE,NOTICE_DATE,${columns}`,
          filter: `(SECURITY_CODE="${security.code}")`,
          pageSize: "8",
          sortColumns: "REPORT_DATE",
          sortTypes: "-1"
        }))
          url.searchParams.set(key, value);
        const response = await fetchWithTimeout(fetcher, url);
        if (!response.ok) throw new Error("财务源不可用");
        const rows = parseFinancialRows(await response.json(), security.code, now);
        if (!rows.length) throw new Error("未找到财报");
        sources.push({
          id: `F${index + 1}`,
          title: `东方财富结构化${title}（需核对公告原文）`,
          url: url.href,
          publishedAt: String(rows[0]!.noticeDate),
          fetchedAt,
          material: `金额单位：元；利润和现金流为年初至报告期累计值，只能与上年相同报告期比较，不能把不同季度累计值环比。字段：TOTAL_OPERATE_INCOME=营业总收入，PARENT_NETPROFIT=归母净利润，DEDUCT_PARENT_NETPROFIT=扣非归母净利润，NETCASH_OPERATE=经营现金流净额，TOTAL_ASSETS=总资产，TOTAL_LIABILITIES=总负债。${JSON.stringify(rows)}。程序计算同比与期末负债率（单位%，上年同期基数非正或缺失时同比为null，金融行业负债率不可直接与工业企业相比）：${JSON.stringify(financialComparisons(rows))}`
        });
      } catch {
        warnings.push(`${title}缺失；经营分析不完整，ETF或部分金融企业可能不适用此口径`);
      }
    })
  );
  try {
    const items =
      security.market === "SH"
        ? await fetchSseAnnouncements(security.code, fetcher, { now, days: 100, pageSize: 12 })
        : security.market === "SZ"
          ? await fetchSzseAnnouncements(security.code, fetcher, { now, days: 100, pageSize: 12 })
          : [];
    if (!items.length) warnings.push("未获取到近期交易所公告，不能理解为没有重大事项");
    for (const [index, item] of items.slice(0, 12).entries()) {
      if (Date.parse(item.publishedAt) > now.getTime()) continue;
      sources.push({
        id: `A${index + 1}`,
        title: item.title,
        url: item.url,
        publishedAt: item.publishedAt,
        fetchedAt,
        material: `交易所公告，${item.materialStatus === "full" ? "提供摘要，未读取PDF全文" : "仅标题，未读取正文，不可推断具体金额和条款"}。${item.summary?.slice(0, 3000) ?? ""}`
      });
    }
  } catch {
    warnings.push("交易所公告请求失败，事件风险分析不完整");
  }
  warnings.push("未接入可靠的历史估值、行业可比估值与完整财报正文；不作估值便宜或昂贵的确定判断");
  return { sources: sources.sort((a, b) => a.id.localeCompare(b.id)), warnings };
}

export async function fetchResearchHistory(
  instrument: MarketInstrument,
  fetcher: typeof fetch = fetch
): Promise<MarketDetail> {
  let daily;
  let source: "eastmoney" | "tencent" = "eastmoney";
  try {
    daily = await fetchEastmoneyDaily(instrument, 250, fetcher);
    if (daily.items.length < 20) throw new Error("样本不足");
  } catch {
    source = "tencent";
    daily = await fetchTencentDaily(instrument, 250, fetcher);
  }
  return {
    instrument,
    previousClose: null,
    fetchedAt: new Date().toISOString(),
    intraday: { items: [], source: null, stale: false, updatedAt: null, error: null },
    daily: { items: daily.items, source, stale: false, updatedAt: daily.updatedAt, error: null }
  };
}
