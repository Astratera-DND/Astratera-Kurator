const { app, BrowserWindow, ipcMain, dialog, shell, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const storage = require('./src/storage');
const campaignManager = require('./src/campaignManager');
const entityImages = require('./src/entityImages');
const transferRunner = require('./src/transferRunner');
const { buildSharedBundle } = require('./src/copyVendor');
const { createDiagnostics } = require('./src/diagnostics');
const directorRemote = require('./src/directorRemote');
const artworkMatch = require('./src/artworkMatch');
const kodexBridge = require('./src/kodexBridge');
const { resolveDataDir } = require('./src/dataDir');
const { loadSettings, saveSettings, usableDirectory, rememberLastImageDirectory, usableWindowBounds } = require('./src/settings');

// Do this unconditionally, every launch, regardless of how the app was
// started — npm's pre/post-install hooks are a convenience for local dev,
// not something the app's correctness should depend on (some npm setups
// disable lifecycle scripts entirely, and there's no error if they do).
// (In a packaged app the bundle is built at packaging time — the app folder is
// read-only there — so this only runs from source.)
if (!app.isPackaged) {
  const bundleInfo = buildSharedBundle(__dirname);
  console.log(`[startup] shared logic bundle written: ${bundleInfo.destPath} (${bundleInfo.bytes} bytes)`);
}

// campaign-data/ and settings.json live here: the project folder when run from
// source, next to the .exe when packaged (see src/dataDir.js).
const DATA_DIR = resolveDataDir(__dirname, { isPackaged: app.isPackaged });

let mainWindow = null;
let campaignDir = null;
let campaign = null;
let scheduleSave = null;
let backupTimer = null;
let appSettings = loadSettings(DATA_DIR);

// --- Diagnostics -------------------------------------------------------
// campaign-data/diagnostics.log records anything that could explain a
// "freeze": failed saves, uncaught errors, a blocked main process, slow IPC
// calls, a renderer that stopped responding. Logging is async and never
// throws, so it cannot itself cause a freeze.
const diagnostics = createDiagnostics(path.join(DATA_DIR, 'campaign-data', 'diagnostics.log'));
let lastIpc = null;

process.on('uncaughtException', (err) => {
  diagnostics.log('uncaught-exception', { err, lastIpc });
  console.error('[uncaughtException]', err);
});
process.on('unhandledRejection', (reason) => {
  diagnostics.log('unhandled-rejection', { reason, lastIpc });
  console.error('[unhandledRejection]', reason);
});

// Watchdog: a timer that should fire every 250ms. If it fires much later,
// the main process was blocked (e.g. by a slow synchronous disk write).
(function startWatchdog() {
  let last = Date.now();
  setInterval(() => {
    const now = Date.now();
    const lag = now - last - 250;
    last = now;
    if (lag > 700 && lag < 120000) diagnostics.log('main-process-stall', { lagMs: lag, lastIpc });
  }, 250).unref();
})();

function notifySaveStatus(status) {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('save-status', status);
  } catch { /* window may be closing */ }
}

// Wraps ipcMain.handle so every call is timed and any throw is logged
// before being passed on unchanged.
const rawHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) => rawHandle(channel, async (...args) => {
  const started = Date.now();
  if (channel !== 'diagnostics:log') lastIpc = { channel, at: new Date(started).toISOString() };
  try {
    return await handler(...args);
  } catch (err) {
    diagnostics.log('ipc-error', { channel, err });
    throw err;
  } finally {
    const took = Date.now() - started;
    if (took > 250 && channel !== 'diagnostics:log') diagnostics.log('slow-ipc', { channel, ms: took });
  }
});

// Data lives in DATA_DIR (see above), not the OS userData directory — everything in
// one place, easy to find and to back up by hand.
//
// Multiple campaigns live side by side under campaign-data/campaigns/ — see
// src/campaignManager.js. This function (re)points the currently active
// campaign's storage (load, autosave, backups) at whichever one that is.
function loadActiveCampaignStorage() {
  const active = campaignManager.ensureActiveCampaign(DATA_DIR);
  campaignDir = active.dir;
  campaign = storage.loadCampaign(campaignDir);
  scheduleSave = storage.makeAutosaver(campaignDir, {
    onError: (err, failuresInARow) => {
      // Log the first failure and then only every 12th, so a long outage
      // cannot flood the log.
      if (failuresInARow === 1 || failuresInARow % 12 === 0) {
        diagnostics.log('autosave-failed', { err, failuresInARow, dir: campaignDir });
      }
      notifySaveStatus({ ok: false, message: `${err.code || 'error'}: ${err.message}`, failures: failuresInARow });
    },
    onRecovered: () => {
      diagnostics.log('autosave-recovered', {});
      notifySaveStatus({ ok: true });
    }
  });
  if (backupTimer) clearInterval(backupTimer);
  backupTimer = storage.startBackupSchedule(campaignDir);
  return active;
}

function flushCurrentCampaign() {
  try {
    if (campaignDir && campaign) storage.writeCampaignSync(campaignDir, campaign);
  } catch (err) {
    diagnostics.log('flush-failed', { err, dir: campaignDir });
    console.error('[flush] failed:', err.message);
  }
}

function createWindow() {
  const saved = usableWindowBounds(appSettings.windowBounds, screen.getAllDisplays().map((d) => d.workArea));
  mainWindow = new BrowserWindow({
    width: saved ? saved.width : 460,
    height: saved ? saved.height : 820,
    ...(saved && saved.x !== undefined ? { x: saved.x, y: saved.y } : {}),
    minWidth: 340,
    backgroundColor: '#141311',
    title: 'Kurator Session Manager',
    icon: path.join(__dirname, 'renderer', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  if (saved && saved.maximized) mainWindow.maximize();
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Remember where the window was and how big, so the next start opens the same way.
  let boundsTimer = null;
  const rememberBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
    const maximized = mainWindow.isMaximized();
    const b = maximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
    appSettings = Object.assign({}, appSettings, { windowBounds: { x: b.x, y: b.y, width: b.width, height: b.height, maximized } });
    try { saveSettings(DATA_DIR, appSettings); } catch { /* not worth interrupting for */ }
  };
  const rememberSoon = () => { clearTimeout(boundsTimer); boundsTimer = setTimeout(rememberBounds, 600); };
  ['resize', 'move', 'maximize', 'unmaximize'].forEach((ev) => mainWindow.on(ev, rememberSoon));
  mainWindow.on('close', () => { clearTimeout(boundsTimer); rememberBounds(); });

  const wc = mainWindow.webContents;
  mainWindow.on('unresponsive', () => { diagnostics.log('window-unresponsive', { lastIpc }); captureStuckStack(wc); });
  if (process.env.KURATOR_FREEZE_CATCHER === '1' || require('fs').existsSync(require('path').join(DATA_DIR, 'freeze-catcher'))) wc.once('did-finish-load', () => armFreezeCatcher(wc));
  mainWindow.on('responsive', () => diagnostics.log('window-responsive', {}));
  wc.on('render-process-gone', (_e, details) => diagnostics.log('render-process-gone', details));
  wc.on('did-fail-load', (_e, code, desc, url) => diagnostics.log('did-fail-load', { code, desc, url }));
}


// Freeze catcher (off by default; on when the file campaign-data/freeze-catcher exists or KURATOR_FREEZE_CATCHER=1).
// A page that is stuck cannot answer questions, so the debugger has to be switched on BEFORE it freezes. While it is on, a
// window that stops answering is paused by the debugger at the next JavaScript statement and the call stack is written to
// the diagnostics log (campaign-data/diagnostics.log, entry "window-unresponsive-stack"). A page stuck inside ONE long
// native call (a huge regular expression, ...) cannot be paused; that is reported too. Never throws.
let freezeCatcherOn = false;
function armFreezeCatcher(wc) {
  try {
    if (freezeCatcherOn || !wc || wc.debugger.isAttached()) return;
    wc.debugger.attach('1.3');
    wc.debugger.sendCommand('Debugger.enable').catch(() => {});
    wc.debugger.on('detach', () => { freezeCatcherOn = false; });
    freezeCatcherOn = true;
    watchHeartbeat(wc);
    diagnostics.log('freeze-catcher-on', {});
  } catch (err) { diagnostics.log('freeze-catcher-failed', { err }); }
}
function disarmFreezeCatcher(wc) {
  try { if (wc && wc.debugger.isAttached()) { wc.debugger.sendCommand('Debugger.disable').catch(() => {}); wc.debugger.detach(); } } catch { /* ignore */ }
  freezeCatcherOn = false;
}
let lastStackCapture = 0;
let lastBeat = Date.now();
let beatTimer = null;
function watchHeartbeat(wc) {
  if (beatTimer) return;
  lastBeat = Date.now();
  beatTimer = setInterval(() => {
    try {
      if (!freezeCatcherOn || wc.isDestroyed()) return;
      if (Date.now() - lastBeat > 6000) { lastBeat = Date.now(); captureStuckStack(wc); }
    } catch { /* never throw */ }
  }, 2000);
  beatTimer.unref();
}
async function captureStuckStack(wc) {
  const now = Date.now();
  if (!freezeCatcherOn || now - lastStackCapture < 60000) return;
  lastStackCapture = now;
  const dbg = wc.debugger;
  try {
    const frames = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 8000);
      const onMsg = (_e, method, params) => {
        if (method !== 'Debugger.paused') return;
        clearTimeout(timer); dbg.removeListener('message', onMsg);
        resolve((params.callFrames || []).slice(0, 14).map((f) => `${f.functionName || '(anonymous)'}  ${String(f.url || '').split('/').pop()}:${(f.location.lineNumber || 0) + 1}:${(f.location.columnNumber || 0) + 1}`));
      };
      dbg.on('message', onMsg);
      dbg.sendCommand('Debugger.pause').catch(() => { clearTimeout(timer); resolve(null); });
    });
    diagnostics.log('window-unresponsive-stack', frames
      ? { stack: frames }
      : { stack: null, note: 'could not pause the page within 8 s: it is inside one long operation (for example a very large text or regular expression), not in a JavaScript loop' });
    try { await dbg.sendCommand('Debugger.resume'); } catch { /* already running */ }
  } catch (err) {
    diagnostics.log('window-unresponsive-stack', { stack: null, err });
  }
}

app.whenReady().then(() => {
  loadActiveCampaignStorage();

  ipcMain.handle('diagnostics:log', (_event, { kind, details } = {}) => {
    if (kind === 'beat') { lastBeat = Date.now(); return true; }
    diagnostics.log(`renderer:${String(kind || 'event')}`, details);
    return true;
  });

  ipcMain.handle('campaign:load', () => campaign);

  ipcMain.handle('campaign:save', (_event, updated) => {
    campaign = updated;
    scheduleSave(campaign);
    return true;
  });

  ipcMain.handle('campaign:backupNow', () => {
    storage.writeCampaignSync(campaignDir, campaign); // flush pending edits first
    return storage.createBackup(campaignDir);
  });

  ipcMain.handle('campaign:location', () => campaignDir);

  // --- Entity images -----------------------------------------------
  // The image file itself always lives on disk under this campaign's
  // own images/ folder (see src/entityImages.js for why) — campaign.json
  // only ever stores the filename and a size choice. campaignDir is
  // already kept current across every campaign switch/create/delete
  // above, so these handlers never need the renderer to tell them which
  // campaign is active.
  //
  // Two steps, not one: image:pickSource only opens the file dialog and
  // reads the picked file back as a data URL — nothing gets copied into
  // the campaign folder yet. The renderer loads that into the crop tool
  // (a plain <canvas>, no new dependency), and only once the person
  // actually saves their crop does image:saveCropped write the result to
  // disk. The original file picked from the hard drive is never itself
  // copied anywhere; only the cropped, re-encoded square is.
  ipcMain.handle('image:baseUrl', () => entityImages.imagesBaseFileUrl(campaignDir));

  ipcMain.handle('image:pickSource', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      // Opens in the folder the last image came from, so getting back to it
      // is no clicks at all. If that folder is gone, this is undefined and
      // the dialog starts wherever the operating system would anyway.
      defaultPath: usableDirectory(appSettings.lastImageDirectory),
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }]
    });
    if (result.canceled || result.filePaths.length === 0) return { cancelled: true };
    try {
      const filePath = result.filePaths[0];
      // Remembered as soon as a file is picked, even if the crop is
      // cancelled afterwards — it's the folder being remembered, not the
      // outcome.
      appSettings = rememberLastImageDirectory(DATA_DIR, appSettings, filePath);
      const buffer = fs.readFileSync(filePath);
      const ext = path.extname(filePath).toLowerCase().replace('.', '');
      const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[ext] || 'application/octet-stream';
      return { dataUrl: `data:${mime};base64,${buffer.toString('base64')}` };
    } catch (err) {
      return { error: err.message };
    }
  });

  // Default-artwork folder (Settings): find files matching an entity name, and read one back.
  ipcMain.handle('artwork:find', (_e, name) => {
    const root = appSettings.artworkFolderPath;
    if (!usableDirectory(root)) return { noFolder: true, matches: [] };
    const { pathToFileURL } = require('url');
    const matches = artworkMatch.findArtwork(root, name).map((m) => Object.assign(m, { url: pathToFileURL(m.path).href }));
    return { matches };
  });

  ipcMain.handle('artwork:read', (_e, filePath) => {
    try {
      if (!artworkMatch.isInside(appSettings.artworkFolderPath, filePath)) return { error: 'That file is outside the artwork folder.' };
      const buffer = fs.readFileSync(filePath);
      const ext = path.extname(filePath).toLowerCase().replace('.', '');
      const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[ext] || 'application/octet-stream';
      return { dataUrl: `data:${mime};base64,${buffer.toString('base64')}` };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle('image:saveCropped', (_event, { entityId, dataUrl }) => {
    try {
      const filename = entityImages.saveCroppedEntityImage(campaignDir, entityId, dataUrl);
      return { filename };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle('image:remove', (_event, { filename }) => {
    entityImages.removeEntityImageFile(campaignDir, filename);
    return true;
  });

  // --- Multi-campaign management ---

  ipcMain.handle('campaign:list', () => campaignManager.listCampaigns(DATA_DIR));

  ipcMain.handle('campaign:activeInfo', () => {
    const id = campaignManager.getActiveId(DATA_DIR);
    const entry = campaignManager.listCampaigns(DATA_DIR).find((c) => c.id === id);
    return entry || null;
  });

  ipcMain.handle('campaign:create', (_event, { name }) => {
    flushCurrentCampaign();
    const entry = campaignManager.createCampaign(DATA_DIR, name, { seed: false });
    loadActiveCampaignStorage();
    return { entry, campaign };
  });

  ipcMain.handle('campaign:duplicate', (_event, { id, name }) => {
    flushCurrentCampaign();
    const entry = campaignManager.duplicateCampaign(DATA_DIR, id, name);
    if (!entry) return null;
    loadActiveCampaignStorage();
    return { entry, campaign };
  });

  ipcMain.handle('campaign:switch', (_event, id) => {
    flushCurrentCampaign();
    campaignManager.setActive(DATA_DIR, id);
    loadActiveCampaignStorage();
    try { if (kodexApi) kodexApi.refresh(); } catch { /* not started yet */ }
    return campaign;
  });

  ipcMain.handle('campaign:rename', (_event, { id, name }) => { const r = campaignManager.renameCampaign(DATA_DIR, id, name); try { if (kodexApi) kodexApi.refresh(); } catch { /* not started yet */ } return r; });

  ipcMain.handle('campaign:delete', (_event, id) => {
    const wasActive = campaignManager.getActiveId(DATA_DIR) === id;
    if (wasActive) flushCurrentCampaign();
    const list = campaignManager.deleteCampaign(DATA_DIR, id);
    if (wasActive) loadActiveCampaignStorage();
    return list;
  });

  // --- Transfer entities into other campaigns ---------------------------
  // The renderer always saves (and awaits it) before calling these, so
  // `campaign` here is current. The source is never modified.
  ipcMain.handle('transfer:listTargets', () => transferRunner.listTargets(DATA_DIR, campaignManager.getActiveId(DATA_DIR)));

  ipcMain.handle('transfer:preview', (_event, { targetIds, entries }) =>
    transferRunner.previewTargets(DATA_DIR, campaign, targetIds || [], entries || []));

  ipcMain.handle('transfer:run', (_event, { targetIds, entries }) => {
    const activeId = campaignManager.getActiveId(DATA_DIR);
    const ids = (targetIds || []).filter((id) => id !== activeId);
    const results = transferRunner.runTransfer(DATA_DIR, campaign, campaignDir, ids, entries || []);
    diagnostics.log('transfer', results.map((r) => ({ id: r.id, ok: r.ok, error: r.error })));
    return results;
  });

  // --- Save a quest export (JSON for the players' quest website) -------
  ipcMain.handle('quest:saveExport', async (_event, { name, json } = {}) => {
    const safe = String(name || 'quest').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'quest';
    const res = await dialog.showSaveDialog(BrowserWindow.getFocusedWindow() || undefined, {
      title: 'Save quest export', defaultPath: path.join(app.getPath('documents'), `${safe}.json`), filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (res.canceled || !res.filePath) return { ok: false };
    try { fs.writeFileSync(res.filePath, String(json || ''), 'utf8'); return { ok: true, path: res.filePath }; }
    catch (err) { return { ok: false, error: err.message }; }
  });

  // --- Open an entity's Notion link in the local Notion app -------------
  // Opens a Notion link in the desktop app: Notion.exe (path in Settings / settings.json) when it exists,
  // otherwise whatever app the system has registered for notion:// links. https:// links are converted.
  ipcMain.handle('notion:open', async (_event, rawUrl) => {
    if (!rawUrl || !String(rawUrl).trim()) return { ok: false, error: 'No Notion link set for this entity.' };
    // Notion opens pages in its desktop app from a notion:// link; a copied https:// link is converted.
    const url = String(rawUrl).trim().replace(/^https?:\/\//i, 'notion://');
    const exePath = appSettings.notionExePath;
    // 1) Notion.exe at the configured / default path (the proven route).
    if (exePath && fs.existsSync(exePath)) {
      return new Promise((resolve) => {
        let settled = false;
        try {
          const child = spawn(exePath, [url], { detached: true, stdio: 'ignore' });
          child.once('error', (err) => { if (settled) return; settled = true; resolve({ ok: false, error: err.message }); });
          child.unref();
          setTimeout(() => { if (settled) return; settled = true; resolve({ ok: true }); }, 300);
        } catch (err) { resolve({ ok: false, error: err.message }); }
      });
    }
    // 2) No Notion.exe at that path: let the system open the notion:// link with whatever app is registered for it.
    try { await shell.openExternal(url); return { ok: true }; }
    catch (err) { return { ok: false, error: `Notion was not found at ${exePath || '(no path)'} and the system could not open the link (${err.message}).` }; }
  });

  // --- Kodex connection --------------------------------------------------
  // Packages arrive by file / zip / folder, from the watched inbox, or pushed to the loopback API. Whatever the
  // route, they always end in the review dialog in the renderer: nothing is written without the user's say-so.
  const kodexImages = new Set();
  const kodexQueue = [];
  let kodexRendererReady = false;
  let kodexApi = null;
  const rememberImages = (pkg) => kodexBridge.imagePathsOf(pkg).forEach((p) => kodexImages.add(p));
  const kodexContext = () => {
    const id = campaignManager.getActiveId(DATA_DIR);
    const entry = campaignManager.listCampaigns(DATA_DIR).find((c) => c.id === id);
    return { campaignId: id, campaignName: entry ? entry.name : '' };
  };
  function deliverToRenderer(payload) {
    if (!kodexRendererReady) { kodexQueue.push(payload); return; }
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show(); mainWindow.focus();
      mainWindow.webContents.send('kodex:incoming', payload);
    }
  }
  ipcMain.handle('kodex:ready', () => { kodexRendererReady = true; while (kodexQueue.length) deliverToRenderer(kodexQueue.shift()); return true; });
  ipcMain.handle('kodex:pickPackage', async (_event, { folder } = {}) => {
    const res = await dialog.showOpenDialog(mainWindow, folder
      ? { title: 'Choose a Kodex package folder', properties: ['openDirectory'] }
      : { title: 'Choose a Kodex package', properties: ['openFile'], filters: [{ name: 'Kodex package', extensions: ['zip', 'json'] }] });
    if (res.canceled || !res.filePaths.length) return { cancelled: true };
    try { const r = kodexBridge.readPackage(res.filePaths[0]); rememberImages(r.pkg); return { pkg: r.pkg, name: r.name }; }
    catch (err) { return { error: err.message }; }
  });
  ipcMain.handle('kodex:inboxList', () => {
    const seen = new Set(appSettings.kodexInboxSeen || []);
    return kodexBridge.scanInbox(appSettings.kodexInboxPath).filter((x) => !seen.has(x.key)).map((x) => ({ name: x.name, key: x.key, mtime: x.mtime }));
  });
  ipcMain.handle('kodex:inboxOpen', (_event, key) => {
    const item = kodexBridge.scanInbox(appSettings.kodexInboxPath).find((x) => x.key === key);
    if (!item) return { error: 'That package is no longer in the inbox folder.' };
    try { const r = kodexBridge.readPackage(item.path); rememberImages(r.pkg); return { pkg: r.pkg, name: r.name, key }; }
    catch (err) { return { error: err.message }; }
  });
  ipcMain.handle('kodex:inboxDone', (_event, key) => {
    const seen = (appSettings.kodexInboxSeen || []).filter((k) => k !== key).concat(key).slice(-300);
    appSettings = Object.assign({}, appSettings, { kodexInboxSeen: seen });
    saveSettings(DATA_DIR, appSettings);
    return true;
  });
  ipcMain.handle('kodex:readImage', (_event, filePath) => {
    try {
      const full = path.resolve(String(filePath || ''));
      if (!kodexImages.has(full)) return { error: 'That image is not part of a Kodex package.' };
      const ext = path.extname(full).toLowerCase().replace('.', '');
      const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[ext] || 'application/octet-stream';
      return { dataUrl: `data:${mime};base64,${fs.readFileSync(full).toString('base64')}` };
    } catch (err) { return { error: err.message }; }
  });
  ipcMain.handle('kodex:saveExport', async (_event, { name, json } = {}) => {
    const safe = String(name || 'kurator-export').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'kurator-export';
    const inbox = appSettings.kodexInboxPath && usableDirectory(appSettings.kodexInboxPath) ? appSettings.kodexInboxPath : app.getPath('documents');
    const res = await dialog.showSaveDialog(mainWindow, { title: 'Save Kurator package for Kodex', defaultPath: path.join(inbox, `${safe}.json`), filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (res.canceled || !res.filePath) return { ok: false };
    try { fs.writeFileSync(res.filePath, String(json || ''), 'utf8'); return { ok: true, path: res.filePath }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  // Remember the workspace folder Kodex reports (its discovery file is gone while Kodex is closed).
  const rememberKodexDir = (dir) => {
    if (!dir || typeof dir !== 'string' || dir === appSettings.kodexWorkspaceDir) return;
    appSettings.kodexWorkspaceDir = dir;
    try { saveSettings(DATA_DIR, appSettings); } catch { /* not critical */ }
  };
  ipcMain.handle('kodex:status', async () => {
    const p = await kodexBridge.probe('kodex');
    if (p.running && p.context) rememberKodexDir(p.context.workspaceDir);
    return { running: p.running, context: p.context || null };
  });
  ipcMain.handle('kodex:pages', async (_event, { q, type, limit } = {}) => {
    const r = await kodexBridge.kodexPages({ q, type, limit, knownDir: appSettings.kodexWorkspaceDir || '' });
    if (r && r.source === 'live') rememberKodexDir(r.workspaceDir);
    return r;
  });
  // Open a page in Kodex. Running: live API (found / not found). Closed: the protocol link starts Kodex and opens it.
  ipcMain.handle('kodex:openPage', async (_event, { kodexId, kuratorId, workspace, focus, viaLink } = {}) => {
    if (!viaLink) {
      const r = await kodexBridge.kodexOpen({ kodexId, kuratorId });
      if (!r.notRunning) return r;
    }
    if (!kodexId) return { ok: false, notRunning: true, error: 'Kodex is not running.' };
    const url = `astratera-lore://open/${encodeURIComponent(workspace || 'workspace')}/${encodeURIComponent(kodexId)}?tab=new${focus === false ? '&focus=0' : ''}`;
    try { await shell.openExternal(url); return { ok: true, launched: true }; }
    catch (err) { return { ok: false, error: `Kodex could not be opened (${err.message}). Is it installed and has it been started once?` }; }
  });
  ipcMain.handle('kodex:pushStatus', (_event, id) => kodexBridge.kodexImportStatus(id));
  ipcMain.handle('kodex:push', (_event, pkg) => kodexBridge.pushToKodex(pkg));
  ipcMain.handle('kodex:openLink', async (_event, url) => {
    const u = String(url || '');
    if (!/^astratera-lore:\/\//i.test(u)) return { ok: false, error: 'Not a Kodex link.' };
    try { await shell.openExternal(u); return { ok: true }; } catch (err) { return { ok: false, error: `Kodex could not be opened (${err.message}). Is it installed and has it been started once?` }; }
  });
  ipcMain.handle('kodex:importFinished', (_event, { importId, report } = {}) => {
    if (kodexApi && importId) kodexApi.setStatus(importId, { status: report && report.cancelled ? 'cancelled' : 'applied', report: report || null });
    return true;
  });
  ipcMain.handle('kodex:refreshContext', () => { if (kodexApi) kodexApi.refresh(); return true; });
  kodexBridge.startApiServer({
    version: app.getVersion(),
    getContext: kodexContext,
    onImport: ({ importId, pkg }) => { rememberImages(pkg); deliverToRenderer({ source: 'push', importId, pkg, name: 'Pushed from Kodex' }); },
    onOpen: (body) => {
      if (!body || !body.kuratorId || !campaign || !campaign.entities[body.kuratorId]) return false;
      deliverToRenderer({ source: 'open', entityId: body.kuratorId });
      return true;
    }
  }).then((api) => { kodexApi = api; }).catch((err) => diagnostics.log('kodex-api-failed', { err }));
  app.on('will-quit', () => { if (kodexApi) kodexApi.close(); });
  let lastInboxKeys = '';
  setInterval(() => {
    try { const ep = kodexBridge.readEndpoint('kodex'); if (ep && ep.context) rememberKodexDir(ep.context.workspaceDir); } catch { /* ignore */ }
    try {
      const seen = new Set(appSettings.kodexInboxSeen || []);
      const items = kodexBridge.scanInbox(appSettings.kodexInboxPath).filter((x) => !seen.has(x.key));
      const keys = items.map((x) => x.key).join('|');
      if (keys !== lastInboxKeys) {
        lastInboxKeys = keys;
        if (kodexRendererReady && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('kodex:inbox', items.map((x) => ({ name: x.name, key: x.key, mtime: x.mtime })));
      }
    } catch { /* inbox folder unreachable: try again next tick */ }
  }, 4000).unref();

  // --- App settings (Notion path, Director-tool paths) ------------------
  ipcMain.handle('settings:get', () => appSettings);

  ipcMain.handle('settings:save', (_event, updated) => {
    appSettings = Object.assign({}, appSettings, updated);
    saveSettings(DATA_DIR, appSettings);
    return appSettings;
  });

  ipcMain.handle('settings:pickFolder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  // --- Director-tool integration ------------------------------------
  // Browsing reads directly off disk from the configured session-prep
  // root — sessions/scenes are folders, layouts are the .json files
  // inside a scene's own "layouts" folder. Matches exactly how the
  // Director tool itself organizes them (root/session/scene/layouts/*.json).
  function listSubdirectories(dirPath) {
    if (!dirPath || !fs.existsSync(dirPath)) return [];
    try {
      return fs.readdirSync(dirPath, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();
    } catch {
      return [];
    }
  }

  ipcMain.handle('director:listSessions', () => listSubdirectories(appSettings.directorPrepRootPath));

  ipcMain.handle('director:listScenes', (_event, session) =>
    listSubdirectories(path.join(appSettings.directorPrepRootPath, session)));

  ipcMain.handle('director:listLayouts', (_event, { session, scene }) => {
    const layoutsDir = path.join(appSettings.directorPrepRootPath, session, scene, 'layouts');
    if (!fs.existsSync(layoutsDir)) return [];
    try {
      return fs.readdirSync(layoutsDir).filter((f) => f.endsWith('.json')).sort();
    } catch {
      return [];
    }
  });

  // Music and quickfire lists are read straight off disk the way the Director tool
  // builds them (see src/directorRemote.js).
  ipcMain.handle('director:listAllScenes', () => directorRemote.listAllScenes(appSettings.directorPrepRootPath));
  ipcMain.handle('director:listMusic', (_event, { session, scene }) =>
    directorRemote.listMusic({ prepRoot: appSettings.directorPrepRootPath, appFolder: appSettings.directorAppFolderPath, session, scene }));
  ipcMain.handle('director:listQuickfire', (_event, { session, scene }) =>
    directorRemote.listQuickfire({ prepRoot: appSettings.directorPrepRootPath, session, scene }));

  const dirOpts = () => ({ prepRoot: appSettings.directorPrepRootPath, appFolder: appSettings.directorAppFolderPath });
  ipcMain.handle('director:listGenres', () => directorRemote.listGenres(dirOpts()));
  ipcMain.handle('director:listGenreTracks', (_e, genre) => directorRemote.listGenreTracks(Object.assign(dirOpts(), { genre })));
  ipcMain.handle('director:listPlaylists', () => directorRemote.listPlaylists(dirOpts()));
  ipcMain.handle('director:listPlaylistTracks', (_e, item) => directorRemote.listPlaylistTracks(Object.assign(dirOpts(), item || {})));
  ipcMain.handle('director:listSfxCategories', () => directorRemote.listSfxCategories(dirOpts()));
  ipcMain.handle('director:listSfxFiles', (_e, category) => directorRemote.listSfxFiles(Object.assign(dirOpts(), { category })));

  // Writes the command the Director tool polls for (director_remote_command.json),
  // atomically, at least ~1 s after the previous one. `cmd` may carry session,
  // scene, layout, music, quickfire, quickfire_fire.
  ipcMain.handle('director:listSceneSfx', (_e, { session, scene }) => directorRemote.listSceneSfx(Object.assign(dirOpts(), { session, scene })));
  ipcMain.handle('director:sendCommand', (_event, cmd) => {
    const c = Object.assign({}, cmd);
    if (typeof c.playlist === 'string') c.playlist = directorRemote.resolvePlaylist(appSettings.directorPrepRootPath, c.playlist);
    return directorRemote.sendCommand(appSettings.directorAppFolderPath, c);
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  flushCurrentCampaign();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  flushCurrentCampaign();
});
