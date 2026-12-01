import assert from "node:assert/strict";
import { it } from "node:test";
import { TContextService } from "./tContext.js";
import { DEFAULT_T_SETTINGS } from "../domain/tTrading.js";
import { emptyMarketOverview } from "../domain/market.js";
import { loadAppConfigFromObject, toUserSettings } from "../config.js";
import { daySeries } from "../domain/tContext.testFixtures.js";
const now = new Date("2026-11-25T10:00:00+08:00");
const h = toUserSettings(
  loadAppConfigFromObject(
    {
      securities: [{ code: "002407", market: "SZ", name: "测试" }],
      holdings: [{ securityCode: "002407", quantity: 100, costPrice: 100 }]
    },
    {}
  )
).holdings[0]!;
h.tSettings = { ...DEFAULT_T_SETTINGS, mode: "shadow" };
const security = { code: "002407", market: "SZ" as const, name: "测试", alias: "" };
it("reports industry transport failures and empty responses instead of silently returning missing data", async () => {
  for (const failure of ["socket", "empty"]) {
    const fetcher = (async (input: unknown) => {
      const url = String(input);
      if (url.includes("clist"))
        return new Response(
          JSON.stringify({ data: { total: 1, diff: [{ f12: "BK1206", f14: "基础化工" }] } })
        );
      if (url.includes("CompanySurvey"))
        return new Response(
          JSON.stringify({ jbzl: [{ SECURITY_CODE: "002407", EM2016: "基础化工" }] })
        );
      if (failure === "socket")
        throw new TypeError("fetch failed", { cause: { code: "UND_ERR_SOCKET" } });
      return new Response(JSON.stringify({ data: { trends: [] } }));
    }) as typeof fetch;
    const service = new TContextService(async () => daySeries(now), fetcher);
    const result = await service.refresh(h, security, emptyMarketOverview(), now);
    assert.equal(result.industry, null);
    assert.match(
      result.errors.join(""),
      failure === "socket" ? /行业分时获取失败.*UND_ERR_SOCKET/ : /行业分时返回为空/
    );
    assert.ok(result.stock && result.benchmark);
  }
});
it("retries the industry directory on another Eastmoney node after a connection failure", async () => {
  const requests: string[] = [];
  const fetcher = (async (input: unknown) => {
    const url = new URL(String(input));
    requests.push(url.hostname);
    if (url.hostname === "push2.eastmoney.com") throw new TypeError("fetch failed");
    const payload = url.pathname.includes("clist")
      ? { data: { total: 1, diff: [{ f12: "BK1206", f14: "基础化工" }] } }
      : url.pathname.includes("CompanySurvey")
        ? { jbzl: [{ SECURITY_CODE: "002407", EM2016: "基础化工" }] }
        : { data: { trends: ["2026-11-25 10:00,100,100,100,100,10,100000,100"] } };
    return new Response(JSON.stringify(payload));
  }) as typeof fetch;
  const service = new TContextService(async () => daySeries(now), fetcher);
  const result = await service.refresh(h, security, emptyMarketOverview(), now);
  assert.ok(requests.includes("82.push2.eastmoney.com"));
  assert.equal(result.industryName, "基础化工");
  assert.equal(result.industry?.items.length, 1);
  assert.deepEqual(result.errors, []);
});
it("paginates the industry directory, matches verified hierarchy and coalesces duplicate requests", async () => {
  const requests: string[] = [];
  let loads = 0;
  const fetcher = (async (input: unknown) => {
    const url = String(input);
    requests.push(url);
    let data: unknown;
    if (url.includes("clist"))
      data = {
        data: {
          total: 101,
          diff:
            new URL(url).searchParams.get("pn") === "1"
              ? Array.from({ length: 100 }, (_, i) => ({
                  f12: "BK" + String(1000 + i),
                  f14: "其他" + i
                }))
              : [{ f12: "BK1206", f14: "基础化工" }]
        }
      };
    else if (url.includes("CompanySurvey"))
      data = { jbzl: [{ SECURITY_CODE: "002407", EM2016: "基础化工-化学新材料" }] };
    else
      data = {
        data: {
          name: "基础化工",
          trends: daySeries(now).items.map(
            (p) =>
              `${p.time.slice(0, 10)} ${new Date(p.time).toLocaleTimeString("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit" })},100,100,100,100,10,100000,100`
          )
        }
      };
    return new Response(JSON.stringify(data), { status: 200 });
  }) as typeof fetch;
  const service = new TContextService(async () => {
    loads++;
    return daySeries(now);
  }, fetcher);
  const [a, b] = await Promise.all([
    service.refresh(h, security, emptyMarketOverview(), now),
    service.refresh(h, security, emptyMarketOverview(), now)
  ]);
  assert.equal(a, b);
  assert.equal(loads, 2);
  assert.equal(requests.filter((u) => u.includes("clist")).length, 2);
  assert.equal(a.industryName, "基础化工");
  assert.ok(a.industry?.items.length);
  assert.equal(a.upRatio, null);
  await service.refresh(h, security, emptyMarketOverview(), new Date(+now + 10000));
  assert.equal(loads, 2);
});
it("does not substitute a trending sector when the stock membership cannot be verified", async () => {
  const fetcher = (async (input: unknown) =>
    new Response(
      JSON.stringify(
        String(input).includes("clist")
          ? { data: { total: 1, diff: [{ f12: "BK1206", f14: "基础化工" }] } }
          : { jbzl: [{ SECURITY_CODE: "999999", EM2016: "基础化工" }] }
      )
    )) as typeof fetch;
  const service = new TContextService(async () => daySeries(now), fetcher);
  const result = await service.refresh(h, security, emptyMarketOverview(), now);
  assert.equal(result.industry, null);
  assert.match(result.errors.join(""), /行业识别失败/);
  assert.ok(result.stock);
  assert.ok(result.benchmark);
});
