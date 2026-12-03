const { app, BrowserWindow, ipcMain, screen, globalShortcut, Menu, Tray, nativeImage, session, desktopCapturer } = require('electron');
const { execFile } = require('child_process');
const IS_MAC = process.platform === 'darwin';
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const readline = require('readline');
const { findLyrics } = require('./lyrics');

// Same data folder for the folder version and the installed app, so settings, presets and
// saved lyrics carry over (the installed app would otherwise use "%APPDATA%\Spotify Lyrics").
app.setPath('userData', path.join(app.getPath('appData'), 'spotify-lyrics-overlay'));

// ---------- debug log (off) ----------
// Set DEBUG = true to write what happens to debug.log in the app folder (used to find the
// "lyrics stuck on the old song" bug). Off normally; an old debug.log is deleted on start.
const DEBUG = false;
const LOG = path.join(__dirname, 'debug.log');
if (!DEBUG) { try { fs.unlinkSync(LOG); } catch {} }
function dlog(...parts) {
  if (!DEBUG) return;
  try { fs.appendFileSync(LOG, new Date().toTimeString().slice(0, 8) + '.' + String(Date.now() % 1000).padStart(3, '0') + ' ' + parts.join(' ') + '\n'); } catch {}
}
dlog('==== app start ====');
const { translateLines } = require('./translate');

let win = null;      // the lyrics window
let bubble = null;   // the round cat button
let bars = null;     // the visualizer bars window
let watcher = null;
let quitting = false;
let locked = false;

const lyricsCache = new Map();   // this session

// ---------- lyrics saved on the PC, so songs you've played load instantly (even offline) ----------
let diskCache = null, diskSaveTimer = null;
const diskCachePath = () => path.join(app.getPath('userData'), 'lyrics-cache.json');
function readDiskCache() {
  if (!diskCache) { try { diskCache = JSON.parse(fs.readFileSync(diskCachePath(), 'utf8')); } catch { diskCache = {}; } }
  return diskCache;
}
function getSavedLyrics(ck) {
  const v = readDiskCache()[ck];
  if (!v) return null;
  // "not found" answers expire after 3 days, in case someone uploads the lyrics later
  if ((v.status === 'none' || v.status === 'mismatch') && Date.now() - v.at > 3 * 24 * 3600e3) return null;
  return v;
}
function saveLyrics(ck, result) {
  const c = readDiskCache();
  c[ck] = { ...result, at: Date.now() };
  const keys = Object.keys(c);
  if (keys.length > 500) {          // keep the 500 most recent songs
    keys.sort((a, b) => c[a].at - c[b].at).slice(0, keys.length - 500).forEach(k => delete c[k]);
  }
  clearTimeout(diskSaveTimer);
  diskSaveTimer = setTimeout(() => { try { fs.writeFileSync(diskCachePath(), JSON.stringify(c)); } catch {} }, 1000);
}
const state = { key: null, anchorPos: 0, anchorAt: 0, playing: false, lastRawPos: null, lastRawUpd: null };

// ---------- small saved config (bubble position) ----------
const configPath = () => path.join(app.getPath('userData'), 'config.json');
function loadConfig() { try { return JSON.parse(fs.readFileSync(configPath(), 'utf8')); } catch { return {}; } }
function saveConfig(patch) {
  try { fs.writeFileSync(configPath(), JSON.stringify({ ...loadConfig(), ...patch })); } catch {}
}

// ---------- windows ----------
function createWindow() {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const width = 640, height = 200;
  win = new BrowserWindow({
    width, height,
    x: Math.round((area.width - width) / 2),
    y: area.height - height - 30,
    frame: false,
    transparent: true,
    resizable: true,
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    title: 'Lyrics',
    icon: path.join(__dirname, 'cat.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,   // keep up to date while hidden, so showing again is instant
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  if (IS_MAC) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.loadFile('index.html');
  // open with the chosen layout preset (if any), once everything has loaded
  win.webContents.once('did-finish-load', () => {
    if (loadConfig().locked) setLock(true);
    const name = loadConfig().startupPreset;
    if (name && getPresets()[name]) setTimeout(() => loadPreset(name), 300);
  });
  win.on('show', sendBubbleState);
  win.on('close', e => { if (!quitting) { e.preventDefault(); hideLyrics(); } });
  win.on('hide', sendBubbleState);
}

const BUBBLE = 150;   // window width; the cat is 66px, centered in the top square, spikes go around it
// The window is a little taller than wide when needed, to fit the ⏮ ⏯ ⏭ buttons under the cat.
// The cat's center is always (width/2, width/2) inside the window.
const bubbleDims = S => ({ w: S, h: Math.max(S, Math.round(S / 2 + 72)) });
function createBubble() {
  const wa = screen.getPrimaryDisplay().workArea;
  const cfg = loadConfig();
  let saved = cfg.bubble;
  if (saved && !cfg.bubbleV2) saved = { x: saved.x - 37, y: saved.y - 37 };   // old, smaller window
  if (cfg.bubbleCenter) saved = { x: cfg.bubbleCenter.x - BUBBLE / 2, y: cfg.bubbleCenter.y - BUBBLE / 2 };
  let x = wa.x + wa.width - BUBBLE + 10, y = wa.y + wa.height - bubbleDims(BUBBLE).h - 80;
  // use the saved spot as long as the cat itself (its center) is on one of the screens
  if (saved && screen.getAllDisplays().some(d => {
    const a = d.bounds, cx = saved.x + BUBBLE / 2, cy = saved.y + BUBBLE / 2;
    return cx >= a.x && cy >= a.y && cx < a.x + a.width && cy < a.y + a.height;
  })) { x = saved.x; y = saved.y; }

  bubble = new BrowserWindow({
    width: BUBBLE, height: bubbleDims(BUBBLE).h, x, y,
    frame: false, transparent: true, resizable: false, hasShadow: false,
    alwaysOnTop: true, skipTaskbar: true, focusable: true, maximizable: false, fullscreenable: false,
    title: 'Lyrics button',
    icon: path.join(__dirname, 'cat.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  bubble.setAlwaysOnTop(true, 'screen-saver');
  if (IS_MAC) bubble.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  bubble.setIgnoreMouseEvents(true, { forward: true });   // clicks pass through, except on the cat
  bubble.loadFile('bubble.html');
  bubble.on('close', e => { if (!quitting) { e.preventDefault(); app.quit(); } });   // Alt+F4 on the cat = quit
  bubble.webContents.on('did-finish-load', () => {
    // Windows pushes a new window back on-screen if part of it hangs off the edge, which moved
    // the cat when it sat near an edge. Put it back on its exact saved spot (this is allowed).
    const c = loadConfig().bubbleCenter;
    if (c && !loadConfig().startupPreset) {
      const b = bubble.getBounds();
      bubble.setBounds({ x: Math.round(c.x - b.width / 2), y: Math.round(c.y - b.width / 2), width: b.width, height: b.height });
    }
    sendBubbleState();
    if (vizSettings) {
      bubble.webContents.send('viz-settings', vizSettings);
      resizeBubble(bubbleSizeFor(vizSettings));
    }
  });
}

// ---------- bars window ----------
function createBars() {
  const saved = loadConfig().barsBounds;
  const wa = screen.getPrimaryDisplay().workArea;
  let bounds = { width: 300, height: 70 };
  bounds.x = Math.round(wa.x + (wa.width - bounds.width) / 2);
  bounds.y = wa.y + wa.height - 200 - 30 - bounds.height - 10;   // just above the lyrics
  if (saved && screen.getAllDisplays().some(d => {
    const a = d.workArea;
    return saved.x >= a.x - 50 && saved.y >= a.y - 50 && saved.x < a.x + a.width - 30 && saved.y < a.y + a.height - 30;
  })) bounds = saved;

  bars = new BrowserWindow({
    ...bounds, minWidth: 60, minHeight: 20,
    frame: false, transparent: true, resizable: true, hasShadow: false,
    alwaysOnTop: true, skipTaskbar: true, show: false,
    maximizable: false, fullscreenable: false,
    title: 'Visualizer bars',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,   // keep up to date while hidden, so showing again is instant
    },
  });
  bars.setAlwaysOnTop(true, 'screen-saver');
  if (IS_MAC) bars.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  bars.loadFile('bars.html');
  bars.on('close', e => { if (!quitting) { e.preventDefault(); bars.hide(); } });
  bars.webContents.on('did-finish-load', () => {
    if (vizSettings) bars.webContents.send('viz-settings', vizSettings);
    bars.webContents.send('lock', locked);
    if (vizSettings && vizSettings.bars && !allHidden) bars.showInactive();
    if (vizSettings) setBarsHeight(vizSettings.barLen, vizSettings.barDir, vizSettings.barSpread);
  });
  let t = null;
  const remember = () => { clearTimeout(t); t = setTimeout(() => saveConfig({ barsBounds: bars.getBounds() }), 400); };
  bars.on('move', remember);
  bars.on('resize', remember);
}

function send(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}

function sendBubbleState() {
  if (alive(bubble)) {
    bubble.webContents.send('bubble-state', {
      playing: !!(state.key && state.playing),
      visible: alive(win) && win.isVisible(),
      song: !!state.key,
      allHidden,
    });
  }
}

// Clicking the cat hides/shows everything: lyrics, bars window and the spikes.
let allHidden = false;
const alive = w => !!(w && !w.isDestroyed());   // a window that still exists
// Smooth show/hide: windows fade in/out instead of popping. Before a window fades in it gets a
// "shown" message so it can jump straight to the current lyric line while still invisible.
const fades = new Map();
function fade(w, to, done) {
  clearInterval(fades.get(w));
  let o = w.getOpacity(), waitFrames = to === 1 ? 3 : 0;   // let the first fresh frame paint first
  const t = setInterval(() => {
    if (!alive(w)) return clearInterval(t);
    if (waitFrames-- > 0) return;
    o += to === 1 ? 0.2 : -0.25;
    if ((to === 1 && o >= 1) || (to === 0 && o <= 0)) {
      clearInterval(t); fades.delete(w);
      w.setOpacity(to);
      if (done) done();
    } else w.setOpacity(o);
  }, 16);
  fades.set(w, t);
}
const wname = w => (w === win ? 'lyrics' : w === bars ? 'bars' : 'other');
function fadeIn(w) {
  if (!alive(w)) return;
  dlog('fadeIn', wname(w), 'visible=' + w.isVisible(), 'opacity=' + w.getOpacity().toFixed(2));
  if (!w.isVisible()) {
    w.setOpacity(0);
    w.webContents.send('shown');
    w.showInactive();
  }
  fade(w, 1);
}
function fadeOut(w) {
  if (!alive(w) || !w.isVisible()) return;
  dlog('fadeOut', wname(w), 'opacity=' + w.getOpacity().toFixed(2));
  fade(w, 0, () => { w.hide(); w.setOpacity(1); dlog('hidden', wname(w)); sendBubbleState(); });
}
function showLyrics() {
  allHidden = false;
  shownAt = Date.now();
  fadeIn(win);
  if (vizSettings && vizSettings.bars) fadeIn(bars);
  sendBubbleState();
}
function hideAll() {
  allHidden = true;
  fadeOut(win);
  fadeOut(bars);
  sendBubbleState();
}
function hideLyrics() { fadeOut(win); }   // ✕ on the lyrics: just the lyrics
function toggleLyrics() {
  dlog('cat click: allHidden=' + allHidden, 'lyricsVisible=' + (alive(win) && win.isVisible()));
  // allHidden flips right away, so quick double-clicks work even while a fade is running
  const anyShowing = !allHidden && ((alive(win) && win.isVisible()) || (alive(bars) && bars.isVisible()));
  anyShowing ? hideAll() : showLyrics();
}

// ---------- reading Spotify through Windows media controls ----------
function startWatcher() {
  if (IS_MAC) return startMacWatcher();
  watcher = spawn('powershell.exe',
    // installed app: media.ps1 is kept outside the app.asar archive (PowerShell can't read inside it)
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'media.ps1').replace('app.asar', 'app.asar.unpacked')],
    { windowsHide: true });
  watcher.stdout.setEncoding('utf8');
  readline.createInterface({ input: watcher.stdout }).on('line', line => {
    let d;
    try { d = JSON.parse(line.replace(/^﻿/, '')); } catch { return; }
    handleMedia(d);
  });
  watcher.stderr.on('data', d => console.error('[media]', d.toString()));
  watcher.on('exit', () => { if (!quitting) setTimeout(startWatcher, 2000); });
}

// ---------- Mac: ask the Spotify app directly with AppleScript, once a second ----------
// (the first time, macOS asks "Allow Spotify Lyrics to control Spotify?" – click OK)
const MAC_SCRIPT = `
if application "Spotify" is running then
  tell application "Spotify"
    if player state is stopped then return "stopped"
    set t to current track
    return (name of t) & tab & (artist of t) & tab & (duration of t) & tab & (player position) & tab & (player state as string)
  end tell
else
  return "none"
end if`;
let macBusy = false, macTimer = null;
function pollMac() {
  if (macBusy) return;
  macBusy = true;
  execFile('osascript', ['-e', MAC_SCRIPT], { timeout: 4000 }, (err, out) => {
    macBusy = false;
    if (err) { dlog('osascript', err.message); return; }
    const parts = String(out).trim().split('\t');
    if (parts.length < 5) { handleMedia({ ok: false }); return; }
    const [title, artist, dur, pos, st] = parts;
    handleMedia({
      ok: true, title, artist,
      durationMs: Number(dur) || 0,
      positionMs: Math.round(parseFloat(String(pos).replace(',', '.')) * 1000) || 0,   // seconds → ms
      updatedMs: Date.now(),                 // AppleScript gives the position right now
      playing: st.trim() === 'playing',
    });
  });
}
function startMacWatcher() {
  pollMac();
  macTimer = setInterval(pollMac, 1000);
}
function macCmd(cmd) {
  const what = { playpause: 'playpause', next: 'next track', prev: 'previous track' }[cmd];
  if (!what) return;
  execFile('osascript', ['-e', `tell application "Spotify" to ${what}`], () => setTimeout(pollMac, 150));
}

// Play/pause/next/previous: sent to the PowerShell watcher (Windows) or AppleScript (Mac).
let lastMedia = null;   // the last song info sent to the lyrics window
function mediaCmd(cmd) {
  if (IS_MAC) macCmd(cmd);
  else if (watcher && watcher.stdin && watcher.stdin.writable) watcher.stdin.write(cmd + '\n');
  // Spotify's ⏮ restarts the song when you're more than 3 s in (and only goes back a song near the
  // start). Windows often doesn't report that jump, so move the lyrics back to the start ourselves.
  // If Windows does report a new position later, that takes over as usual.
  if (cmd === 'prev' && state.key && lastMedia) {
    const now = Date.now();
    if (estimate(now) > 3000) {
      state.anchorPos = 0;
      state.anchorAt = now;
      lastMedia = { ...lastMedia, anchorPos: 0, anchorAt: now };
      send('media', lastMedia);
    }
  }
}

function estimate(now) {
  return state.playing ? state.anchorPos + (now - state.anchorAt) : state.anchorPos;
}

let lastBubblePlaying = null;
function handleMedia(d) {
  const now = Date.now();
  if (!d.ok || !d.title) {
    state.key = null;
    state.playing = false;
    send('media', { active: false });
  } else {
    const key = `${d.artist}|${d.title}`;
    const rawChanged = d.positionMs !== state.lastRawPos || d.updatedMs !== state.lastRawUpd;
    // Windows says "position was X at time Y"; only trust Y if it looks sane.
    const updValid = d.updatedMs > 1e12 && now - d.updatedMs >= -5000 && now - d.updatedMs < 3600e3;
    const fresh = d.positionMs + (d.playing && updValid ? now - d.updatedMs : 0);

    const newSong = key !== state.key;
    if (newSong) {
      dlog('song', JSON.stringify(key), 'pos=' + d.positionMs, 'playing=' + d.playing);
      state.key = key;
      state.anchorPos = fresh;
      state.anchorAt = now;
    } else if (rawChanged) {
      state.anchorPos = fresh;
      state.anchorAt = now;
    } else if (d.playing !== state.playing) {
      dlog('playing ->', d.playing);
      state.anchorPos = estimate(now); // paused/resumed without a new position
      state.anchorAt = now;
    }
    state.playing = d.playing;
    state.lastRawPos = d.positionMs;
    state.lastRawUpd = d.updatedMs;

    lastMedia = {
      active: true, key,
      title: d.title, artist: d.artist, durationMs: d.durationMs,
      playing: state.playing, anchorPos: state.anchorPos, anchorAt: state.anchorAt,
    };
    send('media', lastMedia);
    // Look up lyrics only AFTER the lyrics window knows about the new song. Saved lyrics come back
    // instantly, and used to arrive before "new song" – they got thrown away and the old song's
    // lyrics stayed on screen.
    if (newSong) loadLyrics(key, d);
  }
  const playingNow = !!(state.key && state.playing);
  if (playingNow !== lastBubblePlaying) { lastBubblePlaying = playingNow; sendBubbleState(); }
}

// Find lyrics for the current song: memory → saved on disk → internet.
// If the internet fails, keep retrying (5 s, 15 s, 30 s, then every minute) while the song plays.
async function loadLyrics(key, d, attempt = 0) {
  // length too, so versions don't mix; "v2" = after the title check was added (older saved answers ignored)
  const ck = `v2|${key}|${Math.round((d.durationMs || 0) / 1000)}`;
  const hit = lyricsCache.get(ck) || getSavedLyrics(ck);
  if (hit) { lyricsCache.set(ck, hit); send('lyrics', { key, ...hit }); return; }
  if (attempt === 0) send('lyrics', { key, status: 'loading' });
  let result;
  try { result = await findLyrics(d.title, d.artist, d.durationMs); }
  catch (e) { result = { status: 'error', message: e.message }; }
  if (state.key !== key) return;                     // song changed meanwhile
  if (result.status === 'error') {
    const wait = [5, 15, 30, 60][Math.min(attempt, 3)] * 1000;
    send('lyrics', { key, status: 'error', retryIn: wait });
    setTimeout(() => { if (state.key === key) loadLyrics(key, d, attempt + 1); }, wait);
    return;
  }
  lyricsCache.set(ck, result);
  saveLyrics(ck, result);
  send('lyrics', { key, ...result });
}

// ---------- lock (click-through) ----------
function toggleLock() {
  locked = !locked;
  if (alive(win)) win.setIgnoreMouseEvents(locked, { forward: true });
  send('lock', locked);
  if (alive(bars)) {
    bars.setIgnoreMouseEvents(locked, { forward: true });
    bars.webContents.send('lock', locked);
  }
  if (alive(settingsWin)) settingsWin.webContents.send('lock', locked);   // keep the checkbox in sync
  saveConfig({ locked });                                                  // remembered after a restart
}
function setLock(on) { if (locked !== !!on) toggleLock(); }

// ---------- start with Windows ----------
// Running from the folder (not installed yet), Windows has to start electron.exe *with the app folder*,
// so that folder is passed as an argument (quoted, because "M S I" has spaces). An installed app needs no args.
const loginItem = () => ({
  path: process.execPath,
  args: app.isPackaged ? [] : [`"${path.resolve(__dirname)}"`],
});
ipcMain.handle('get-startup', () => app.getLoginItemSettings(loginItem()).openAtLogin);
ipcMain.on('set-startup', (_e, on) => app.setLoginItemSettings({ ...loginItem(), openAtLogin: !!on }));
ipcMain.on('set-lock', (_e, on) => setLock(on));
ipcMain.handle('get-lock', () => locked);

// ---------- app ----------
// Only one copy of the app at a time: launching again just shows the lyrics.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => { showLyrics(); if (bubble) bubble.show(); });
}

app.whenReady().then(() => {
  if (!gotLock) return;
  // Let the cat window listen to what the PC is playing (Windows "loopback" audio) without a picker.
  session.defaultSession.setDisplayMediaRequestHandler((_req, callback) => {
    // thumbnails aren't needed here (we only want the sound), and making them is the slow part
    desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then(sources => callback({ video: sources[0], audio: 'loopback' }))
      .catch(() => callback({}));
  });
  createWindow();
  createBubble();
  createBars();
  createTray();
  if (IS_MAC && app.dock) app.dock.hide();   // like Windows' "no taskbar icon": use the cat / menu bar icon
  startWatcher();
  globalShortcut.register('CommandOrControl+Shift+L', toggleLock);
  globalShortcut.register('CommandOrControl+Shift+H', toggleLyrics);
});

ipcMain.on('close', () => hideLyrics());   // ✕ on the lyrics window just hides it
ipcMain.on('lock', () => toggleLock());
ipcMain.on('dlog', (_e, msg) => dlog('[lyrics]', String(msg).slice(0, 400)));
ipcMain.handle('translate', (_e, texts, to) => translateLines(texts, to));

// ---------- bubble: drag, click, right-click ----------
let dragStart = null;
ipcMain.on('bubble-drag-start', () => { if (bubble) dragStart = bubble.getPosition(); });
ipcMain.on('bubble-drag-move', (_e, dx, dy) => {
  if (bubble && dragStart) bubble.setPosition(Math.round(dragStart[0] + dx), Math.round(dragStart[1] + dy));
});
ipcMain.on('bubble-drag-end', () => {
  dragStart = null;
  if (bubble) saveBubbleCenter();
});
ipcMain.on('bubble-hit', (_e, over) => {
  if (bubble) bubble.setIgnoreMouseEvents(!over, { forward: true });
});

// Make the cat window bigger/smaller (to fit the spikes), keeping the cat in the same spot.
function resizeBubble(size) {
  if (!alive(bubble)) return;
  const S = Math.round(Math.max(80, size)), d = bubbleDims(S);
  const b = bubble.getBounds();
  if (b.width === d.w && b.height === d.h) return;
  const cx = b.x + b.width / 2, cy = b.y + b.width / 2;    // keep the cat where it is
  bubble.setResizable(true);
  bubble.setBounds({ x: Math.round(cx - S / 2), y: Math.round(cy - S / 2), width: d.w, height: d.h });
  bubble.setResizable(false);
  saveBubbleCenter();
}
const bubbleSizeFor = v => (v.ring ? 2 * (37 + (v.spikeLen || 36) + 6) : 80);
function saveBubbleCenter() {
  const b = bubble.getBounds();
  saveConfig({ bubbleCenter: { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.width / 2) }, bubbleV2: true });
}

// ---------- visualizer: settings go lyrics → cat, sound levels go cat → lyrics ----------
let vizSettings = null;
ipcMain.on('viz-settings', (_e, v) => {
  vizSettings = v;
  resizeBubble(bubbleSizeFor(v));
  if (bubble && !bubble.isDestroyed()) bubble.webContents.send('viz-settings', v);
  if (bars && !bars.isDestroyed()) {
    bars.webContents.send('viz-settings', v);
    if (v.bars && !allHidden && !bars.isVisible()) bars.showInactive();
    setBarsHeight(v.barLen, v.barDir, v.barSpread);
    if (!v.bars && bars.isVisible()) bars.hide();
  }
});
// Bar length = window height (or width for left/right bars), plus a little padding.
// The edge the bars grow from stays where it is.
const isSideways = dir => dir === 'left' || dir === 'right';
// Size the bars window from the settings:
//  length = how long a bar can get (window height, or width for left/right bars)
//  spread = how much of the screen the row of bars covers (in %), kept centered
function setBarsHeight(len, dir = 'up', spread) {
  if (!bars || bars.isDestroyed() || !len) return;
  const b = bars.getBounds(), wa = screen.getDisplayMatching(b).workArea;
  const size = Math.round(len + 12);
  const nb = { ...b };
  if (isSideways(dir)) {
    nb.width = size;
    if (dir === 'left') nb.x = b.x + b.width - size;          // keep the right edge
    if (spread) {
      nb.height = Math.round(wa.height * spread / 100);
      nb.y = Math.round(b.y + b.height / 2 - nb.height / 2);
      nb.y = Math.min(Math.max(wa.y, nb.y), wa.y + wa.height - nb.height);
    }
  } else {
    nb.height = size;
    if (dir === 'up') nb.y = b.y + b.height - size;           // keep the bottom edge
    if (dir === 'center') nb.y = Math.round(b.y + (b.height - size) / 2);
    if (spread) {
      nb.width = Math.round(wa.width * spread / 100);
      nb.x = Math.round(b.x + b.width / 2 - nb.width / 2);
      nb.x = Math.min(Math.max(wa.x, nb.x), wa.x + wa.width - nb.width);
    }
  }
  if (nb.x === b.x && nb.y === b.y && nb.width === b.width && nb.height === b.height) return;
  bars.setBounds(nb);
}

ipcMain.on('viz-data', (_e, arr) => {
  if (bars && !bars.isDestroyed() && bars.isVisible()) bars.webContents.send('viz-data', arr);
});
ipcMain.on('bubble-toggle', () => toggleLyrics());
ipcMain.on('media-cmd', (_e, cmd) => { if (['playpause', 'next', 'prev'].includes(cmd)) mediaCmd(cmd); });
// The same menu for the cat (right-click) and the tray icon (right-click)
function buildMenu() {
  const visible = alive(win) && win.isVisible();
  const hasSong = !!state.key;
  return Menu.buildFromTemplate([
    { label: state.playing ? '⏸  Pause' : '▶  Play', enabled: hasSong, click: () => mediaCmd('playpause') },
    { label: '⏭  Next', enabled: hasSong, click: () => mediaCmd('next') },
    { label: '⏮  Previous', enabled: hasSong, click: () => mediaCmd('prev') },
    { type: 'separator' },
    { label: allHidden || !visible ? 'Show lyrics + visualizer' : 'Hide lyrics + visualizer', click: toggleLyrics },
    { label: 'Display settings…', click: openSettings },
    { label: 'Bars', type: 'checkbox', checked: !!(bars && bars.isVisible()), click: () => send('toggle-bars') },
    { label: 'Layouts', submenu: presetMenu() },
    { label: 'Click-through (lyrics + bars)', type: 'checkbox', checked: locked, click: toggleLock },
    { type: 'separator' },
    { label: 'Restart', click: () => { app.relaunch(); app.quit(); } },   // e.g. after an update
    { label: 'Quit', click: () => app.quit() },
  ]);
}
ipcMain.on('bubble-menu', () => buildMenu().popup({ window: bubble }));

// ---------- auto contrast: how bright is the screen behind the lyrics? ----------
// Every ~0.7 s (only while it's on and the lyrics are showing) take a tiny snapshot of the screen,
// average the brightness of the area under the lyrics window and tell the lyrics window (0 = black, 1 = white).
let autoContrastTimer = null, measuring = false;
ipcMain.on('auto-contrast', (_e, on) => {
  if (on && !autoContrastTimer) autoContrastTimer = setInterval(measureBackground, 700);
  if (!on && autoContrastTimer) { clearInterval(autoContrastTimer); autoContrastTimer = null; }
});
let shownAt = 0;   // skip measuring right after showing, so it doesn't compete with the fade-in
async function measureBackground() {
  if (measuring || !alive(win) || !win.isVisible() || allHidden || Date.now() - shownAt < 800) return;
  measuring = true;
  try {
    const wb = win.getBounds(), disp = screen.getDisplayMatching(wb);
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 200, height: 200 } });
    const src = sources.find(s => String(s.display_id) === String(disp.id)) || sources[0];
    if (!src) return;
    const img = src.thumbnail, size = img.getSize();
    if (!size.width) return;
    const sx = size.width / disp.bounds.width, sy = size.height / disp.bounds.height;
    const x0 = Math.max(0, Math.floor((wb.x - disp.bounds.x) * sx)), y0 = Math.max(0, Math.floor((wb.y - disp.bounds.y) * sy));
    const x1 = Math.min(size.width, Math.ceil((wb.x + wb.width - disp.bounds.x) * sx));
    const y1 = Math.min(size.height, Math.ceil((wb.y + wb.height - disp.bounds.y) * sy));
    const buf = img.toBitmap();   // BGRA
    let sum = 0, n = 0;
    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 2) {
        const i = (y * size.width + x) * 4;
        sum += (0.0722 * buf[i] + 0.7152 * buf[i + 1] + 0.2126 * buf[i + 2]) / 255;
        n++;
      }
    }
    if (n) send('bg-brightness', sum / n);
  } catch (e) { dlog('measure failed', e.message); }
  finally { measuring = false; }
}

// ---------- tray icon: a cat next to the clock, so the app is easy to find ----------
let tray = null;
function createTray() {
  try {
    tray = IS_MAC
      ? new Tray(nativeImage.createFromPath(path.join(__dirname, 'cat.png')).resize({ width: 18, height: 18 }))   // menu bar
      : new Tray(path.join(__dirname, 'cat.ico'));                                                                // next to the clock
    tray.setToolTip('Spotify Lyrics');
    tray.on('click', toggleLyrics);                                   // click: show/hide everything
    tray.on('right-click', () => tray.popUpContextMenu(buildMenu())); // right-click: the cat's menu
  } catch (e) { dlog('tray failed', e.message); }
}

// ---------- layout presets (where the windows are, optionally the look too) ----------
const getPresets = () => loadConfig().presets || {};
function presetsChanged() {
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('presets-changed');
}
ipcMain.handle('presets-list', () => ({
  list: Object.entries(getPresets()).map(([name, p]) => ({ name, look: !!p.look, locked: !!p.locked })),
  startup: loadConfig().startupPreset || '',
}));
ipcMain.on('preset-startup', (_e, name) => {
  saveConfig({ startupPreset: name || '' });
  presetsChanged();
});
ipcMain.on('preset-save', (_e, name, look) => {
  name = String(name || '').trim().slice(0, 40);
  if (!name) return;
  if (!alive(win) || !alive(bubble)) return;
  const bb = bubble.getBounds();
  const presets = getPresets();
  presets[name] = {
    lyrics: win.getBounds(),
    locked,
    bars: bars ? bars.getBounds() : null,
    cat: { x: Math.round(bb.x + bb.width / 2), y: Math.round(bb.y + bb.width / 2) },
    look: look || null,
  };
  saveConfig({ presets });
  presetsChanged();
});
ipcMain.on('preset-delete', (_e, name) => {
  const presets = getPresets();
  delete presets[name];
  saveConfig({ presets, ...(loadConfig().startupPreset === name ? { startupPreset: '' } : {}) });
  presetsChanged();
});
function loadPreset(name) {
  const p = getPresets()[name];
  if (!p) return;
  if (p.lyrics && alive(win)) win.setBounds(p.lyrics);
  if (p.bars && bars && !bars.isDestroyed()) {
    bars.setBounds(p.bars);
    saveConfig({ barsBounds: p.bars });
  }
  if (p.cat && alive(bubble)) {
    const b = bubble.getBounds();
    bubble.setBounds({ x: Math.round(p.cat.x - b.width / 2), y: Math.round(p.cat.y - b.width / 2), width: b.width, height: b.height });
    saveConfig({ bubbleCenter: p.cat, bubbleV2: true });
  }
  if (p.look) send('apply-settings', p.look);
  if (typeof p.locked === 'boolean') setLock(p.locked);
  showLyrics();
}
ipcMain.on('preset-load', (_e, name) => loadPreset(name));
function presetMenu() {
  const names = Object.keys(getPresets());
  if (!names.length) return [{ label: '(none yet – save one in Display settings)', enabled: false }];
  return names.map(n => ({ label: n, click: () => loadPreset(n) }));
}

// ---------- settings: its own normal window ----------
let settingsWin = null;
let previewDemo = false;   // settings preview starts on the real song
function sendEditing() { send('editing', { on: !!settingsWin, demo: previewDemo }); }
function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return; }
  const wa = screen.getPrimaryDisplay().workArea;
  const saved = loadConfig().settingsBounds;
  settingsWin = new BrowserWindow({
    width: 560, height: Math.min(760, wa.height - 40),
    ...(saved || {}),
    minWidth: 420, minHeight: 300,
    title: 'Lyrics – Display settings',
    backgroundColor: '#1b1b1b',
    icon: path.join(__dirname, 'cat.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  settingsWin.setMenuBarVisibility(false);
  settingsWin.loadFile('index.html', { query: { settings: '1' } });
  let t = null;
  const remember = () => { clearTimeout(t); t = setTimeout(() => {
    if (settingsWin && !settingsWin.isDestroyed()) saveConfig({ settingsBounds: settingsWin.getBounds() });
  }, 400); };
  settingsWin.on('move', remember);
  settingsWin.on('resize', remember);
  settingsWin.on('closed', () => { settingsWin = null; sendEditing(); });
  showLyrics();
  sendEditing();
}
ipcMain.on('open-settings', openSettings);
ipcMain.on('close-settings', () => { if (settingsWin && !settingsWin.isDestroyed()) settingsWin.close(); });
ipcMain.on('preview-demo', (_e, on) => { previewDemo = !!on; sendEditing(); });

app.on('before-quit', () => {
  quitting = true;
  if (watcher) watcher.kill();
  if (macTimer) clearInterval(macTimer);
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
