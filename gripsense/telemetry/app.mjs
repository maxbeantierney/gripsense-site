import { SERVICE, TELEMETRY, MODE, decodeTelemetry, SampleTracker, toCsv } from './protocol.mjs';
const $ = id => document.getElementById(id);
const supported = window.isSecureContext && Boolean(navigator.bluetooth);
let device, telemetry, mode, connected = false, busy = false, tracker = new SampleTracker();
let latest = null, lastArrival = 0, history = [], malformed = 0, segment = 0;
let requested = null, confirmed = null, pending = false, modeTimer = null;
let recording = false, recordingMode = null, rows = [], exported = true;
const LIMIT = 360000;
function message(text, error = false) { $('message').textContent = text; $('message').classList.toggle('error', error); }
function fresh() { return latest && connected && performance.now() - lastArrival < 2000; }
function controls() {
  $('connect').disabled = !supported || connected || busy;
  $('disconnect').disabled = !connected || busy;
  $('normal').disabled = $('calibration').disabled = !connected || busy;
  $('record').disabled = !fresh() || busy || pending || confirmed === null || confirmed !== requested || latest.timestampMs < 5000 || recording;
  $('stop').disabled = !recording;
  $('export').disabled = !rows.length || recording;
}
function stopRecording(reason) {
  if (!recording) return;
  recording = false;
  $('record-status').textContent = `Stopped: ${reason}. ${rows.length.toLocaleString()} samples ready to download.`;
  controls();
}
function modeDisplay() {
  const name = value => value === 1 ? 'calibration passthrough' : 'normal detection';
  $('mode-status').textContent = requested === null ? 'Mode unknown. Connect to read the board.' :
    `Requested: ${name(requested)}. ${pending || confirmed === null ? 'Waiting for telemetry confirmation.' : `Telemetry: ${name(confirmed)}.`}`;
  $('normal').setAttribute('aria-pressed', String(confirmed === 0));
  $('calibration').setAttribute('aria-pressed', String(confirmed === 1));
  $('mode-warning').textContent = !connected ? 'Disconnected: the board may still be in calibration mode. Disconnecting does not restore the grip guard.' :
    confirmed === 1 ? 'Calibration active: the STATUS grip guard is bypassed. The Uno controls all movement.' :
    confirmed === 0 ? 'Normal detection confirmed. The Uno still controls all movement; this page cannot move or stop the servo.' :
    'Applied mode is not confirmed yet. The STATUS grip guard may be bypassed.';
}
function resetSegment() {
  segment++;
  tracker = new SampleTracker(); history = []; latest = null; lastArrival = 0; malformed = 0;
  confirmed = null;
}
function receive(event) {
  if (!connected) return;
  let sample;
  try { sample = decodeTelemetry(event.target.value); }
  catch (error) { malformed++; message(error.message, true); return; }
  let accepted = tracker.accept(sample);
  if (accepted.duplicate) return;
  if (accepted.discontinuity) {
    stopRecording('device timing reset; start a new run');
    resetSegment(); accepted = tracker.accept(sample);
    message('Device timing reset detected. A new dataset segment has started; reconnect if the mode request is uncertain.', true);
  }
  latest = { ...accepted, segment };
  lastArrival = performance.now();
  const applied = Number(sample.calibration);
  if (confirmed !== applied) {
    if (recording && applied !== recordingMode) stopRecording('device mode changed');
    confirmed = applied;
    modeDisplay();
  }
  if (pending && applied === requested) {
    pending = false; clearTimeout(modeTimer); modeDisplay();
    message('Requested mode confirmed by telemetry.');
  }
  history.push(latest);
  if (history.length > 2000) history.splice(0, history.length - 2000);
  if (recording && applied === recordingMode) {
    rows.push(latest);
    if (rows.length >= LIMIT) stopRecording('sample limit reached');
  }
}
function detach() {
  telemetry?.removeEventListener('characteristicvaluechanged', receive);
  telemetry = null; mode = null;
}
function disconnected() {
  connected = false; busy = false; pending = false; clearTimeout(modeTimer);
  stopRecording('Bluetooth disconnected');
  detach(); confirmed = null;
  $('connection-status').textContent = 'Disconnected. Connect again to begin a new stream segment.';
  message('Connection ended. The board keeps its requested mode. Any recorded data is still available to download.');
  modeDisplay(); controls();
}
$('connect').addEventListener('click', async () => {
  busy = true; controls();
  $('connection-status').textContent = 'Choose GripSense in the Bluetooth picker…';
  try {
    // requestDevice must run directly in the click's user activation.
    const selected = await navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }] });
    device?.removeEventListener('gattserverdisconnected', disconnected);
    device = selected;
    device.addEventListener('gattserverdisconnected', disconnected);
    $('connection-status').textContent = 'Connecting and subscribing…';
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(SERVICE);
    telemetry = await service.getCharacteristic(TELEMETRY);
    mode = await service.getCharacteristic(MODE);
    const value = await mode.readValue();
    if (value.byteLength !== 1 || value.getUint8(0) > 1) throw new Error('Unsupported mode response.');
    requested = value.getUint8(0);
    resetSegment(); connected = true;
    telemetry.addEventListener('characteristicvaluechanged', receive);
    await telemetry.startNotifications();
    if (!device.gatt.connected) throw new Error('Board disconnected while subscribing.');
    $('connection-status').textContent = `Connected to ${device.name || 'GripSense'}. Receiving telemetry.`;
    message('Connected. The board’s mode has been read without changing it.');
    modeDisplay();
  } catch (error) {
    detach(); connected = false;
    if (device?.gatt.connected) device.gatt.disconnect();
    requested = confirmed = null;
    $('connection-status').textContent = 'Disconnected.';
    message(error.name === 'NotFoundError' ? 'No device selected. Check that the board is powered, advertising, and not connected elsewhere.' : `Connection failed: ${error.message}`, true);
    modeDisplay();
  } finally { busy = false; controls(); }
});
$('disconnect').addEventListener('click', () => { device?.gatt.disconnect(); });
async function setMode(value) {
  stopRecording('mode change requested');
  busy = true; pending = true; confirmed = null; clearTimeout(modeTimer); controls();
  // Do not accept old-mode samples as confirmation while the write is in flight.
  try {
    await mode.writeValueWithResponse(Uint8Array.of(value));
    requested = value; confirmed = null; pending = true;
    modeDisplay();
    message('Mode request acknowledged. Waiting for telemetry in the requested mode.');
    modeTimer = setTimeout(() => {
      if (pending) message('Mode has not been confirmed. Check the live stream or reconnect before recording.', true);
    }, 3000);
  } catch (error) {
    requested = null; pending = true; confirmed = null;
    modeDisplay(); message(`Mode write failed: ${error.message}. Reconnect to read the board’s requested mode.`, true);
  } finally { busy = false; controls(); }
}
$('normal').addEventListener('click', () => setMode(0));
$('calibration').addEventListener('click', () => setMode(1));
$('record').addEventListener('click', () => {
  controls();
  if ($('record').disabled) return;
  if (rows.length && !exported && !window.confirm('Replace the previous run without downloading it?')) return;
  rows = []; exported = false; recordingMode = confirmed; recording = true;
  message('Recording raw samples in this browser. Keep this tab open and download the CSV when finished.');
  controls();
});
$('stop').addEventListener('click', () => stopRecording('finished'));
$('export').addEventListener('click', () => {
  const blob = new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = `gripsense-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); exported = true;
  message('CSV download requested. Device timestamps and raw validity flags are included.');
});
window.addEventListener('beforeunload', event => {
  if (recording || (rows.length && !exported)) { event.preventDefault(); event.returnValue = ''; }
});

function draw(id, field, validField, color) {
  const canvas = $(id), width = canvas.clientWidth, height = canvas.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
  }
  const ctx = canvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, width, height);
  const end = latest?.elapsedMs || 0, start = Math.max(0, end - 10000);
  const points = history.filter(p => p.elapsedMs >= start);
  let low = Infinity, high = -Infinity;
  for (const p of points) if (p[validField] && Number.isFinite(p[field])) { low = Math.min(low, p[field]); high = Math.max(high, p[field]); }
  if (!Number.isFinite(low)) { low = 0; high = 1; }
  const pad = Math.max((high - low) * .1, field === 'currentMa' ? 1 : field === 'pulseUs' ? 10 : .01);
  low -= pad; high += pad;
  const left = 75, right = Math.max(left + 1, width - 16), bottom = height - 26;
  ctx.font = '12px system-ui'; ctx.lineWidth = 1;
  for (let i = 0; i < 4; i++) {
    const y = 10 + i * (bottom - 10) / 3;
    ctx.strokeStyle = '#e6ebef'; ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke();
    ctx.fillStyle = '#4a5a66'; ctx.fillText((high - i * (high - low) / 3).toFixed(field === 'busVoltageV' ? 2 : 1), 0, y + 4);
  }
  ctx.fillText(`${(start / 1000).toFixed(1)} s`, left, height - 4);
  ctx.textAlign = 'right'; ctx.fillText(`${((start + 10000) / 1000).toFixed(1)} s`, right, height - 4); ctx.textAlign = 'left';
  ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.beginPath(); let pen = false;
  for (const p of points) {
    if (!p[validField] || !Number.isFinite(p[field])) { pen = false; continue; }
    const x = left + (p.elapsedMs - start) / 10000 * (right - left);
    const y = bottom - (p[field] - low) / (high - low) * (bottom - 10);
    if (!pen || p.missingSlots || p.deltaMs > 30) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    pen = true;
  }
  ctx.stroke();
  if (!points.length) { ctx.fillStyle = '#4a5a66'; ctx.fillText('Waiting for telemetry', left + 10, 65); }
}
function render() {
  const live = fresh();
  if (recording && !live) stopRecording('telemetry stream stalled');
  const s = latest;
  $('current').textContent = live && s.currentValid && Number.isFinite(s.currentMa) ? s.currentMa.toFixed(3) : '—';
  $('voltage').textContent = live && s.voltageValid && Number.isFinite(s.busVoltageV) ? s.busVoltageV.toFixed(3) : '—';
  $('pwm').textContent = live && s.pwmValid ? s.pulseUs : '—';
  $('current-status').textContent = !live ? 'Awaiting fresh data' : s.overflow ? 'Invalid: sensor math overflow' : (!s.currentValid || !Number.isFinite(s.currentMa)) ? 'Invalid current reading' : 'Signed raw current · 0.125 mA resolution';
  $('voltage-status').textContent = !live ? 'Awaiting fresh data' : s.voltageValid && Number.isFinite(s.busVoltageV) ? 'Servo-side VIN− · 4 mV resolution' : 'Invalid voltage reading';
  $('pwm-status').textContent = !live ? 'Awaiting fresh data' : s.pwmValid ? 'Measured input, not shaft position' : 'No valid PWM in the last 100 ms';
  $('stream-status').textContent = live ? 'Live · target 100 Hz' : connected ? 'Waiting for fresh telemetry' : 'No live stream';
  $('received').textContent = tracker.received.toLocaleString(); $('missing').textContent = tracker.missing.toLocaleString();
  $('duplicates').textContent = tracker.duplicates.toLocaleString(); $('malformed').textContent = malformed;
  $('sequence').textContent = s?.sequence ?? '—'; $('timestamp').textContent = s ? `${s.timestampMs} ms` : '—';
  $('interval').textContent = s ? `${s.deltaMs} ms` : '—';
  $('sensor').textContent = live ? (s.sensorCalibrated ? 'Register matches' : 'Not confirmed') : '—';
  $('schedule').textContent = live ? (s.scheduleGap ? 'Skipped slot(s)' : 'Clear') : '—';
  if (recording) $('record-status').textContent = `Recording ${recordingMode ? 'calibration' : 'normal'} mode · ${rows.length.toLocaleString()} samples`;
  draw('current-chart', 'currentMa', 'currentValid', '#f05a3c');
  draw('voltage-chart', 'busVoltageV', 'voltageValid', '#12212b');
  draw('pwm-chart', 'pulseUs', 'pwmValid', '#35728d'); controls();
}
if (!supported) {
  $('compatibility').hidden = false;
  $('compatibility').textContent = !window.isSecureContext ? 'Bluetooth requires HTTPS or localhost. Open the secure GripSense site.' : 'Web Bluetooth is unavailable in this browser. Open this page in Chrome on a supported desktop or Android device. Safari and iPhone/iPad browsers do not support this connection.';
}
modeDisplay(); controls(); render(); setInterval(render, 100);
