import { store } from './store.js';
import { BowlerTrigger } from './trigger.js';
import { CLIP_SECONDS, PITCH_OPTIONS } from './config.js';
import { api, me, loginForm } from './auth.js';
import { cameraFromTaps, drawPitch } from './camera.js';
import { findStumps } from './stumps.js';
import { RollingPlan, LaunchDetector, FlightDetector, SoundTrigger, flightView, MACHINE } from './machine.js';

const $ = id => document.getElementById(id);
const POINTS = [
  ['near_base', 'Tap the BOTTOM of the near middle stump, at floor level'],
  ['near_top', 'Tap the TOP of the near middle stump'],
  ['far_base', 'Tap the BOTTOM of the far middle stump, at floor level'],
];
// rough framing guide, as fractions of the picture (upright phone)
const GUIDE = { near: [0.30, 0.58, 0.70, 0.88], far: [0.38, 0.36, 0.62, 0.56] };
const MIME_PREFS = ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1', 'video/mp4',
  'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

let stream = null, session = null, taps = {}, mode = 'idle', trigger = null;
let rec = null, recChunks = [], recStart = 0, recTimer = null, recAbort = false;
let clipCount = 0, lastClipId = null, wakeLock = null, loopOn = false;
let clipSeconds = CLIP_SECONDS;
let calCam = null;          // camera model from the current taps, for drawing the check
let liveCam = null;         // the one in use while recording (drawn faintly)
let currentCalib = 0;       // 0 = the first calibration, 1.. = after each Recalibrate
let recalibrating = false, loopId = 0;
let marks = {};             // where each mark came from: 'found' (detected) or 'tapped'
let still = null, lastFind = null, finding = false, findGen = 0, findTimer = 0;
// bowling machine sessions: where the ball comes out, and the rolling clips
let machinePt = null, plan = null, detector = null, slots = new Map();
// with a machine, three ways to tell a ball has gone: its mouth (if tapped), the ball in flight
// over the pitch, and the sound of the machine or bat (the microphone is only listened to,
// never recorded)
let flightDet = null, fview = null, soundDet = null;
let audioCtx = null, micStream = null, micAnalyser = null, micBuf = null;
const crop = document.createElement('canvas'), cctx = crop.getContext('2d', { willReadFrequently: true });
const isMachine = () => !!session && session.bowling === 'machine';
const small = document.createElement('canvas');
const sctx = small.getContext('2d', { willReadFrequently: true });

// ---------- setup screen ----------
for (const y of PITCH_OPTIONS) {
  const o = document.createElement('option');
  o.value = y; o.textContent = `${y} yards${y === 22 ? ' (full length)' : ''}`;
  $('pitch').appendChild(o);
}
$('start').onclick = startCamera;
listSessions();

let bowling = new URLSearchParams(location.search).get('machine') ? 'machine' : 'bowlers';
function showBowling() {
  for (const [id, v] of [['bowlBowlers', 'bowlers'], ['bowlMachine', 'machine']]) {
    $(id).classList.toggle('on', bowling === v); $(id).setAttribute('aria-pressed', bowling === v);
  }
  $('cliprow').classList.toggle('hidden', bowling === 'machine');
  $('setupNote').classList.toggle('hidden', bowling === 'machine');
  $('machineNote').classList.toggle('hidden', bowling !== 'machine');
  $('startTitle').textContent = bowling === 'machine' ? 'Bowling machine session' : 'New session';
}
$('bowlBowlers').onclick = () => { bowling = 'bowlers'; showBowling(); };
$('bowlMachine').onclick = () => { bowling = 'machine'; showBowling(); };
showBowling();

async function listSessions() {
  const all = (await store.sessions()).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  const box = $('sessions');
  if (!all.length) { box.textContent = 'None yet.'; } else {
    box.textContent = '';
    for (const s of all) {
      const clips = await store.clips(s.id);
      const mb = clips.reduce((t, c) => t + (c.size || 0), 0) / 1e6;
      const up = clips.filter(c => c.uploaded).length;
      const div = document.createElement('div');
      div.className = 'row';
      div.style.cssText = 'padding:8px 0;border-top:1px solid var(--line)';
      div.innerHTML = `<div class="grow"><b></b><div class="muted"></div></div><button class="ghost">Open</button>`;
      div.querySelector('b').textContent = `${s.net}, ${new Date(s.createdAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`;
      div.querySelector('.muted').textContent = `${clips.length} clips (${mb.toFixed(0)} MB)${up ? `, ${up} uploaded` : ''}`;
      div.querySelector('button').onclick = () => openExport(s.id);
      box.appendChild(div);
    }
  }
  const u = await store.usage();
  if (u && u.quota) $('usage').textContent = `Using ${(u.usage / 1e9).toFixed(2)} GB of about ${(u.quota / 1e9).toFixed(0)} GB available to this app.`;
}

async function startCamera() {
  $('camerr').classList.add('hidden');
  if (bowling === 'machine') makeAudio();
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60, min: 24 } },
    });
  } catch (e) {
    $('camerr').textContent = `Couldn't start the camera (${e.name}). Check the browser is allowed to use it, and that the page address starts with https.`;
    $('camerr').classList.remove('hidden');
    return;
  }
  if (bowling === 'machine') startListening();
  clipSeconds = Number($('cliplen').value) || CLIP_SECONDS;
  const now = new Date();
  const net = $('net').value.trim() || 'Net 1';
  session = {
    id: `${now.toISOString().slice(0, 16).replace(/[-:T]/g, '')}-${net.toLowerCase().replace(/[^a-z0-9]+/g, '')}`,
    date: now.toISOString().slice(0, 10), net, pitch_yards: Number($('pitch').value),
    createdAt: now.toISOString(), clip_seconds: bowling === 'machine' ? MACHINE.length : clipSeconds, bowling,
  };
  // a machine session gets a random ending, so two people's solo nets can't clash
  if (bowling === 'machine') session.id += '-m' + Math.random().toString(36).slice(2, 6);
  await store.persist();
  $('setup').classList.add('hidden');
  $('camera').classList.remove('hidden');
  document.body.classList.add('cam');
  const v = $('video');
  v.srcObject = stream;
  await v.play().catch(() => {});
  await new Promise(r => (v.videoWidth ? r() : v.addEventListener('loadedmetadata', r, { once: true })));
  const st = stream.getVideoTracks()[0].getSettings();
  session.frame = { width: v.videoWidth, height: v.videoHeight, fps: st.frameRate || null };
  await keepAwake();
  currentCalib = 0; liveCam = null;
  beginCalibration(false);
  if (v.videoWidth > v.videoHeight) setMsg('Tip: hold the phone upright for the best view of the pitch. ' + calPrompt());
}

async function keepAwake() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch { /* not supported */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && stream) keepAwake(); });

function setMsg(t) { $('msg').textContent = t; }

// ---------- calibration: tap the stumps ----------
function videoRect() {
  const v = $('video'), r = v.getBoundingClientRect();
  const s = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
  const w = v.videoWidth * s, h = v.videoHeight * s;
  return { x: r.left + (r.width - w) / 2, y: r.top + (r.height - h) / 2, w, h, s };
}

function beginCalibration(recal) {
  mode = 'calibrate';
  recalibrating = recal;
  taps = {}; calCam = null; marks = {}; lastFind = null; still = null;
  machinePt = recal && session.calibration ? (lastMachinePt() || null) : null;
  $('find').classList.remove('hidden');
  setTimeout(autoFind, recal ? 300 : 900);   // let the camera settle its exposure first
  $('calbtns').classList.remove('hidden');
  $('recbtns').classList.add('hidden');
  $('calcancel').classList.toggle('hidden', !recal);
  $('undo').classList.toggle('hidden', false);
  $('caldone').textContent = recal ? 'Carry on' : 'Start recording';
  const d = $('dist');
  if (!d.value) d.value = localStorage.getItem('nets-distance') || '';
  updateCal();
}

function lastMachinePt() {
  const r = (session.recal || [])[(session.recal || []).length - 1];
  return (r && r.calibration.machine) || (session.calibration && session.calibration.machine) || null;
}

function calPrompt() {
  const nxt = nextPoint();
  if (finding) return 'Looking for the stumps… keep the net clear.';
  const found = Object.values(marks).includes('found');
  if (nxt && lastFind && !lastFind.near.ok && !Object.keys(taps).length)
    return "Couldn't find the stumps, so tap them (or clear the net and tap Find stumps). " + nxt[1];
  if (nxt && nxt[0] === 'far_base' && found)
    return 'Found the near stumps. ' + (Number($('dist').value) >= 0.5 ? nxt[1] : 'Enter the distance below and I\'ll look for the far ones, or ' + nxt[1].replace('Tap', 'tap'));
  if (nxt) return (Object.keys(taps).length ? '' : 'Clear the net. Line the stumps up roughly in the boxes, then: ') + nxt[1];
  if (!(Number($('dist').value) >= 0.5)) return 'Now measure from the near middle stump to the spot under the phone, and enter it below.';
  if (!calCam) return "Those taps and that distance don't fit together. Check the distance, or Undo and tap again.";
  if (isMachine() && !machinePt) return 'The stumps look right. If you can see where the ball comes out of the machine, tap it (it helps, but isn\u2019t needed). Then tap Start recording.';
  if (isMachine()) return 'Ready. Tap near the ring to move it, Undo to remove it, or tap Start recording.';
  return (found ? 'Found the stumps. ' : '') + 'Check the drawn stumps sit on the real ones' + (found ? ': tap near a mark to move it.' : ' (if not, check the distance or tap again).');
}

function updateCal() {
  const v = $('video'), dist = Number($('dist').value);
  calCam = nextPoint() ? null : cameraFromTaps(taps, v.videoWidth, v.videoHeight, session.pitch_yards, dist);
  $('dist').classList.toggle('need', !nextPoint() && !(dist >= 0.5));
  $('caldone').disabled = !calCam;
  setMsg(calPrompt());
  drawOverlay();
}

function nextPoint() { return POINTS.find(([k]) => !taps[k]); }

function drawOverlay() {
  const c = $('overlay'), r = c.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  c.width = r.width * dpr; c.height = r.height * dpr;
  const g = c.getContext('2d');
  g.scale(dpr, dpr);
  g.clearRect(0, 0, r.width, r.height);
  const v = $('video');
  if (!v.videoWidth) return;
  const vr = videoRect();
  const toScreen = (u, y) => [vr.x - r.left + u / v.videoWidth * vr.w, vr.y - r.top + y / v.videoHeight * vr.h];
  if (mode === 'record') { if (liveCam) drawPitch(g, liveCam, toScreen, 0.35); return; }
  if (mode !== 'calibrate') return;
  if (calCam) drawPitch(g, calCam, toScreen, 1);
  if (calCam && machinePt) {
    const [x, y] = toScreen(machinePt[0] * v.videoWidth, machinePt[1] * v.videoHeight);
    g.save(); g.lineWidth = 3; g.strokeStyle = '#ffcc00';
    g.beginPath(); g.arc(x, y, 16, 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#ffcc00'; g.font = '600 13px system-ui, sans-serif'; g.textAlign = 'center';
    g.fillText('ball comes out here', x, y - 24);
    g.restore();
  }
  if (!calCam) {
    // framing guide until the check can be drawn
    g.save(); g.setLineDash([8, 6]); g.lineWidth = 2; g.strokeStyle = '#ffffffaa'; g.fillStyle = '#ffffffcc';
    g.font = '600 13px system-ui, sans-serif'; g.textAlign = 'center';
    for (const [k, label] of [['near', 'near stumps'], ['far', 'far stumps']]) {
      const [x0, y0, x1, y1] = GUIDE[k];
      const a = toScreen(x0 * v.videoWidth, y0 * v.videoHeight), b = toScreen(x1 * v.videoWidth, y1 * v.videoHeight);
      g.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
      g.fillText(label, (a[0] + b[0]) / 2, b[1] + 16);
    }
    g.restore();
  }
  if (calCam) return;      // the drawn stumps replace the tap marks
  g.lineWidth = 3;
  for (const [k] of POINTS) {
    if (!taps[k]) continue;
    const [x, y] = toScreen(taps[k][0] * v.videoWidth, taps[k][1] * v.videoHeight);
    g.strokeStyle = '#ffcc00';
    g.beginPath(); g.moveTo(x - 12, y); g.lineTo(x + 12, y); g.moveTo(x, y - 12); g.lineTo(x, y + 12); g.stroke();
  }
}
window.addEventListener('resize', drawOverlay);

const ov = $('overlay'), loupe = $('loupe'), lctx = loupe.getContext('2d');
function showLoupe(cx, cy) {
  const v = $('video'), vr = videoRect();
  const vx = (cx - vr.x) / vr.s, vy = (cy - vr.y) / vr.s;
  const src = 40;
  lctx.fillStyle = '#000'; lctx.fillRect(0, 0, 150, 150);
  lctx.drawImage(v, vx - src / 2, vy - src / 2, src, src, 0, 0, 150, 150);
  lctx.strokeStyle = '#ffcc00'; lctx.lineWidth = 1.5;
  lctx.beginPath(); lctx.moveTo(75, 60); lctx.lineTo(75, 90); lctx.moveTo(60, 75); lctx.lineTo(90, 75); lctx.stroke();
  loupe.style.display = 'block';
  loupe.style.left = `${Math.min(window.innerWidth - 160, Math.max(10, cx - 75))}px`;
  loupe.style.top = `${Math.max(10, cy - 200)}px`;
}
function placeTap(cx, cy) {
  const vr = videoRect();
  const x = (cx - vr.x) / vr.w, y = (cy - vr.y) / vr.h;
  if (x < 0 || x > 1 || y < 0 || y > 1) return;
  // a tap close to a mark moves it; otherwise it places the next one
  let key = null, bestD = 44;
  for (const [k] of POINTS) {
    if (!taps[k]) continue;
    const d = Math.hypot((taps[k][0] - x) * vr.w, (taps[k][1] - y) * vr.h);
    if (d < bestD) { bestD = d; key = k; }
  }
  // once the stumps are in, a tap away from them places the machine's ring (or moves it)
  if (isMachine() && calCam) {
    const dM = machinePt ? Math.hypot((machinePt[0] - x) * vr.w, (machinePt[1] - y) * vr.h) : Infinity;
    if (!key || dM < bestD) { machinePt = [Number(x.toFixed(4)), Number(y.toFixed(4))]; updateCal(); return; }
  }
  if (!key) { const nxt = nextPoint(); if (!nxt) return; key = nxt[0]; }
  taps[key] = [Number(x.toFixed(4)), Number(y.toFixed(4))];
  marks[key] = 'tapped';
  updateCal();
}
ov.addEventListener('pointerdown', e => {
  if (mode === 'calibrate' && !finding && (nextPoint() || Object.keys(taps).length)) { ov.setPointerCapture(e.pointerId); showLoupe(e.clientX, e.clientY); }
});
ov.addEventListener('pointermove', e => { if (mode === 'calibrate' && loupe.style.display === 'block') showLoupe(e.clientX, e.clientY); });
ov.addEventListener('pointerup', e => {
  if (mode !== 'calibrate' || loupe.style.display !== 'block') return;
  loupe.style.display = 'none';
  placeTap(e.clientX, e.clientY);
});
$('undo').onclick = () => {
  if (machinePt) { machinePt = null; updateCal(); return; }
  const done = POINTS.filter(([k]) => taps[k]);
  if (done.length) { const k = done[done.length - 1][0]; delete taps[k]; delete marks[k]; }
  updateCal();
};
$('dist').addEventListener('input', () => {
  const d = Number($('dist').value);
  if (d >= 0.5 && d <= 30) localStorage.setItem('nets-distance', String(d));
  updateCal();
  // the distance tells the search how big the far stumps are, so look again for them
  clearTimeout(findTimer);
  if (still && marks.far_base !== 'tapped' && d >= 0.5) findTimer = setTimeout(() => runFind(findGen), 700);
});
$('find').onclick = () => {
  for (const k of Object.keys(marks)) if (marks[k] === 'found') { delete taps[k]; delete marks[k]; }
  autoFind();
};

// ---- finding the stumps ----
const sleep = ms => new Promise(r => setTimeout(r, ms));
// three frames over about half a second, blended so anyone walking through drops out
async function grabStill() {
  const v = $('video');
  const s = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight));
  const w = Math.round(v.videoWidth * s), h = Math.round(v.videoHeight * s);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  const fr = [];
  for (let i = 0; i < 3; i++) { g.drawImage(v, 0, 0, w, h); fr.push(g.getImageData(0, 0, w, h).data); if (i < 2) await sleep(250); }
  const out = new Uint8ClampedArray(w * h * 4), [a, b, d] = fr;
  for (let i = 0; i < out.length; i++) {
    const p = a[i], q = b[i], r = d[i];
    out[i] = Math.max(Math.min(p, q), Math.min(Math.max(p, q), r));
  }
  return { data: out, width: w, height: h };
}
let worker = null;
function detect(img, opts) {
  const here = () => { try { return findStumps(img, opts); } catch { return null; } };
  return new Promise(resolve => {
    try {
      if (!worker) worker = new Worker(new URL('./stumps-worker.js', import.meta.url), { type: 'module' });
      const id = Math.random();
      const give = r => { clearTimeout(t); resolve(r); };
      const t = setTimeout(() => { worker.terminate(); worker = null; give(here()); }, 10000);
      worker.onmessage = e => { if (e.data.id === id) give(e.data.result || null); };
      worker.onerror = () => { worker = null; give(here()); };
      const copy = new Uint8ClampedArray(img.data);
      worker.postMessage({ id, width: img.width, height: img.height, data: copy, opts }, [copy.buffer]);
    } catch { resolve(here()); }
  });
}
async function autoFind() {
  if (mode !== 'calibrate' || !$('video').videoWidth) return;
  const gen = ++findGen;
  finding = true; updateCal();
  try {
    still = await grabStill();
    if (gen === findGen) await runFind(gen);
  } finally {
    if (gen === findGen) { finding = false; updateCal(); }
  }
}
async function runFind(gen) {
  if (!still || mode !== 'calibrate') return;
  const dist = Number($('dist').value);
  const r = await detect(still, { pitchYards: session.pitch_yards, distance: dist >= 0.5 ? dist : undefined });
  if (gen !== findGen || mode !== 'calibrate' || !r) return;
  lastFind = r;
  const pt = p => [Number(p[0].toFixed(4)), Number(p[1].toFixed(4))];
  // never overwrite a mark placed by hand
  if (r.near.ok && marks.near_base !== 'tapped' && marks.near_top !== 'tapped') {
    taps.near_base = pt(r.near.base); taps.near_top = pt(r.near.top); marks.near_base = marks.near_top = 'found';
  }
  if (r.far.ok && marks.far_base !== 'tapped' && taps.near_base) { taps.far_base = pt(r.far.base); marks.far_base = 'found'; }
  updateCal();
}
$('caldone').onclick = async () => {
  if (!calCam) return;
  if (isMachine()) startListening();
  findGen++;
  const calibration = { ...taps, camera_distance_m: Number($('dist').value), marks: { ...marks } };
  if (isMachine()) calibration.machine = machinePt;
  if (lastFind) calibration.found = { near: Math.round(lastFind.near.score), far: Math.round(lastFind.far.score), far_sure: lastFind.far.ok };
  // a still of the empty net helps pick out the batter later
  const v = $('video'), c = document.createElement('canvas');
  c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0);
  const still = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
  if (recalibrating) {
    session.recal = [...(session.recal || []), { calibration, empty: still, from_clip: clipCount + 1 }];
    currentCalib = session.recal.length;
  } else {
    session.calibration = calibration;
    session.empty = still;
    currentCalib = 0;
  }
  liveCam = calCam;
  await store.putSession(session);
  startRecording();
};
$('calcancel').onclick = () => { findGen++; finding = false; taps = {}; calCam = null; startRecording(); };
$('recal').onclick = async () => {
  if (isMachine()) { loopOn = false; await stopAllSlots(); beginCalibration(true); return; }
  if (rec) { setMsg('Recording a ball: tap Recalibrate again once it has finished.'); return; }
  loopOn = false;
  beginCalibration(true);
};

// The microphone, for hearing the machine fire or the bat hit the ball. It is analysed for
// loudness on the phone and never recorded, saved or uploaded. If it can't be used, the app
// carries on watching.
// made during a tap (Start camera), so the browser lets it run
function makeAudio() {
  if (audioCtx) { if (audioCtx.state === 'suspended' && audioCtx.resume) audioCtx.resume(); return; }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) audioCtx = new AC();
  } catch { audioCtx = null; }
}
function startListening() {
  makeAudio();
  if (!audioCtx || micStream || !navigator.mediaDevices) return;
  navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false })
    .then(ms => {
      micStream = ms;
      const src = audioCtx.createMediaStreamSource(ms);
      micAnalyser = audioCtx.createAnalyser();
      micAnalyser.fftSize = 2048;
      micBuf = new Float32Array(micAnalyser.fftSize);
      src.connect(micAnalyser);
      if (audioCtx.state === 'suspended' && audioCtx.resume) audioCtx.resume();
      setStatus();
    })
    .catch(() => { micAnalyser = null; setStatus(); });
}
function stopListening() {
  if (micStream) micStream.getTracks().forEach(t => t.stop());
  if (audioCtx && audioCtx.close) audioCtx.close().catch(() => {});
  micStream = micAnalyser = micBuf = audioCtx = null;
}

// ---------- recording ----------
function pickMime() {
  if (!window.MediaRecorder) return null;
  return MIME_PREFS.find(m => MediaRecorder.isTypeSupported(m)) || '';
}

function startRecording() {
  mode = 'record';
  drawOverlay();
  $('find').classList.add('hidden');
  $('calbtns').classList.add('hidden');
  $('recbtns').classList.remove('hidden');
  $('count').classList.remove('hidden');
  if (pickMime() === null) { setMsg("This browser can't record video. Try Safari on iPhone/iPad or Chrome on Android."); return; }
  if (isMachine()) {
    const cal = currentCalib ? session.recal[currentCalib - 1].calibration : session.calibration;
    plan = new RollingPlan({ single: plan ? plan.single : false });
    detector = cal.machine ? new LaunchDetector({ mouth: cal.machine, toward: cal.far_base }) : null;
    const v = $('video');
    fview = liveCam ? flightView(liveCam, v.videoWidth, v.videoHeight) : null;
    flightDet = fview ? new FlightDetector({ far: fview.far, ignore: fview.ignore, scale: fview.scale }) : null;
    if (fview) { crop.width = fview.cw; crop.height = fview.ch; }
    soundDet = new SoundTrigger();
    trigger = null;
  } else {
    trigger = new BowlerTrigger({
      onStart: () => beginClip(),
      onConfirm: () => {},
      onAbort: () => abortClip(),
    });
  }

  setStatus();
  loopOn = true;
  const id = ++loopId;      // a fresh loop each time; any earlier one stops itself
  frameLoop(id);
}

function setStatus() {
  const d = $('dot');
  if (isMachine()) {
    d.className = 'status-dot ' + (slots.size ? 'rec' : 'armed');
    setMsg('Watching for balls from the machine' + (micAnalyser ? ' and listening' : '') +
      (plan && plan.single ? ' (one clip at a time on this phone)' : ''));
    $('count').textContent = clipCount;
    return;
  }
  d.className = 'status-dot ' + (rec ? 'rec' : 'armed');
  setMsg(rec ? 'Recording this ball…' : 'Watching for the next bowler');
  $('count').textContent = clipCount;
}

let lastFed = 0;
function frameLoop(id) {
  if (!loopOn || id !== loopId) return;
  const v = $('video');
  const again = (ms) => { if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(() => frameLoop(id)); else setTimeout(() => frameLoop(id), ms); };
  // look about 30 times a second whatever the camera's frame rate, so the trigger behaves
  // the same on 30 and 60 frames-a-second phones
  const tNow = performance.now();
  if (tNow - lastFed < 30) { again(10); return; }
  lastFed = tNow;
  const portrait = v.videoHeight >= v.videoWidth;
  // a ball is a few pixels across, so a machine session looks at a bigger picture
  const k = isMachine() ? 2 : 1;
  const w = (portrait ? 72 : 128) * k, h = (portrait ? 128 : 72) * k;
  if (small.width !== w) { small.width = w; small.height = h; }
  if (v.readyState >= 2 && document.visibilityState === 'visible') {
    sctx.drawImage(v, 0, 0, w, h);
    const d = sctx.getImageData(0, 0, w, h).data;
    const gray = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < gray.length; i++, j += 4) gray[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
    const t = performance.now() / 1000;
    if (isMachine()) {
      let meter = 0;
      if (detector) {
        const L = detector.feed(gray, w, h, t);
        if (L != null) plan.launch(L, 'mouth');
        meter = Math.max(meter, detector.last * 9);
      }
      if (flightDet) {
        // a sharper look at the air over the pitch
        cctx.drawImage(v, fview.x, fview.y, fview.w, fview.h, 0, 0, fview.cw, fview.ch);
        const cd = cctx.getImageData(0, 0, fview.cw, fview.ch).data;
        const cg = new Uint8Array(fview.cw * fview.ch);
        for (let i = 0, j = 0; i < cg.length; i++, j += 4) cg[i] = (cd[j] * 77 + cd[j + 1] * 150 + cd[j + 2] * 29) >> 8;
        const L = flightDet.feed(cg, fview.cw, fview.ch, t);
        if (L != null) plan.launch(L, 'flight');
        meter = Math.max(meter, flightDet.last * 8);
      }
      if (micAnalyser && soundDet) {
        micAnalyser.getFloatTimeDomainData(micBuf);
        let peak = 0;
        for (let i = 0; i < micBuf.length; i++) { const a = Math.abs(micBuf[i]); if (a > peak) peak = a; }
        const S = soundDet.feed(peak, t);
        // a thump as the machine fires, or the bat a moment later: say the ball went a little before
        if (S != null) plan.launch(S - 0.4, 'sound');
        meter = Math.max(meter, soundDet.last);
      }
      $("meter").style.width = `${Math.min(100, meter * 100)}%`;
    } else {
      trigger.feed(gray, w, h, t);
      $("meter").style.width = `${Math.min(100, trigger.last.b * 800)}%`;
    }
  }
  if (isMachine()) machineTick(performance.now() / 1000);
  again(40);
}

// ---- bowling machine: overlapping clips, keep the ones a ball left the machine in ----
function newRecorder(bps) {
  const mime = pickMime();
  try { return new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: bps }); }
  catch (e) { return new MediaRecorder(stream); }
}
function machineTick(t) {
  if (!plan) return;
  if (plan.wantsStart(t)) startSlot(t);
  for (const s of plan.due(t)) stopSlot(s.id);
}
function startSlot(t) {
  const id = plan.open(t);
  const slot = { id, chunks: [], wall: Date.now(), r: null };
  slot.finished = new Promise(res => { slot.resolve = res; });
  try {
    slot.r = newRecorder(6_000_000);
    slot.r.ondataavailable = e => { if (e.data && e.data.size) slot.chunks.push(e.data); };
    slot.r.onstart = () => { plan.started(id, performance.now() / 1000); slot.wall = Date.now(); };
    slot.r.onerror = () => fallBackToSingle(id);
    slot.r.onstop = () => finishSlot(slot);
    slot.r.start();
    slots.set(id, slot);
  } catch (e) {
    plan.close(id);
    fallBackToSingle(id);
  }
  setStatus();
}
// some phones can only record one clip at a time: drop the recording that failed and carry
// on with clips back to back
function fallBackToSingle(id) {
  stopSlot(id);
  if (!plan || plan.single) return;
  plan.single = true;
  setStatus();
}
// stop a recording; it's saved (or thrown away) once the recorder hands over the last of it
function stopSlot(id) {
  const s = slots.get(id);
  if (!s || s.stopping) return;
  s.stopping = true;
  if (s.r && s.r.state !== 'inactive') { try { s.r.stop(); return; } catch { /* fall through */ } }
  finishSlot(s);
}
async function finishSlot(slot) {
  if (slot.done) return;
  slot.done = true;
  slots.delete(slot.id);
  const verdict = plan ? plan.close(slot.id) : null;
  if (verdict && verdict.keep && slot.chunks.length) {
    const type = (slot.r && slot.r.mimeType) || slot.chunks[0].type || 'video/mp4';
    await keepClip(new Blob(slot.chunks, { type }), type, slot.wall, (Date.now() - slot.wall) / 1000, { launch_at: verdict.launch_at, trigger: verdict.trigger });
  }
  setStatus();
  slot.resolve();
}
async function stopAllSlots() {
  const all = [...slots.values()];
  for (const s of all) stopSlot(s.id);
  await Promise.race([Promise.all(all.map(s => s.finished)), new Promise(r => setTimeout(r, 4000))]);
}

function beginClip() {
  if (rec) return;
  const mime = pickMime();
  recChunks = []; recAbort = false;
  try {
    rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 8_000_000 });
  } catch (e) {
    rec = new MediaRecorder(stream);
  }
  recStart = Date.now();
  rec.ondataavailable = e => { if (e.data && e.data.size) recChunks.push(e.data); };
  rec.onstop = saveClip;
  rec.start();
  recTimer = setTimeout(() => rec && rec.state !== 'inactive' && rec.stop(), clipSeconds * 1000);
  setStatus();
}

function abortClip() {
  if (!rec) return;
  recAbort = true;
  clearTimeout(recTimer);
  if (rec.state !== 'inactive') rec.stop();
}

async function saveClip() {
  const r = rec;
  rec = null;
  trigger && trigger.clipEnded(performance.now() / 1000);
  // nothing kept for a false start, or a scrap cut off by ending the session
  if (recAbort || !recChunks.length || Date.now() - recStart < 1200) { setStatus(); return; }
  const type = r.mimeType || recChunks[0].type || 'video/mp4';
  await keepClip(new Blob(recChunks, { type }), type, recStart, (Date.now() - recStart) / 1000);
  setStatus();
}

async function keepClip(blob, type, startedAt, seconds, extra = {}) {
  clipCount += 1;
  const id = `c${String(clipCount).padStart(3, '0')}`;
  lastClipId = id;
  await store.putClip({
    id: `${session.id}/${id}`, clipId: id, sessionId: session.id, blob, size: blob.size, mime: type,
    ext: type.includes('mp4') ? 'mp4' : 'webm', recordedAt: new Date(startedAt).toISOString(),
    seconds, uploaded: false, calib: currentCalib, ...extra,
  });
  session.clipCount = clipCount;
  await store.putSession(session);
}

$('manual').onclick = () => {
  if (isMachine()) { if (plan) plan.launch(performance.now() / 1000 - 0.5, 'manual'); setMsg('Keeping this one.'); return; }
  if (!rec) { trigger.forceRecording(performance.now() / 1000); beginClip(); }
};
$('droplast').onclick = async () => {
  if (!lastClipId || !confirm('Delete the last clip?')) return;
  await store.deleteClip(`${session.id}/${lastClipId}`);
  clipCount = Math.max(0, clipCount - 1);
  lastClipId = null;
  session.clipCount = clipCount;
  await store.putSession(session);
  setStatus();
};
$('end').onclick = async () => {
  if (!confirm('End this session?')) return;
  loopOn = false;
  if (rec) { recAbort = false; clearTimeout(recTimer); rec.stop(); await new Promise(r => setTimeout(r, 400)); }
  if (isMachine()) { await stopAllSlots(); stopListening(); }
  stream && stream.getTracks().forEach(t => t.stop());
  stream = null;
  try { wakeLock && (await wakeLock.release()); } catch { }
  document.body.classList.remove('cam');
  $('camera').classList.add('hidden');
  openExport(session.id);
};

// ---------- after the session: upload or save ----------
let exSession = null, exClips = [], shareIdx = 0;
async function openExport(id) {
  exSession = await store.getSession(id);
  exClips = (await store.clips(id)).sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
  shareIdx = 0;
  $('setup').classList.add('hidden');
  $('export').classList.remove('hidden');
  $('exTitle').textContent = exSession.net;
  const mb = exClips.reduce((t, c) => t + c.size, 0) / 1e6;
  $('exSub').textContent = `${new Date(exSession.date).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}, ${exClips.length} clips (${mb.toFixed(0)} MB)`;
  const left = exClips.filter(c => !c.uploaded).length;
  if (!api()) {
    $('upNote').textContent = "Uploading isn't switched on yet. Your clips are safe on this phone until it is.";
    $('upload').disabled = true;
  } else {
    $('upNote').textContent = left ? `${left} clips still to upload. Best done on WiFi.` : 'All clips uploaded.';
    $('upload').disabled = !left;
  }
  $('shareProg').textContent = '';
  $('upWho').classList.add('hidden'); $('upProg').textContent = '';
  if (exSession.bowling === 'machine') $('exSub').textContent += ', bowling machine';
}
$('exBack').onclick = () => { $('export').classList.add('hidden'); $('setup').classList.remove('hidden'); listSessions(); };
$('exDelete').onclick = async () => {
  const left = exClips.filter(c => !c.uploaded).length;
  if (!confirm(left ? `${left} clips haven't been uploaded. Delete them from this phone anyway?` : 'Delete this session from the phone?')) return;
  await store.deleteSession(exSession.id);
  $('exBack').onclick();
};

// stills: empty.jpg for the first calibration, empty-2.jpg, empty-3.jpg… after each Recalibrate
const stillName = k => (k ? `empty-${k + 1}.jpg` : 'empty.jpg');
function sessionFile(s) {
  const { empty, recal, ...meta } = s;
  meta.clips = exClips.map(c => {
    const out = { id: c.clipId, file: `clips/${c.clipId}.${c.ext}`, recorded_at: c.recordedAt };
    if (c.launch_at != null) out.launch_at = c.launch_at;
    if (c.trigger) out.trigger = c.trigger;
    const r = c.calib && recal && recal[c.calib - 1];
    if (r) { out.calibration = r.calibration; out.empty = r.empty ? stillName(c.calib) : null; }
    return out;
  });
  meta.empty = empty ? 'empty.jpg' : null;
  meta.recalibrated = (recal || []).length;
  return meta;
}
function stills(s) {
  const out = [];
  if (s.empty) out.push([stillName(0), s.empty]);
  (s.recal || []).forEach((r, i) => { if (r.empty) out.push([stillName(i + 1), r.empty]); });
  return out;
}

async function shareFiles(files) {
  if (navigator.canShare && navigator.canShare({ files })) {
    await navigator.share({ files, title: 'Phoenix Eye clips' });
  } else {
    for (const f of files) {   // desktop fallback: download each
      const a = document.createElement('a');
      a.href = URL.createObjectURL(f); a.download = f.name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
  }
}
$('shareMeta').onclick = async () => {
  const files = [new File([JSON.stringify(sessionFile(exSession), null, 1)], `session-${exSession.id}.json`, { type: 'application/json' })];
  for (const [name, blob] of stills(exSession)) files.push(new File([blob], `${exSession.id}-${name}`, { type: 'image/jpeg' }));
  try { await shareFiles(files); } catch (e) { if (e.name !== 'AbortError') alert(e.message); }
};
$('shareNext').onclick = async () => {
  const batch = exClips.slice(shareIdx, shareIdx + 10);
  if (!batch.length) { $('shareProg').textContent = 'All clips saved.'; return; }
  const files = batch.map(c => new File([c.blob], `${exSession.id}-${c.clipId}.${c.ext}`, { type: c.mime }));
  try {
    await shareFiles(files);
    shareIdx += batch.length;
    $('shareProg').textContent = `Saved ${shareIdx} of ${exClips.length}.`;
  } catch (e) { if (e.name !== 'AbortError') alert(e.message); }
};

// who batted in a machine session: one of your own players (named on every ball by
// itself), or, for a coach, several batters for the coach to name as usual
async function fillBatters() {
  const m = await me();
  const sel = $('upBatter'); sel.innerHTML = '';
  const opt = (v, t) => { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o); };
  if (m && m.role === 'coach') opt('', 'Several batters: a coach names them');
  for (const p of (m && m.players) || []) opt(p.id, p.name);
  if (exSession.solo && exSession.solo.player) sel.value = exSession.solo.player;
  return m;
}

$('upload').onclick = async () => {
  const machine = exSession.bowling === 'machine';
  let m = await me();
  if (!m) {
    $('upload').classList.add('hidden');
    m = await loginForm($('upLogin'), machine
      ? { title: 'Log in to upload', note: 'Use the email you signed up with.' }
      : { title: 'Coach log in', note: 'Uploading is for club coaches.' });
    $('upload').classList.remove('hidden');
  }
  if (!machine && m.role !== 'coach') { $('upProg').textContent = 'Only club coaches can upload sessions with bowlers. Ask the club to add your email.'; return; }
  if (machine) {
    if ($('upWho').classList.contains('hidden')) {
      await fillBatters();
      if (!$('upBatter').options.length) { $('upProg').textContent = 'Your sign-up doesn’t cover any players yet. Sign up again with the same email to add yourself.'; return; }
      $('upWho').classList.remove('hidden');
      $('upProg').textContent = 'Check who was batting, then tap Upload clips again.';
      return;
    }
    const who = $('upBatter').value;
    if (who) exSession.solo = { player: who }; else delete exSession.solo;
    if (!who && m.role !== 'coach') { $('upProg').textContent = 'Pick who was batting.'; return; }
    await store.putSession(exSession);
  }
  const H = { Authorization: `Bearer ${localStorage.getItem('nets-token') || ''}` };
  const base = `${api()}/api/sessions/${encodeURIComponent(exSession.id)}`;
  $('upload').disabled = true;
  try {
    let r = await fetch(base, { method: 'PUT', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify(sessionFile(exSession)) });
    if (!r.ok) throw new Error(`session: ${r.status}`);
    for (const [name, blob] of stills(exSession)) {
      r = await fetch(`${base}/${name}`, { method: 'PUT', headers: { ...H, 'Content-Type': 'image/jpeg' }, body: blob });
      if (!r.ok) throw new Error(`${name}: ${r.status}`);
    }
    let n = 0;
    for (const c of exClips) {
      if (c.uploaded) { n++; continue; }
      $('upProg').textContent = `Uploading ${n + 1} of ${exClips.length}…`;
      r = await fetch(`${base}/clips/${c.clipId}.${c.ext}`, { method: 'PUT', headers: { ...H, 'Content-Type': c.mime }, body: c.blob });
      if (!r.ok) throw new Error(`clip ${c.clipId}: ${r.status}`);
      c.uploaded = true;
      await store.putClip(c);
      n++;
    }
    r = await fetch(`${base}/process`, { method: 'POST', headers: H });
    const pj = r.ok ? await r.json().catch(() => ({})) : null;
    $('upProg').textContent = !r.ok
      ? `All uploaded, but processing didn't start (${r.status}). Use Process now on the Tag a session page.`
      : pj.started
        ? (exSession.solo ? 'All uploaded. Processing has started; the balls should be in My clips in about 10 minutes.'
          : 'All uploaded. Processing has started; the session should be ready to tag in about 10 minutes.')
        : (exSession.solo ? "All uploaded, but processing didn't start by itself. Ask a coach to tap Process now on the Tag a session page."
          : "All uploaded. Processing didn't start by itself: use Process now on the Tag a session page.");
  } catch (e) {
    $('upProg').textContent = `Upload stopped: ${e.message}. Tap Upload to carry on from where it stopped.`;
    $('upload').disabled = false;
  }
};
