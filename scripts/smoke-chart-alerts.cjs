// Hidden-window interaction smoke test. Uses synthetic data and never touches user settings.
const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const root = process.cwd();
const log = path.join(require("node:os").tmpdir(), "moyu-chart-alert-smoke.log");
const load = (name) =>
  import(pathToFileURL(path.join(root, "dist-electron/src", name + ".js")).href);
app
  .whenReady()
  .then(async () => {
    const { loadAppConfigFromObject, toUserSettings } = await load("config");
    const { emptyMarketOverview } = await load("domain/market");
    const { emptyRiskSnapshot } = await load("domain/risk");
    const { updateChartAlerts } = await load("domain/chartPriceAlerts");
    const settings = toUserSettings(
      loadAppConfigFromObject(
        JSON.parse(fs.readFileSync(path.join(root, "config/defaults.json"), "utf8")),
        {}
      )
    );
    const now = new Date().toISOString();
    const feed = {
      stale: false,
      stalled: false,
      degraded: false,
      conflictCount: 0,
      retainedCount: 0,
      missingCount: 0,
      alertSafe: true,
      coverage: 1,
      source: "tencent",
      lastSuccessAt: now,
      providerHealth: []
    };
    const snapshot = {
      settings,
      quotes: [],
      news: [],
      market: emptyMarketOverview(),
      risk: emptyRiskSnapshot(),
      ai: { state: "unconfigured" },
      updatedAt: now,
      errors: [],
      feeds: { quotes: feed, news: feed },
      ui: { clickThrough: false },
      priceAlerts: []
    };
    const points = Array.from({ length: 20 }, (_, i) => ({
      time: new Date(Date.now() - i * 60000).toISOString(),
      price: 10 + i / 100,
      average: null,
      volume: null,
      amount: null
    })).reverse();
    ipcMain.handle("snapshot:get", () => snapshot);
    ipcMain.handle("market:detail", (_event, request) => ({
      instrument: request,
      previousClose: 10,
      intraday: { items: points, source: "tencent", stale: false, updatedAt: now, error: null },
      daily: { items: [], source: null, stale: false, error: null },
      fetchedAt: now
    }));
    ipcMain.handle("portfolio:action", (_event, request) => {
      snapshot.priceAlerts = updateChartAlerts(snapshot.priceAlerts, request);
      return { settings, priceAlerts: snapshot.priceAlerts };
    });
    const win = new BrowserWindow({
      show: false,
      width: 460,
      height: 720,
      webPreferences: {
        preload: path.join(root, "dist-electron/electron/preload.cjs"),
        contextIsolation: true,
        sandbox: true
      }
    });
    const run = (script) => win.webContents.executeJavaScript(script);
    const waitFor = async (selector) => {
      for (let i = 0; i < 50; i++) {
        if (await run(`!!document.querySelector(${JSON.stringify(selector)})`)) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw Error("Missing element: " + selector);
    };
    const click = async (selector) => {
      await waitFor(selector);
      await run(
        `document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new MouseEvent('click',{bubbles:true}))`
      );
      await new Promise((r) => setTimeout(r, 100));
      if (chartBounds) await assertStableChart();
    };
    let chartBounds;
    const bounds = () =>
      run(
        `(() => { const r=document.querySelector('svg[data-chart-kind="intraday"]').getBoundingClientRect(); return {top:r.top,bottom:r.bottom}; })()`
      );
    const assertStableChart = async () => {
      const current = await bounds();
      if (
        Math.abs(current.top - chartBounds.top) > 1 ||
        Math.abs(current.bottom - chartBounds.bottom) > 1
      )
        throw Error(
          "Reminder interaction resized chart: " +
            JSON.stringify({ before: chartBounds, after: current })
        );
    };
    await win.loadFile(path.join(root, "dist/index.html"));
    await click('[data-stock-code="000001"]');
    chartBounds = await bounds();
    await click('[data-action="chart-alert-add"]');
    await run(
      `document.querySelector('.chart-alert-editor input').value='10.100';document.querySelector('.chart-alert-editor').requestSubmit()`
    );
    await waitFor(".chart-alert-row");
    await assertStableChart();
    if (snapshot.priceAlerts[0]?.price !== 10.1) throw Error("Save failed");
    await waitFor(".chart-price-alert");
    await click('[data-action="chart-alert-toggle"]');
    if (snapshot.priceAlerts[0]?.enabled !== false) throw Error("Pause failed");
    await click('[data-action="chart-alert-toggle"]');
    if (snapshot.priceAlerts[0]?.enabled !== true) throw Error("Enable failed");
    await click('[data-action="chart-alert-edit"]');
    await run(
      `document.querySelector('.chart-alert-editor input').value='10.150';document.querySelector('.chart-alert-editor').requestSubmit()`
    );
    await new Promise((r) => setTimeout(r, 100));
    await assertStableChart();
    if (snapshot.priceAlerts[0]?.price !== 10.15) throw Error("Edit failed");
    await click('[data-action="chart-alert-delete"]');
    if (snapshot.priceAlerts.length) throw Error("Delete failed");
    await run(
      `const chart=document.querySelector('svg[data-chart-kind="intraday"]');const rect=chart.getBoundingClientRect();chart.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:rect.left+20,clientY:rect.top+rect.height/2}))`
    );
    await waitFor(".chart-alert-editor");
    for (const width of [360, 700]) {
      chartBounds = undefined;
      win.setSize(width, 720);
      await new Promise((r) => setTimeout(r, 100));
      await click('[data-action="chart-alert-cancel"]');
      chartBounds = await bounds();
      let selectedPrice;
      for (let i = 0; i < 3; i++) {
        await run(
          `(() => {const chart=document.querySelector('svg[data-chart-kind="intraday"]');const rect=chart.getBoundingClientRect();chart.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:rect.left+20,clientY:rect.top+rect.height/2}));})()`
        );
        await assertStableChart();
        const value = await run(`document.querySelector('.chart-alert-editor input').value`);
        if (selectedPrice !== undefined && value !== selectedPrice)
          throw Error("Same chart position selected a different price");
        selectedPrice = value;
        await click('[data-action="chart-alert-cancel"]');
      }
      await click('[data-action="chart-alert-add"]');
      const fits = await run(
        `document.querySelector('.chart-alert-editor').scrollWidth<=document.querySelector('.chart-alert-controls').clientWidth`
      );
      if (!fits) throw Error("Editor overflow at " + width);
    }
    fs.writeFileSync(
      log,
      "PASS: add, save, reminder line, edit, pause, enable, delete, chart pick, narrow/wide layout; stable chart bounds and repeated price picking\n"
    );
    win.destroy();
    app.quit();
  })
  .catch((error) => {
    fs.writeFileSync(log, String(error.stack));
    app.exit(1);
  });
