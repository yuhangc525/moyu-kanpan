import type { Holding, Security } from "../config.js";
import type {
  MarketInstrument,
  MarketOverview,
  MarketSeries,
  IntradayPoint
} from "../domain/types.js";
import type { TContext } from "../domain/tContext.js";
import { benchmarkCodeForSecurity } from "../domain/decision.js";
import { fetchWithTimeout } from "../providers/fetch.js";
import { asRecord, asText } from "../providers/parseUtils.js";
import { parseEastmoneyIntraday } from "../providers/market.js";
interface Cached<T> {
  at: number;
  value: T;
}
export class TContextService {
  private contexts = new Map<string, Cached<TContext>>();
  private inflight = new Map<string, Promise<TContext>>();
  private memberships = new Map<string, Cached<string>>();
  private catalog: Cached<{ code: string; name: string }[]> | undefined;
  private catalogFailedAt = 0;
  private catalogLoad: Promise<{ code: string; name: string }[]> | undefined;
  private sectorSeries = new Map<string, Cached<MarketSeries<IntradayPoint> | null>>();
  private sectorsLoading = new Map<string, Promise<MarketSeries<IntradayPoint> | null>>();
  constructor(
    private readonly load: (
      instrument: MarketInstrument,
      now: Date
    ) => Promise<MarketSeries<IntradayPoint>>,
    private readonly fetcher: typeof fetch = fetch
  ) {}
  get(h: Holding): TContext | undefined {
    return this.contexts.get(h.securityCode + ":" + (h.tSettings?.industryCode ?? ""))?.value;
  }
  async refresh(
    h: Holding,
    security: Security,
    market: MarketOverview,
    now: Date
  ): Promise<TContext> {
    const key = h.securityCode + ":" + (h.tSettings?.industryCode ?? ""),
      cached = this.contexts.get(key);
    if (
      cached &&
      +now - cached.at < 60000 &&
      cached.value.fetchedAt.slice(0, 10) === now.toISOString().slice(0, 10)
    )
      return cached.value;
    const running = this.inflight.get(key);
    if (running) return running;
    const task = this.loadContext(h, security, market, now)
      .then((value) => {
        this.contexts.set(key, { at: +now, value });
        return value;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, task);
    return task;
  }
  private async json(url: string): Promise<unknown> {
    const candidates = [url];
    const parsed = new URL(url);
    if (parsed.hostname === "push2.eastmoney.com") {
      parsed.hostname = "82.push2.eastmoney.com";
      candidates.push(parsed.toString());
    }
    let failure: unknown;
    for (const candidate of candidates) {
      try {
        const response = await fetchWithTimeout(
          this.fetcher,
          candidate,
          { headers: { Referer: "https://quote.eastmoney.com/", "User-Agent": "Mozilla/5.0" } },
          8000
        );
        if (!response.ok) throw new Error("行业数据请求失败");
        return await response.json();
      } catch (error) {
        failure = error;
      }
    }
    throw failure;
  }
  private async industries(now: Date): Promise<{ code: string; name: string }[]> {
    if (this.catalog && +now - this.catalog.at < 86400000) return this.catalog.value;
    if (+now - this.catalogFailedAt < 300000) throw new Error("行业目录暂不可用，等待重试");
    if (this.catalogLoad) return this.catalogLoad;
    this.catalogLoad = (async () => {
      const result: { code: string; name: string }[] = [];
      for (let page = 1; page <= 10; page++) {
        const data = asRecord(
          asRecord(
            await this.json(
              `https://push2.eastmoney.com/api/qt/clist/get?pn=${page}&pz=100&fs=m:90+t:2&fields=f12,f14&fltt=2&np=1`
            )
          ).data
        );
        const raw = data.diff,
          rows = Array.isArray(raw) ? raw : Object.values(asRecord(raw));
        for (const v of rows) {
          const row = { code: asText(asRecord(v).f12), name: asText(asRecord(v).f14) };
          if (/^BK[0-9]{4}$/.test(row.code) && row.name && !result.some((r) => r.code === row.code))
            result.push(row);
        }
        if (!rows.length || (typeof data.total === "number" && page * 100 >= data.total)) break;
      }
      if (!result.length) throw new Error("行业目录不可用");
      this.catalog = { at: +now, value: result };
      return result;
    })()
      .catch((error) => {
        this.catalogFailedAt = +now;
        throw error;
      })
      .finally(() => {
        this.catalogLoad = undefined;
      });
    return this.catalogLoad;
  }
  private async industry(
    h: Holding,
    security: Security,
    now: Date
  ): Promise<{ code: string; name: string }> {
    const catalog = await this.industries(now);
    if (h.tSettings?.industryCode) {
      const row = catalog.find((r) => r.code === h.tSettings!.industryCode);
      if (!row) throw new Error("手动行业代码不在行业目录中");
      return row;
    }
    let membership = this.memberships.get(security.code);
    if (!membership || +now - membership.at > 86400000) {
      try {
        const payload = asRecord(
          await this.json(
            `https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/PageAjax?code=${security.market}${security.code}`
          )
        );
        const records = Array.isArray(payload.jbzl) ? payload.jbzl : [];
        const profile = asRecord(
          records.find((row: unknown) => asText(asRecord(row).SECURITY_CODE) === security.code)
        );
        const name = asText(profile.EM2016);
        membership = { at: name ? +now : +now - 86400000 + 300000, value: name };
      } catch {
        membership = { at: +now - 86400000 + 300000, value: "" };
      }
      this.memberships.set(security.code, membership);
    }
    const hierarchy = membership.value
      .split("-")
      .map((n) => n.trim())
      .filter(Boolean)
      .reverse();
    const row = hierarchy.map((name) => catalog.find((r) => r.name === name)).find(Boolean);
    if (!row) throw new Error("所属行业识别失败，可在设置中填写行业板块代码");
    return row;
  }
  private async sector(code: string, now: Date): Promise<MarketSeries<IntradayPoint> | null> {
    const cached = this.sectorSeries.get(code);
    if (cached && +now - cached.at < 60000) return cached.value;
    const running = this.sectorsLoading.get(code);
    if (running) return running;
    const task = (async () => {
      try {
        const url = `https://push2his.eastmoney.com/api/qt/stock/trends2/get?secid=90.${code}&fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13&fields2=f51,f52,f53,f54,f55,f56,f57,f58&ndays=1&iscr=0&iscca=0`;
        const result = parseEastmoneyIntraday(await this.json(url));
        if (!result.items.length || !result.updatedAt)
          throw new Error("行业分时返回为空或缺少更新时间");
        return {
          items: result.items.slice(-250),
          source: "eastmoney" as const,
          stale: false,
          updatedAt: result.updatedAt,
          error: null
        };
      } catch (error) {
        const cause = error instanceof Error ? error.cause : undefined;
        const code =
          cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "";
        throw new Error(
          `行业分时获取失败：${error instanceof Error ? error.message : "未知错误"}${code ? `（${code}）` : ""}`,
          { cause: error }
        );
      }
    })()
      .then((value) => {
        this.sectorSeries.set(code, { at: +now, value });
        return value;
      })
      .finally(() => this.sectorsLoading.delete(code));
    this.sectorsLoading.set(code, task);
    return task;
  }
  private async loadContext(
    h: Holding,
    security: Security,
    market: MarketOverview,
    now: Date
  ): Promise<TContext> {
    const benchmarkCode = benchmarkCodeForSecurity(security.code),
      benchmarkMarket = benchmarkCode.startsWith("399") ? "SZ" : "SH";
    const stock: MarketInstrument = {
      key: `stock:${security.market}:${security.code}`,
      kind: "stock",
      market: security.market,
      code: security.code,
      name: security.name
    };
    const benchmark: MarketInstrument = {
      key: `index:${benchmarkMarket}:${benchmarkCode}`,
      kind: "index",
      market: benchmarkMarket,
      code: benchmarkCode,
      name: benchmarkCode
    };
    const results = await Promise.allSettled([
      this.load(stock, now),
      this.load(benchmark, now),
      this.industry(h, security, now).then(async (row) => ({
        row,
        series: await this.sector(row.code, now)
      }))
    ]);
    const a = results[0],
      b = results[1],
      c = results[2];
    const errors: string[] = [];
    if (a.status === "rejected") errors.push("个股分时获取失败");
    if (b.status === "rejected") errors.push("指数分时获取失败");
    if (c.status === "rejected")
      errors.push(c.reason instanceof Error ? c.reason.message : "行业获取失败");
    const up = market.breadth.upCount,
      down = market.breadth.downCount;
    const breadthFresh =
      !market.stale && market.updatedAt && Math.abs(+now - Date.parse(market.updatedAt)) <= 180000;
    return {
      fetchedAt: now.toISOString(),
      stock: a.status === "fulfilled" ? { ...a.value, items: a.value.items.slice(-250) } : null,
      benchmark: b.status === "fulfilled" ? { ...b.value, items: b.value.items.slice(-250) } : null,
      benchmarkName:
        market.indices.find((i) => i.instrument.code === benchmarkCode)?.instrument.name ||
        benchmarkCode,
      industry: c.status === "fulfilled" ? c.value.series : null,
      industryName: c.status === "fulfilled" ? c.value.row.name : "未识别",
      upRatio:
        breadthFresh && up !== null && down !== null && up + down > 0 ? up / (up + down) : null,
      errors
    };
  }
}
