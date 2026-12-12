// Electron entry: opens the game in its own window and serves the built files
// over a private app:// protocol so asset loading works exactly like on the web.
const { app, BrowserWindow, protocol, net, ipcMain, Menu } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

const DIST = path.join(__dirname, '..', 'dist');
let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1600, height: 900, minWidth: 1024, minHeight: 600,
    backgroundColor: '#0d0b09', show: false, title: 'Junk Mountain',
    icon: path.join(DIST, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    },
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.loadURL('app://game/index.html');
  // Developer smoke test: JM_SMOKE=out.png captures the window after loading, then quits.
  if (process.env.JM_SMOKE) {
    win.webContents.on('console-message', (_e, level, msg) => console.log('[page]', msg));
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(process.env.JM_SMOKE, img.toPNG());
      app.quit();
    }, +(process.env.JM_SMOKE_WAIT || 30000)));
  }
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
  });
}

app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('force_high_performance_gpu');

// ---------- self-updating ----------
// Checks the GitHub releases page on start-up (and every 30 minutes), downloads a
// newer version in the background and tells the game, which offers "Restart to update".
let updateStatus = { state: 'idle' };
function sendUpdate(s) { updateStatus = s; if (win && !win.isDestroyed()) win.webContents.send('update-status', s); }
function startUpdater() {
  if (!app.isPackaged) return;
  let autoUpdater;
  try { ({ autoUpdater } = require('electron-updater')); } catch { return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => sendUpdate({ state: 'checking' }));
  autoUpdater.on('update-available', info => sendUpdate({ state: 'downloading', version: info.version, percent: 0 }));
  autoUpdater.on('update-not-available', () => sendUpdate({ state: 'latest' }));
  autoUpdater.on('download-progress', p => sendUpdate({ state: 'downloading', version: updateStatus.version, percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', info => sendUpdate({ state: 'ready', version: info.version }));
  autoUpdater.on('error', e => sendUpdate({ state: 'error', message: String(e && e.message || e).slice(0, 200) }));
  ipcMain.on('install-update', () => { if (updateStatus.state === 'ready') autoUpdater.quitAndInstall(true, true); });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 4000);
  setInterval(() => { if (updateStatus.state !== 'ready' && updateStatus.state !== 'downloading') check(); }, 30 * 60 * 1000);
}

app.whenReady().then(() => {
  protocol.handle('app', req => {
    const { pathname } = new URL(req.url);
    const file = path.normalize(path.join(DIST, decodeURIComponent(pathname)));
    if (!file.startsWith(DIST)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
  ipcMain.on('quit', () => app.quit());
  ipcMain.on('fullscreen', (_e, on) => win && win.setFullScreen(!!on));
  ipcMain.handle('app-info', () => ({ version: app.getVersion(), update: updateStatus }));
  createWindow();
  startUpdater();
});
app.on('window-all-closed', () => app.quit());
