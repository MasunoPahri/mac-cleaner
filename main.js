'use strict';
const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { fileURLToPath } = require('url');
const { createScanner } = require('./lib/scanner');

const INDEX = path.join(__dirname, 'src', 'index.html');
let win = null;
let scanner = null;
let busy = false;

function exec(cmd, timeout = 120000) {
  return new Promise((resolve) => {
    execFile('/bin/bash', ['-c', cmd], {
      timeout,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, HOME: os.homedir() }
    }, (err, stdout, stderr) => {
      resolve({ stdout: stdout || '', stderr: stderr || (err && !err.code ? String(err.message) : ''), code: err ? (typeof err.code === 'number' ? err.code : -1) : 0 });
    });
  });
}

function getScanner() {
  if (!scanner) scanner = createScanner({ exec, trash: (p) => shell.trashItem(p), home: os.homedir() });
  return scanner;
}

// Only accept IPC from our own page, in the top frame.
function trusted(event) {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame || !win || event.sender !== win.webContents) return false;
  try { return fileURLToPath(frame.url) === INDEX; } catch { return false; }
}

function guard(fn) {
  return async (event, ...args) => {
    if (!trusted(event)) throw new Error('Untrusted sender');
    return fn(event, ...args);
  };
}

function createWindow() {
  win = new BrowserWindow({
    width: 880,
    height: 680,
    minWidth: 720,
    minHeight: 560,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#0f1115',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false
    }
  });

  // No navigation away from the app, no new windows, no remote content.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

  win.once('ready-to-show', () => win.show());
  win.loadFile(INDEX);
}

ipcMain.handle('system', guard(() => getScanner().system()));

ipcMain.handle('scan', guard(async (event) => {
  if (busy) throw new Error('Busy');
  busy = true;
  try {
    return await getScanner().scan((p) => { if (!event.sender.isDestroyed()) event.sender.send('progress', { phase: 'scan', ...p }); });
  } finally { busy = false; }
}));

ipcMain.handle('clean', guard(async (event, ids) => {
  if (busy) throw new Error('Busy');
  if (!Array.isArray(ids) || ids.length > 500 || !ids.every((i) => typeof i === 'string' && i.length < 2048)) throw new Error('Bad request');
  busy = true;
  try {
    return await getScanner().clean(ids, (p) => { if (!event.sender.isDestroyed()) event.sender.send('progress', { phase: 'clean', ...p }); });
  } finally { busy = false; }
}));

ipcMain.handle('open-full-disk-access', guard(() =>
  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles')));

app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (e) => e.preventDefault());
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    if (process.platform !== 'darwin') {
      dialog.showErrorBox('Mac Cleaner', 'This app only runs on macOS.');
      app.quit();
      return;
    }
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
  app.on('window-all-closed', () => app.quit());
}
