import assert from "node:assert/strict";
import { it } from "node:test";
import { parseSecuritySearch } from "./securitySearch.js";

it("keeps A-share markets and excludes indexes, foreign stocks and duplicates", () => {
  const result = parseSecuritySearch({
    QuotationCodeTable: {
      Data: [
        { Code: "600519", Name: "贵州茅台", QuoteID: "1.600519" },
        { Code: "000001", Name: "平安银行", QuoteID: "0.000001" },
        { Code: "920002", Name: "北交股票", QuoteID: "0.920002" },
        { Code: "000001", Name: "上证指数", QuoteID: "1.000001" },
        { Code: "600519", Name: "重复", QuoteID: "1.600519" },
        { Code: "00700", Name: "腾讯控股", QuoteID: "116.00700" },
        { Code: "510300", Name: "基金", QuoteID: "1.510300" }
      ]
    }
  });
  assert.deepEqual(
    result.map(({ code, market }) => ({ code, market })),
    [
      { code: "600519", market: "SH" },
      { code: "000001", market: "SZ" },
      { code: "920002", market: "BJ" }
    ]
  );
});

it("handles missing search data", () => {
  assert.deepEqual(parseSecuritySearch(null), []);
  assert.deepEqual(parseSecuritySearch({ QuotationCodeTable: { Data: {} } }), []);
});

it("includes exchange-traded funds while excluding indexes and off-exchange funds", () => {
  const fund = (Code: string, QuoteID: string, Name: string) => ({
    Code,
    QuoteID,
    Name,
    Classify: "Fund",
    SecurityType: "8"
  });
  const result = parseSecuritySearch({
    QuotationCodeTable: {
      Data: [
        fund("159934", "0.159934", "黄金ETF易方达"),
        fund("159915", "0.159915", "创业板ETF易方达"),
        fund("510300", "1.510300", "沪深300ETF华泰柏瑞"),
        fund("588000", "1.588000", "科创50ETF华夏"),
        fund("161725", "0.161725", "白酒LOF"),
        fund("159934", "0.159934", "重复基金"),
        fund("000001", "0.000001OF", "场外基金"),
        fund("159934", "1.159934", "错误市场"),
        { Code: "000300", QuoteID: "1.000300", Name: "沪深300指数" },
        { Code: "159999", QuoteID: "0.159999", Name: "未知类型" }
      ]
    }
  });
  assert.deepEqual(
    result.map(({ code, market }) => ({ code, market })),
    [
      { code: "159934", market: "SZ" },
      { code: "159915", market: "SZ" },
      { code: "510300", market: "SH" },
      { code: "588000", market: "SH" },
      { code: "161725", market: "SZ" }
    ]
  );
});
