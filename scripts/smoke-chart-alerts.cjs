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
    await run("document.fonts.ready.then(() => true)");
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
    chartBounds = undefined;
    const { applyWatchlistAction } = await load("domain/watchlistGroups");
    let persisted = structuredClone(settings);
    let failGroupSave = false;
    ipcMain.handle("settings:get", () => persisted);
    ipcMain.handle("ai:status", () => snapshot.ai);
    ipcMain.handle("profile:hasBackup", () => false);
    ipcMain.handle("ths:request", () => ({ configured: false, portfolios: [] }));
    ipcMain.handle("watchlist:manage", (_event, request) => {
      if (failGroupSave) throw Error("模拟写入失败");
      persisted = applyWatchlistAction(persisted, request);
      win.webContents.send("settings:update", persisted);
      return persisted;
    });
    await win.loadFile(path.join(root, "dist/settings.html"));
    await click('[data-action="settings-page"][data-page="quotes"]');
    const groupCount = persisted.watchlistGroups.length;
    await run(`document.getElementById('new-watch-group').value='即时分组'`);
    await click('[data-action="add-watch-group"]');
    if (persisted.watchlistGroups.length !== groupCount + 1)
      throw Error("Group was not immediately saved");
    if ((await run(`document.querySelectorAll('.watch-group-row').length`)) !== groupCount + 1)
      throw Error("Duplicate group after settings broadcast");
    await run(`document.querySelector('[data-setting="always-on-top"]').click()`);
    const draftValue = await run(
      `document.querySelector('[data-setting="always-on-top"]').checked`
    );
    await run(`document.getElementById('new-watch-group').value='保留草稿'`);
    await click('[data-action="add-watch-group"]');
    if (persisted.window.alwaysOnTop === draftValue) throw Error("Unrelated draft was saved");
    if (
      (await run(`document.querySelector('[data-setting="always-on-top"]').checked`)) !== draftValue
    )
      throw Error("Unrelated draft was discarded");
    failGroupSave = true;
    await run(`document.getElementById('new-watch-group').value='失败测试'`);
    await click('[data-action="add-watch-group"]');
    if (persisted.watchlistGroups.some((group) => group.name === "失败测试"))
      throw Error("Failed group was added");
    if ((await run(`document.getElementById('new-watch-group').value`)) !== "失败测试")
      throw Error("Failed input was lost");
    // Exercise floating-window group menus against the same synthetic persistence handler.
    failGroupSave = false;
    snapshot.settings = persisted;
    await win.loadFile(path.join(root, "dist/index.html"));
    await click('[data-action="group-menu-create"]');
    await run(
      `(() => {const input=document.querySelector('.group-menu-form input');input.value='窗口分组';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.group-menu-form').requestSubmit();})()`
    );
    await waitFor(".watchlist-group.active");
    await new Promise((r) => setTimeout(r, 100));
    const created = persisted.watchlistGroups.find((g) => g.name === "窗口分组");
    if (!created) throw Error("Floating group create failed");
    const groupSelector = `[data-action="watchlist-group"][data-group-id="${created.id}"]`;
    await run(
      `document.querySelector(${JSON.stringify(groupSelector)}).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:20,clientY:150}))`
    );
    await click('[data-action="group-menu-rename"]');
    await run(
      `(() => {const input=document.querySelector('.group-menu-form input');input.value='已重命名';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.group-menu-form').requestSubmit();})()`
    );
    await new Promise((r) => setTimeout(r, 100));
    if (!persisted.watchlistGroups.some((g) => g.name === "已重命名"))
      throw Error("Floating group rename failed");
    await run(
      `document.querySelector(${JSON.stringify(groupSelector)}).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:20,clientY:150}))`
    );
    await click('[data-action="group-menu-delete"]');
    await run(`document.querySelector('.group-menu-form').requestSubmit()`);
    await new Promise((r) => setTimeout(r, 100));
    if (persisted.watchlistGroups.some((g) => g.id === created.id))
      throw Error("Floating group delete failed");
    await run(
      `document.querySelector('[data-stock-code="000001"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:20,clientY:150}))`
    );
    await click('[data-action="stock-shortcut"][data-target="stock-alert"]');
    await waitFor(".chart-alert-editor");
    fs.writeFileSync(
      log,
      "PASS: chart reminders and stable bounds; immediate group creation, draft preservation, failure recovery; floating group create/rename/delete and stock price-alert shortcut\n"
    );
    win.destroy();
    app.quit();
  })
  .catch((error) => {
    fs.writeFileSync(log, String(error.stack));
    app.exit(1);
  });
