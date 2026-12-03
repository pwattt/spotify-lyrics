const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lyricsApi', {
  // lyrics window
  onMedia: cb => ipcRenderer.on('media', (_e, d) => cb(d)),
  onLyrics: cb => ipcRenderer.on('lyrics', (_e, d) => cb(d)),
  onLock: cb => ipcRenderer.on('lock', (_e, d) => cb(d)),
  onToggleBars: cb => ipcRenderer.on('toggle-bars', () => cb()),
  close: () => ipcRenderer.send('close'),
  dlog: msg => ipcRenderer.send('dlog', msg),
  translate: (texts, to) => ipcRenderer.invoke('translate', texts, to),
  lock: () => ipcRenderer.send('lock'),
  setLock: on => ipcRenderer.send('set-lock', on),
  getLock: () => ipcRenderer.invoke('get-lock'),
  getStartup: () => ipcRenderer.invoke('get-startup'),
  setStartup: on => ipcRenderer.send('set-startup', on),
  openSettings: () => ipcRenderer.send('open-settings'),
  closeSettings: () => ipcRenderer.send('close-settings'),
  setPreviewDemo: on => ipcRenderer.send('preview-demo', on),
  onEditing: cb => ipcRenderer.on('editing', (_e, d) => cb(d)),
  onShown: cb => ipcRenderer.on('shown', () => cb()),
  setAutoContrast: on => ipcRenderer.send('auto-contrast', on),
  onBgBrightness: cb => ipcRenderer.on('bg-brightness', (_e, v) => cb(v)),

  // layout presets
  presetsList: () => ipcRenderer.invoke('presets-list'),
  presetSave: (name, look) => ipcRenderer.send('preset-save', name, look),
  presetLoad: name => ipcRenderer.send('preset-load', name),
  presetDelete: name => ipcRenderer.send('preset-delete', name),
  setStartupPreset: name => ipcRenderer.send('preset-startup', name),
  onPresetsChanged: cb => ipcRenderer.on('presets-changed', () => cb()),
  onApplySettings: cb => ipcRenderer.on('apply-settings', (_e, d) => cb(d)),

  // cat button
  onBubbleState: cb => ipcRenderer.on('bubble-state', (_e, d) => cb(d)),
  bubbleDragStart: () => ipcRenderer.send('bubble-drag-start'),
  bubbleDragMove: (dx, dy) => ipcRenderer.send('bubble-drag-move', dx, dy),
  bubbleDragEnd: () => ipcRenderer.send('bubble-drag-end'),
  bubbleToggle: () => ipcRenderer.send('bubble-toggle'),
  bubbleMenu: () => ipcRenderer.send('bubble-menu'),
  bubbleHit: over => ipcRenderer.send('bubble-hit', over),
  mediaCmd: cmd => ipcRenderer.send('media-cmd', cmd),

  // visualizer
  vizSettings: v => ipcRenderer.send('viz-settings', v),
  onVizSettings: cb => ipcRenderer.on('viz-settings', (_e, d) => cb(d)),
  vizData: arr => ipcRenderer.send('viz-data', arr),
  onVizData: cb => ipcRenderer.on('viz-data', (_e, d) => cb(d)),
});
