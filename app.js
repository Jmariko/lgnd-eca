/* ─────────────────────────────────────────────────────────────
   FUEL-IT ECA · app.js  v4.0
   Features: tune safety alerts, temp-corrected E%, auto fill
   detection, metric/imperial, fullscreen track mode, PWA,
   dark/light mode, QR share, vehicle profiles.
   ───────────────────────────────────────────────────────────── */
'use strict';

// ── BLE CONFIG ─────────────────────────────────────────────────
const BLE = {
  NUS_SERVICE: '6e400001-b5ba-f393-e0a9-e50e24dcca9e',
  NUS_RX:      '6e400003-b5ba-f393-e0a9-e50e24dcca9e',
};

// ── SETTINGS (persisted) ───────────────────────────────────────
let cfg = {
  alertEnabled:        true,
  alertFloor:          65,
  alertAudio:          true,
  autofillEnabled:     true,
  autofillThreshold:   5,
  metric:              false,
  darkMode:            true,
  tempCorrection:      true,
  vehicleName:         '',
  vehicleTank:         15.5,
};

function loadSettings() {
  const saved = localStorage.getItem('eca_cfg');
  if (saved) Object.assign(cfg, JSON.parse(saved));
  applySettings();
}

function saveSettings() {
  cfg.alertEnabled      = document.getElementById('alert-enabled').checked;
  cfg.alertFloor        = parseFloat(document.getElementById('alert-floor').value) || 65;
  cfg.alertAudio        = document.getElementById('alert-audio').checked;
  cfg.autofillEnabled   = document.getElementById('autofill-enabled').checked;
  cfg.autofillThreshold = parseFloat(document.getElementById('autofill-threshold').value) || 5;
  cfg.tempCorrection    = document.getElementById('temp-correction-toggle').checked;
  cfg.vehicleName       = document.getElementById('vehicle-name').value;
  cfg.vehicleTank       = parseFloat(document.getElementById('vehicle-tank').value) || 15.5;
  localStorage.setItem('eca_cfg', JSON.stringify(cfg));
  updateAlertStat();
}

function applySettings() {
  document.getElementById('alert-enabled').checked       = cfg.alertEnabled;
  document.getElementById('alert-floor').value           = cfg.alertFloor;
  document.getElementById('alert-audio').checked         = cfg.alertAudio;
  document.getElementById('autofill-enabled').checked    = cfg.autofillEnabled;
  document.getElementById('autofill-threshold').value    = cfg.autofillThreshold;
  document.getElementById('temp-correction-toggle').checked = cfg.tempCorrection;
  document.getElementById('vehicle-name').value          = cfg.vehicleName;
  document.getElementById('vehicle-tank').value          = cfg.vehicleTank;
  document.getElementById('metric-toggle').checked       = cfg.metric;
  document.getElementById('dark-mode-toggle').checked    = cfg.darkMode;
  document.getElementById('tank-size').value             = cfg.metric
    ? (cfg.vehicleTank * 3.78541).toFixed(1)
    : cfg.vehicleTank;
  applyTheme();
  applyUnits();
  updateAlertStat();
}

function syncTankSize() {
  cfg.vehicleTank = parseFloat(document.getElementById('vehicle-tank').value) || 15.5;
  document.getElementById('tank-size').value = cfg.metric
    ? (cfg.vehicleTank * 3.78541).toFixed(1)
    : cfg.vehicleTank;
  calcMix();
}

// ── STATE ──────────────────────────────────────────────────────
let state = {
  connected:       false,
  connMode:        null,      // 'ble' | 'wifi'
  device:          null,
  characteristic:  null,
  ws:              null,      // WebSocket instance (WiFi mode)
  wsReconnTimer:   null,
  ethanol:         null,     // raw E%
  ethanolCorr:     null,     // temp-corrected E%
  tempF:           null,
  tempFMin: null, tempFMax: null, tempFSum: 0, tempFCount: 0,
  snr:             null,
  sessionStart:    null,
  sampleCount:     0,
  lastSampleTime:  null,
  hzBuf:           [],
  traceData:       [],
  partialBuf:      '',
  dirty:           false,
  rafId:           null,
  autoReconnect:   true,
  // Fill detection
  fillHistory:     [],    // last 10s of {e, t} for slope detection
  fillDetected:    false, // debounce
  lastAlertE:      null,  // debounce alert
  alertActive:     false,
  // Trend delta
  lastDeltaE:      null,
  deltaVal:        null,
};

// Fill log
let fillLog = JSON.parse(localStorage.getItem('eca_filllog') || '[]');

// ── INIT ───────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
  loadSettings();
  drawGauge(null);
  drawTrace();
  calcMix();
  renderFillLog();
  startClock();
  startRenderLoop();
  // Auto-connect via WebSocket if on Safari/iOS (no Web Bluetooth)
  // or if served directly from ESP32
  if (!navigator.bluetooth || location.hostname === '192.168.4.1') {
    showBleWarning();
    setTimeout(() => connectWifi(), 800);
  }
  registerPWA();
  // Nav section switching
  showSection('dash', document.querySelector('.nav-links a.active'));
});

function showBleWarning() {
  // Safari/iOS - show WiFi instructions but don't block
  const b = document.createElement('div');
  b.className = 'demo-banner';
  b.innerHTML = 'iPhone detected - connect to <b>LGND-ECA</b> WiFi then tap <b>CONNECT SENSOR</b>';
  document.body.insertBefore(b, document.body.firstChild);
}

// ── THEME ──────────────────────────────────────────────────────
function applyTheme() {
  document.documentElement.setAttribute('data-theme', cfg.darkMode ? 'dark' : 'light');
  document.getElementById('theme-meta').content = cfg.darkMode ? '#0d0d0d' : '#f5f5f0';
  document.getElementById('theme-btn').textContent = cfg.darkMode ? '☀' : '☾';
}

function toggleTheme() {
  cfg.darkMode = !cfg.darkMode;
  document.getElementById('dark-mode-toggle').checked = cfg.darkMode;
  localStorage.setItem('eca_cfg', JSON.stringify(cfg));
  applyTheme();
}

// ── UNITS ──────────────────────────────────────────────────────
function applyUnits() {
  const m = cfg.metric;
  document.getElementById('unit-label').textContent    = m ? 'L · °C' : 'GAL · °F';
  document.getElementById('tank-label').textContent    = m ? 'TANK SIZE (L)' : 'TANK SIZE (GAL)';
  document.getElementById('drain-unit').textContent    = m ? 'L' : 'gal';
  document.getElementById('add-unit').textContent      = m ? 'L' : 'gal';
  document.getElementById('vehicle-tank-unit').textContent = m ? 'L' : 'gal';
  document.getElementById('temp-unit-lbl').textContent = m ? '°C' : '°F';
  document.getElementById('temp-unit-sym').textContent = m ? '°C' : '°F';
  const axis = m
    ? ['15','38','71','105°C']
    : ['60','100','160','220°F'];
  const axEl = document.getElementById('temp-axis');
  axEl.querySelectorAll('span').forEach((s,i) => s.textContent = axis[i]);
  // Update tank size input to match
  document.getElementById('tank-size').value = m
    ? (cfg.vehicleTank * 3.78541).toFixed(1)
    : cfg.vehicleTank;
  calcMix();
  if (state.tempF !== null) updateTempDisplay(state.tempF);
}

function toggleUnits() {
  cfg.metric = !cfg.metric;
  document.getElementById('metric-toggle').checked = cfg.metric;
  localStorage.setItem('eca_cfg', JSON.stringify(cfg));
  applyUnits();
}

// ── SECTION NAV ────────────────────────────────────────────────
function showSection(id, el) {
  // Hide settings panel unless settings clicked
  document.getElementById('section-settings').classList.toggle('hidden', id !== 'settings');
  // Show/hide main grid
  document.querySelector('.grid').classList.toggle('hidden', id === 'settings');
  document.querySelector('.hero').classList.toggle('hidden', id === 'settings');
  // Highlight nav
  document.querySelectorAll('.nav-links a').forEach(a => a.classList.remove('active'));
  if (el) el.classList.add('active');
  // Scroll to card
  if (id !== 'settings' && id !== 'dash') {
    const target = document.getElementById('section-' + id);
    if (target) setTimeout(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100);
  }
  return false;
}

// ── RENDER LOOP ────────────────────────────────────────────────
function startRenderLoop() {
  function loop() {
    if (state.dirty) {
      state.dirty = false;
      const e = cfg.tempCorrection && state.ethanolCorr !== null ? state.ethanolCorr : state.ethanol;
      drawGauge(e);
      drawTrace();
      if (state.tempF !== null) updateTempDisplay(state.tempF);
    }
    state.rafId = requestAnimationFrame(loop);
  }
  state.rafId = requestAnimationFrame(loop);
}

// ── CLOCK ──────────────────────────────────────────────────────
function startClock() {
  setInterval(() => {
    if (!state.sessionStart) return;
    const secs = Math.floor((Date.now() - state.sessionStart) / 1000);
    const h = String(Math.floor(secs / 3600)).padStart(2,'0');
    const m = String(Math.floor((secs % 3600) / 60)).padStart(2,'0');
    const s = String(secs % 60).padStart(2,'0');
    document.getElementById('session-time').textContent = `${h}:${m}:${s}`;
  }, 1000);
}

// ── BLUETOOTH ─────────────────────────────────────────────────
// ── UNIFIED CONNECT ───────────────────────────────────────────
// On 192.168.4.1 (ESP32 WiFi AP) → WebSocket mode automatically.
// Anywhere else → BLE mode (Chrome/Android).
function isWifiMode() {
  // WiFi mode if:
  // 1. Served directly from ESP32 (192.168.4.1), OR
  // 2. Safari/iOS which has no Web Bluetooth support
  if (location.hostname === '192.168.4.1') return true;
  if (!navigator.bluetooth) return true;
  return false;
}

async function toggleBluetooth() {
  if (state.connected) {
    if (state.connMode === 'wifi') disconnectWifi();
    else disconnectBluetooth();
    return;
  }
  if (isWifiMode()) connectWifi();
  else await connectBluetooth();
}

// ── WIFI / WEBSOCKET ──────────────────────────────────────────
function connectWifi() {
  setBtState('connecting');
  // Always connect to ESP32 at its fixed AP IP
  const wsHost = location.hostname === '192.168.4.1' ? location.hostname : '192.168.4.1';
  const wsUrl = 'ws://' + wsHost + ':81';
  showToast('Connecting via WiFi…', 'warn');

  state.ws = new WebSocket(wsUrl);

  state.ws.onopen = () => {
    state.connected = true;
    state.connMode  = 'wifi';
    state.sessionStart = state.sessionStart || Date.now();
    state.sampleCount  = 0;
    state.partialBuf   = '';
    setBtState('connected', 'WiFi');
    showToast('⚡ LGND ECA linked via WiFi', 'ok');
  };

  state.ws.onmessage = event => {
    state.partialBuf += event.data;
    const lines = state.partialBuf.split(/[\r\n]+/);
    state.partialBuf = lines.pop();
    for (const line of lines) {
      const t = line.trim();
      if (t) parseLine(t);
    }
  };

  state.ws.onclose = () => {
    if (!state.connected) return; // already handled
    state.connected = false;
    state.connMode  = null;
    setBtState('disconnected');
    document.getElementById('gauge-status').textContent = 'sensor offline';
    document.getElementById('signal-status').textContent = 'Signal lost';
    showToast('WiFi signal lost — reconnecting…', 'warn');
    // Reconnect loop
    clearTimeout(state.wsReconnTimer);
    let attempt = 0;
    const tryReconn = () => {
      if (state.connected) return;
      attempt++;
      if (attempt > 8) { showToast('Could not reconnect. Tap to retry.', 'err'); return; }
      state.wsReconnTimer = setTimeout(() => {
        connectWifi();
        // If still not connected after 3s, try again
        setTimeout(() => { if (!state.connected) tryReconn(); }, 3000);
      }, Math.min(1000 * attempt, 5000));
    };
    tryReconn();
  };

  state.ws.onerror = () => {
    showToast('WebSocket error — check sensor power', 'err');
  };
}

function disconnectWifi() {
  clearTimeout(state.wsReconnTimer);
  state.autoReconnect = false;
  if (state.ws) { state.ws.onclose = null; state.ws.close(); state.ws = null; }
  state.connected = false;
  state.connMode  = null;
  setBtState('disconnected');
  showToast('Disconnected.', 'warn');
  state.autoReconnect = true;
}

async function connectBluetooth() {
  if (!navigator.bluetooth) {
    showToast('Web Bluetooth not supported. Use Chrome or Edge.', 'err');
    return;
  }
  setBtState('connecting');
  try {
    // Accept board by name OR NUS service UUID.
    // Multiple name filters handle current firmware ('E85_Analyzer')
    // and future LGND-branded firmware without needing a reflash.
    state.device = await navigator.bluetooth.requestDevice({
      filters: [
        { name: 'E85_Analyzer' },
        { name: 'LGND ECA' },
        { services: [BLE.NUS_SERVICE] },
      ],
      optionalServices: [BLE.NUS_SERVICE],
    });
    state.device.addEventListener('gattserverdisconnected', onDisconnected);
    await doConnect();
  } catch (err) {
    if (err.name === 'NotFoundError') showToast('No device selected.', 'warn');
    else { showToast(`BLE error: ${err.message}`, 'err'); console.error(err); }
    setBtState('disconnected');
  }
}

async function doConnect() {
  try {
    const server = await state.device.gatt.connect();

    // Try NUS service UUID directly first (fastest path)
    let service = null;
    let characteristic = null;
    try {
      service = await server.getPrimaryService(BLE.NUS_SERVICE);
      characteristic = await service.getCharacteristic(BLE.NUS_RX);
    } catch (_) {
      // Fallback: scan all services and find first notifiable characteristic.
      // Handles ESP32 builds where the service UUID isn't exposed correctly.
      const services = await server.getPrimaryServices();
      for (const svc of services) {
        try {
          const chars = await svc.getCharacteristics();
          const notifiable = chars.find(c => c.properties.notify || c.properties.indicate);
          if (notifiable) { service = svc; characteristic = notifiable; break; }
        } catch (_) {}
      }
    }

    if (!service || !characteristic) {
      throw new Error('No compatible BLE characteristic found on device.');
    }

    state.characteristic = characteristic;
    state.characteristic.addEventListener('characteristicvaluechanged', onDataReceived);
    await state.characteristic.startNotifications();
    onConnected();
  } catch (err) {
    showToast(`Connect failed: ${err.message}`, 'err');
    setBtState('disconnected');
  }
}

function onConnected() {
  state.connected    = true;
  state.connMode     = 'ble';
  state.sessionStart = state.sessionStart || Date.now();
  state.sampleCount  = 0;
  state.partialBuf   = '';
  setBtState('connected', 'BLE');
  showToast(`⚡ ${state.device.name || 'LGND ECA'} linked via BLE`, 'ok');
}

async function onDisconnected() {
  state.connected = false;
  setBtState('disconnected');
  document.getElementById('gauge-status').textContent = 'sensor offline';
  document.getElementById('signal-status').textContent = 'Signal lost';
  if (state.autoReconnect && state.device) {
    showToast('Signal lost — reconnecting…', 'warn');
    for (let i = 1; i <= 5; i++) {
      await sleep(Math.min(1000 * i, 5000));
      if (state.connected) return;
      try { await doConnect(); return; } catch (_) {}
    }
    showToast('Could not reconnect. Tap to retry.', 'err');
  } else {
    showToast('Sensor disconnected.', 'warn');
  }
}

function disconnectBluetooth() {
  state.autoReconnect = false;
  if (state.device?.gatt.connected) state.device.gatt.disconnect();
  state.autoReconnect = true;
  state.connected = false;
  setBtState('disconnected');
  showToast('Disconnected.', 'warn');
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── DATA PARSING ───────────────────────────────────────────────
function onDataReceived(event) {
  const raw = new TextDecoder().decode(event.target.value);
  state.partialBuf += raw;
  const lines = state.partialBuf.split(/[\r\n]+/);
  state.partialBuf = lines.pop();
  for (const line of lines) {
    const t = line.trim();
    if (t) parseLine(t);
  }
}

function parseLine(line) {
  let e = null, t = null, snr = null;
  if (line.startsWith('{')) {
    try {
      const obj = JSON.parse(line);
      e   = obj.e   ?? obj.ethanol ?? obj.E   ?? null;
      t   = obj.t   ?? obj.temp   ?? obj.T   ?? obj.temperature ?? null;
      snr = obj.snr ?? obj.SNR    ?? null;
    } catch (_) {}
  }
  if (e === null) {
    const eM = line.match(/E[:\s]*([\d.]+)/i);
    const tM = line.match(/T[:\s]*([\d.]+)/i);
    const sM = line.match(/SNR[:\s]*([\d.]+)/i);
    if (eM) e   = parseFloat(eM[1]);
    if (tM) t   = parseFloat(tM[1]);
    if (sM) snr = parseFloat(sM[1]);
  }
  if (e === null) {
    const parts = line.split(/[,\s]+/);
    if (parts.length >= 1 && !isNaN(parts[0])) e = parseFloat(parts[0]);
    if (parts.length >= 2 && !isNaN(parts[1])) t = parseFloat(parts[1]);
  }
  if (e !== null && (e < 0 || e > 100)) e = null;
  if (t !== null && (t < -40 || t > 300)) t = null;
  if (e !== null || t !== null) updateSensorData(e, t, snr);
}

// ── TEMPERATURE CORRECTION ─────────────────────────────────────
// GM flex fuel sensor correction: ethanol viscosity varies with temp.
// Correction table derived from GM spec (SAE J1297):
//   At 60°F  → add ~1.5%
//   At 100°F → add ~0.5%
//   At 140°F → reference (no correction)
//   At 180°F → subtract ~0.5%
//   At 220°F → subtract ~1.0%
function tempCorrectEthanol(e, tempF) {
  if (e === null || tempF === null) return e;
  // Linear interpolation around 140°F reference point
  // Correction coefficient: approximately -0.025% per °F above 140°F
  const REF_TEMP = 140;
  const COEFF    = 0.025; // % E per °F
  const delta    = (tempF - REF_TEMP) * COEFF;
  return Math.max(0, Math.min(100, e - delta));
}

// ── AUTO FILL DETECTION ────────────────────────────────────────
function checkAutoFill(e, now) {
  if (!cfg.autofillEnabled || e === null) return;

  // Keep a rolling 10s window
  state.fillHistory.push({ e, t: now });
  const cutoff = now - 10000;
  state.fillHistory = state.fillHistory.filter(d => d.t >= cutoff);

  if (state.fillHistory.length < 4) return; // need enough points

  const oldest = state.fillHistory[0];
  const newest = state.fillHistory[state.fillHistory.length - 1];
  const rise   = newest.e - oldest.e;

  if (rise >= cfg.autofillThreshold && !state.fillDetected) {
    state.fillDetected = true;
    // Auto-log the fill
    const entry = {
      date:    new Date().toLocaleDateString('en-US', { month: '2-digit', day: '2-digit' }),
      station: 'Auto-detected fill',
      e:       e.toFixed(1),
      t:       state.tempF !== null ? state.tempF.toFixed(0) : '—',
      auto:    true,
    };
    fillLog.unshift(entry);
    if (fillLog.length > 20) fillLog.pop();
    localStorage.setItem('eca_filllog', JSON.stringify(fillLog));
    renderFillLog();
    showToast(`⛽ Fill detected! E% rising +${rise.toFixed(1)}%`, 'ok');
    // Reset debounce after 60s
    setTimeout(() => { state.fillDetected = false; }, 60000);
  }

  // Reset debounce if E% stabilises
  if (rise < 1) state.fillDetected = false;
}

// ── TUNE SAFETY ALERT ──────────────────────────────────────────
function checkAlert(e) {
  if (!cfg.alertEnabled || e === null) return;

  const below = e < cfg.alertFloor;
  const bar   = document.getElementById('alert-bar');

  if (below) {
    bar.classList.remove('hidden');
    if (!state.alertActive) {
      state.alertActive = true;
      // Show overlay on first trigger (not on every sample)
      if (state.lastAlertE === null || state.lastAlertE >= cfg.alertFloor) {
        document.getElementById('alert-msg').textContent =
          `Reading ${e.toFixed(1)}% is below your ${cfg.alertFloor}% safe floor`;
        document.getElementById('alert-overlay').classList.remove('hidden');
        if (cfg.alertAudio) playBeep();
      }
    }
    state.lastAlertE = e;
  } else {
    bar.classList.add('hidden');
    state.alertActive = false;
    state.lastAlertE  = e;
  }

  // Track mode status colour
  const ts = document.getElementById('track-status');
  if (ts) {
    ts.style.color = below ? '#e84040' : '#4cca6a';
    ts.textContent = below ? `⚠ BELOW ${cfg.alertFloor}% FLOOR` : 'stream stable';
  }
}

function dismissAlert() {
  document.getElementById('alert-overlay').classList.add('hidden');
}

function updateAlertStat() {
  const el = document.getElementById('alert-stat');
  el.textContent = cfg.alertEnabled ? `${cfg.alertFloor}%` : 'OFF';
  el.style.color = cfg.alertEnabled ? '#e84040' : 'var(--muted)';
}

// ── AUDIO BEEP ─────────────────────────────────────────────────
function playBeep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.type = 'square';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.setValueAtTime(660, ctx.currentTime + 0.15);
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.3);
    gain.gain.setValueAtTime(0.3, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 0.5);
  } catch (_) {}
}

// ── SENSOR DATA UPDATE ─────────────────────────────────────────
function updateSensorData(e, t, snr) {
  const now = Date.now();

  // Hz
  if (state.lastSampleTime) {
    const dt = (now - state.lastSampleTime) / 1000;
    if (dt > 0) {
      const hz = Math.max(50, Math.min(150, 1 / dt));
      state.hzBuf.push(hz);
      if (state.hzBuf.length > 12) state.hzBuf.shift();
      const avgHz = state.hzBuf.reduce((a, b) => a + b, 0) / state.hzBuf.length;
      document.getElementById('hz-val').textContent = avgHz.toFixed(1);
      document.getElementById('hz-bar').style.width = (((avgHz - 50) / 100) * 100).toFixed(1) + '%';
      document.getElementById('track-hz').textContent = avgHz.toFixed(1) + ' Hz';
    }
  }
  state.lastSampleTime = now;
  state.sampleCount++;
  document.getElementById('sample-count').textContent = state.sampleCount.toLocaleString();

  // Ethanol + temp correction
  if (e !== null) {
    // Trend delta
    state.deltaVal = state.lastDeltaE !== null ? e - state.lastDeltaE : null;
    state.lastDeltaE = e;

    state.ethanol    = e;
    state.ethanolCorr = tempCorrectEthanol(e, t ?? state.tempF);

    const displayE = cfg.tempCorrection && state.ethanolCorr !== null ? state.ethanolCorr : e;
    document.getElementById('live-pct').textContent = displayE.toFixed(1) + '%';
    document.getElementById('current-e').value = Math.round(displayE);
    document.getElementById('track-e').textContent = displayE.toFixed(1);
    calcMix();
    checkAlert(displayE);
    checkAutoFill(e, now);

    // Delta badge
    if (state.deltaVal !== null) {
      const db = document.getElementById('delta-badge');
      const sign = state.deltaVal >= 0 ? '▲' : '▼';
      const col  = state.deltaVal >= 0 ? '#4cca6a' : '#e87c1e';
      db.textContent = `${sign} ${Math.abs(state.deltaVal).toFixed(2)}%`;
      db.style.color = col;
    }
  }

  // Temperature
  if (t !== null) {
    state.tempF = t;
    if (state.tempFMin === null || t < state.tempFMin) state.tempFMin = t;
    if (state.tempFMax === null || t > state.tempFMax) state.tempFMax = t;
    state.tempFSum += t; state.tempFCount++;
    // Track mode
    const tt = document.getElementById('track-temp');
    if (tt) tt.textContent = cfg.metric ? ((t-32)*5/9).toFixed(1)+' °C' : t.toFixed(1)+' °F';
  }

  // SNR
  if (snr !== null) {
    state.snr = snr;
    const snrEl = document.getElementById('snr-val');
    snrEl.textContent = `SNR ${snr.toFixed(0)} dB`;
    snrEl.className   = 'snr-badge' + (snr >= 25 ? '' : snr >= 15 ? ' snr-warn' : ' snr-bad');
  }

  // Trace
  const displayE2 = cfg.tempCorrection && state.ethanolCorr !== null ? state.ethanolCorr : (e ?? state.ethanol ?? 0);
  state.traceData.push({ e: displayE2, t: now });
  const cutoff = now - 60000;
  while (state.traceData.length > 0 && state.traceData[0].t < cutoff) state.traceData.shift();

  // Signal status
  if (e !== null) {
    const lock = state.snr === null ? 'Stream active'
               : state.snr >= 25   ? 'Stable lock'
               :                     'Weak signal';
    document.getElementById('signal-status').textContent = lock;
  }

  state.dirty = true;
}

// ── GAUGE ──────────────────────────────────────────────────────
function drawGauge(value) {
  const arc      = document.getElementById('gauge-arc');
  const num      = document.getElementById('gauge-num');
  const status   = document.getElementById('gauge-status');
  const rangeLbl = document.getElementById('range-label');
  const corrEl   = document.getElementById('gauge-corrected');
  const floorArc = document.getElementById('gauge-floor');

  const totalLen = Math.PI * 120 * (220 / 180);
  const arcLen   = 2 * Math.PI * 120;

  // Draw safe floor marker
  if (cfg.alertEnabled) {
    const fp = Math.max(0, Math.min(100, cfg.alertFloor)) / 100;
    floorArc.setAttribute('stroke-dasharray', `${fp * totalLen} ${arcLen}`);
  } else {
    floorArc.setAttribute('stroke-dasharray', `0 ${arcLen}`);
  }

  if (value === null) {
    arc.setAttribute('stroke-dasharray', `0 ${arcLen}`);
    num.textContent = '—';
    status.textContent = 'waiting for sensor';
    corrEl.textContent = '';
    return;
  }

  const pct = Math.max(0, Math.min(100, value)) / 100;
  arc.setAttribute('stroke-dasharray', `${pct * totalLen} ${arcLen}`);

  let color, rangeText, activeId;
  if (value < 10)       { color = '#888';    rangeText = 'E0 Range';   activeId = 'badge-e0'; }
  else if (value < 20)  { color = '#4cca6a'; rangeText = 'E10 Range';  activeId = 'badge-e10'; }
  else if (value < 40)  { color = '#d4b800'; rangeText = 'Mid Blend';  activeId = 'badge-mid'; }
  else if (value < 70)  { color = '#d4b800'; rangeText = 'Flex Range'; activeId = 'badge-flex'; }
  else                  { color = '#8b45e8'; rangeText = 'E85 Range';  activeId = 'badge-e85'; }

  // Turn red if below alert floor
  if (cfg.alertEnabled && value < cfg.alertFloor) color = '#e84040';

  arc.setAttribute('stroke', color);
  num.textContent = value.toFixed(1);
  num.setAttribute('fill', color);
  status.textContent = 'stream stable';
  rangeLbl.textContent = rangeText;
  rangeLbl.style.color = color;

  // Show raw vs corrected
  if (cfg.tempCorrection && state.ethanol !== null && state.ethanolCorr !== null
      && Math.abs(state.ethanol - state.ethanolCorr) > 0.1) {
    corrEl.textContent = `RAW ${state.ethanol.toFixed(1)}%`;
    corrEl.setAttribute('fill', '#555');
  } else {
    corrEl.textContent = '';
  }

  ['badge-e0','badge-e10','badge-mid','badge-flex','badge-e85'].forEach(id => {
    document.getElementById(id).classList.toggle('active', id === activeId);
  });
}

// ── TEMPERATURE DISPLAY ───────────────────────────────────────
function updateTempDisplay(f) {
  const c = (f - 32) * 5 / 9;

  if (cfg.metric) {
    document.getElementById('temp-primary').textContent   = c.toFixed(1);
    document.getElementById('temp-secondary').textContent = `${f.toFixed(1)} °F · live`;
  } else {
    document.getElementById('temp-primary').textContent   = f.toFixed(1);
    document.getElementById('temp-secondary').textContent = `${c.toFixed(1)} °C · live`;
  }

  // Min/max/avg always in selected unit
  const toDisplay = v => cfg.metric ? ((v-32)*5/9).toFixed(1) : v.toFixed(1);
  if (state.tempFMin !== null) document.getElementById('temp-min').textContent = toDisplay(state.tempFMin);
  if (state.tempFMax !== null) document.getElementById('temp-max').textContent = toDisplay(state.tempFMax);
  if (state.tempFCount > 0)   document.getElementById('temp-avg').textContent = toDisplay(state.tempFSum / state.tempFCount);

  // Bar — always in F internally
  const lo = 60, hi = 220;
  const pct = Math.max(0, Math.min(1, (f - lo) / (hi - lo))) * 100;
  document.getElementById('temp-bar').style.width = pct + '%';

  const el = document.getElementById('temp-primary');
  const val = cfg.metric ? c : f;
  const warm = cfg.metric ? [27, 54] : [80, 130];
  if (val < warm[0])      el.style.color = '#4cca6a';
  else if (val < warm[1]) el.style.color = '#d4b800';
  else                    el.style.color = '#e84040';
}

// ── SIGNAL TRACE ──────────────────────────────────────────────
function drawTrace() {
  const canvas = document.getElementById('trace-canvas');
  const ctx    = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const ML = 28, CW = W - ML;

  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = 'var(--trace-bg, #0a0800)';
  ctx.fillRect(0, 0, W, H);

  ctx.font = '9px "Share Tech Mono", monospace';
  ctx.textAlign = 'right';
  [[100, 0], [50, 0.5], [0, 1]].forEach(([label, frac]) => {
    const y = frac * H;
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(ML, y); ctx.lineTo(W, y); ctx.stroke();
    ctx.fillStyle = '#555';
    ctx.fillText(label + '%', ML - 3, y + 3);
  });

  // Alert floor line
  if (cfg.alertEnabled) {
    const fy = H - (cfg.alertFloor / 100) * H;
    ctx.strokeStyle = 'rgba(232,64,64,0.4)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(ML, fy); ctx.lineTo(W, fy); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(232,64,64,0.7)';
    ctx.fillText(`${cfg.alertFloor}%`, ML - 3, fy + 3);
  }

  if (state.traceData.length < 2) {
    ctx.strokeStyle = 'rgba(232,124,30,0.15)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 6]);
    ctx.beginPath(); ctx.moveTo(ML, H/2); ctx.lineTo(W, H/2); ctx.stroke();
    ctx.setLineDash([]);
    return;
  }

  const now = Date.now(), cutoff = now - 60000;
  const data = state.traceData;
  const xOf = pt => ML + ((pt.t - cutoff) / 60000) * CW;
  const yOf = pt => H - (Math.max(0, Math.min(100, pt.e)) / 100) * H;

  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0,    'rgba(120,50,220,0.65)');
  grad.addColorStop(0.45, 'rgba(80,20,160,0.35)');
  grad.addColorStop(1,    'rgba(20,5,60,0)');

  ctx.beginPath();
  data.forEach((pt, i) => i === 0 ? ctx.moveTo(xOf(pt), yOf(pt)) : ctx.lineTo(xOf(pt), yOf(pt)));
  ctx.lineTo(xOf(data[data.length-1]), H);
  ctx.lineTo(xOf(data[0]), H);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  ctx.strokeStyle = '#8b45e8';
  ctx.lineWidth = 2;
  ctx.setLineDash([]);
  data.forEach((pt, i) => i === 0 ? ctx.moveTo(xOf(pt), yOf(pt)) : ctx.lineTo(xOf(pt), yOf(pt)));
  ctx.stroke();

  const last = data[data.length-1];
  ctx.beginPath();
  ctx.arc(xOf(last), yOf(last), 4, 0, Math.PI*2);
  ctx.fillStyle = cfg.alertEnabled && last.e < cfg.alertFloor ? '#e84040' : '#8b45e8';
  ctx.fill();
}

// ── MIX CALCULATOR ────────────────────────────────────────────
function calcMix() {
  let tankRaw = parseFloat(document.getElementById('tank-size').value) || 0;
  // Convert L → gal for calculation if metric
  const tank     = cfg.metric ? tankRaw / 3.78541 : tankRaw;
  const currentE = parseFloat(document.getElementById('current-e').value)  / 100 || 0;
  const targetE  = parseFloat(document.getElementById('target-e').value)   / 100 || 0;
  const pumpE    = parseFloat(document.getElementById('pump-e').value)     / 100 || 0;

  let drain = 0, addAmt = 0;
  const denom = pumpE - targetE;
  if (Math.abs(denom) > 0.001) {
    const rawAdd = tank * (targetE - currentE) / denom;
    if (rawAdd >= 0) {
      addAmt = Math.min(rawAdd, tank);
    } else {
      const dd = currentE - pumpE;
      if (Math.abs(dd) > 0.001) {
        const remain = tank * (targetE - pumpE) / dd;
        drain  = Math.max(0, tank - remain);
        addAmt = drain;
      }
    }
  }

  // Convert gal → L for display if metric
  const toDisplay = v => cfg.metric ? (v * 3.78541).toFixed(2) : v.toFixed(2);
  document.getElementById('drain-gal').textContent = toDisplay(drain);
  document.getElementById('add-gal').textContent   = toDisplay(addAmt);
}

// ── FILL LOG ──────────────────────────────────────────────────
function saveLog() {
  const e = state.ethanol !== null ? state.ethanol.toFixed(1) : null;
  const t = state.tempF   !== null ? state.tempF.toFixed(0)   : null;
  if (!e) { showToast('No live reading — connect sensor first.', 'warn'); return; }

  const entry = {
    date:    new Date().toLocaleDateString('en-US', { month: '2-digit', day: '2-digit' }),
    station: prompt('Station name:', cfg.vehicleName ? `Near ${cfg.vehicleName}` : 'Unknown Station') || 'Unknown Station',
    e, t: t || '—',
  };
  fillLog.unshift(entry);
  if (fillLog.length > 20) fillLog.pop();
  localStorage.setItem('eca_filllog', JSON.stringify(fillLog));
  renderFillLog();
  showToast('Fill logged.', 'ok');
}

function renderFillLog() {
  const c = document.getElementById('fill-log');
  if (fillLog.length === 0) {
    c.innerHTML = '<div class="log-empty">No fills logged yet.<br>Connect your sensor to begin recording.</div>';
    return;
  }
  c.innerHTML = fillLog.map(entry => `
    <div class="log-entry">
      <div>
        <div class="log-date">${entry.date}${entry.auto ? ' · AUTO' : ''}</div>
        <div class="log-station">${entry.station}</div>
      </div>
      <div class="log-vals">
        <div class="log-e">${entry.e}%</div>
        <div class="log-temp">${entry.t}°F</div>
      </div>
    </div>
  `).join('');
}

// ── QR CODE ───────────────────────────────────────────────────
function showQR() {
  const modal = document.getElementById('qr-modal');
  modal.classList.remove('hidden');
  const container = document.getElementById('qr-code');
  container.innerHTML = '';
  const data = encodeURIComponent(JSON.stringify({
    v: cfg.vehicleName || 'LGND ECA',
    fills: fillLog.slice(0, 10),
    ts: new Date().toISOString(),
  }));
  const url = `https://fueliteca.app/share?d=${data}`;
  try {
    new QRCode(container, {
      text: url,
      width: 200, height: 200,
      colorDark: '#8b45e8',
      colorLight: '#000000',
      correctLevel: QRCode.CorrectLevel.M,
    });
  } catch (e) {
    container.innerHTML = '<div style="color:var(--accent);font-size:11px;padding:20px;text-align:center">QR library not available offline</div>';
  }
}

function closeQR() {
  document.getElementById('qr-modal').classList.add('hidden');
}

// ── FULLSCREEN TRACK MODE ─────────────────────────────────────
function enterTrackMode() {
  document.getElementById('track-mode').classList.remove('hidden');
  const tm = document.getElementById('track-mode');
  if (tm.requestFullscreen) tm.requestFullscreen().catch(() => {});
  // Sync current values
  const e = cfg.tempCorrection && state.ethanolCorr !== null ? state.ethanolCorr : state.ethanol;
  document.getElementById('track-e').textContent = e !== null ? e.toFixed(1) : '—';
  document.getElementById('track-temp').textContent = state.tempF !== null
    ? (cfg.metric ? ((state.tempF-32)*5/9).toFixed(1)+' °C' : state.tempF.toFixed(1)+' °F')
    : '—';
}

function exitTrackMode() {
  document.getElementById('track-mode').classList.add('hidden');
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

// ── BT UI ─────────────────────────────────────────────────────
function setBtState(s, mode) {
  const btn  = document.getElementById('bt-btn');
  const lbl  = document.getElementById('bt-label');
  const mBdg = document.getElementById('conn-mode-badge');
  btn.className = 'bt-btn ' + s;
  if (s === 'connected') {
    lbl.textContent = 'SENSOR LINKED';
    if (mBdg) { mBdg.textContent = mode || ''; mBdg.className = 'conn-badge conn-' + (mode||'').toLowerCase(); mBdg.style.display = 'inline'; }
  }
  if (s === 'disconnected') {
    lbl.textContent = !navigator.bluetooth ? 'CONNECT VIA WIFI' : 'CONNECT SENSOR';
    if (mBdg) mBdg.style.display = 'none';
  }
  if (s === 'connecting') {
    lbl.textContent = 'CONNECTING…';
    if (mBdg) mBdg.style.display = 'none';
  }
}

// ── TOAST ─────────────────────────────────────────────────────
let toastTimer = null;
function showToast(msg, type = 'ok') {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className   = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, 3500);
}

// ── PWA ───────────────────────────────────────────────────────
let deferredInstall = null;
function registerPWA() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredInstall = e;
    document.getElementById('install-banner').classList.remove('hidden');
  });
}

function installPWA() {
  if (!deferredInstall) return;
  deferredInstall.prompt();
  deferredInstall.userChoice.then(() => {
    deferredInstall = null;
    document.getElementById('install-banner').classList.add('hidden');
  });
}

// ── GLOBALS ───────────────────────────────────────────────────
window.toggleBluetooth = toggleBluetooth;
window.toggleTheme     = toggleTheme;
window.toggleUnits     = toggleUnits;
window.calcMix         = calcMix;
window.saveLog         = saveLog;
window.saveSettings    = saveSettings;
window.syncTankSize    = syncTankSize;
window.showSection     = showSection;
window.enterTrackMode  = enterTrackMode;
window.exitTrackMode   = exitTrackMode;
window.dismissAlert    = dismissAlert;
window.showQR          = showQR;
window.closeQR         = closeQR;
window.installPWA      = installPWA;
