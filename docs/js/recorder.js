import { store } from './store.js';
import { BowlerTrigger } from './trigger.js';
import { CLIP_SECONDS, PITCH_OPTIONS } from './config.js';
import { api, me, loginForm } from './auth.js';

const $ = id => document.getElementById(id);
const POINTS = [
  ['near_base', 'Tap the BOTTOM of the near stumps'],
  ['near_top', 'Tap the TOP of the near stumps'],
  ['far_base', 'Tap the BOTTOM of the far stumps'],
  ['far_top', 'Tap the TOP of the far stumps'],
];
const MIME_PREFS = ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1', 'video/mp4',
  'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

let stream = null, session = null, taps = {}, mode = 'idle', trigger = null;
let rec = null, recChunks = [], recStart = 0, recTimer = null, recAbort = false;
let clipCount = 0, lastClipId = null, wakeLock = null, loopOn = false;
let clipSeconds = CLIP_SECONDS;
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
      div.querySelector('b').textContent = `${s.net} · ${new Date(s.createdAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`;
      div.querySelector('.muted').textContent = `${clips.length} clips · ${mb.toFixed(0)} MB${up ? ` · ${up} uploaded` : ''}`;
      div.querySelector('button').onclick = () => openExport(s.id);
      box.appendChild(div);
    }
  }
  const u = await store.usage();
  if (u && u.quota) $('usage').textContent = `Using ${(u.usage / 1e9).toFixed(2)} GB of about ${(u.quota / 1e9).toFixed(0)} GB available to this app.`;
}

async function startCamera() {
  $('camerr').classList.add('hidden');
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
  clipSeconds = Number($('cliplen').value) || CLIP_SECONDS;
  const now = new Date();
  const net = $('net').value.trim() || 'Net 1';
  session = {
    id: `${now.toISOString().slice(0, 16).replace(/[-:T]/g, '')}-${net.toLowerCase().replace(/[^a-z0-9]+/g, '')}`,
    date: now.toISOString().slice(0, 10), net, pitch_yards: Number($('pitch').value),
    createdAt: now.toISOString(), clip_seconds: clipSeconds,
  };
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
  if (v.videoWidth > v.videoHeight) setMsg('Tip: hold the phone upright for the best view of the pitch. ' + POINTS[0][1]);
  await keepAwake();
  beginCalibration();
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

function beginCalibration() {
  mode = 'calibrate';
  taps = {};
  $('calbtns').classList.remove('hidden');
  $('recbtns').classList.add('hidden');
  setMsg('Make sure the net is empty. ' + POINTS[0][1]);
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
  if (mode !== 'calibrate') return;
  const vr = videoRect();
  g.lineWidth = 3;
  for (const [k] of POINTS) {
    if (!taps[k]) continue;
    const x = vr.x - r.left + taps[k][0] * vr.w, y = vr.y - r.top + taps[k][1] * vr.h;
    g.strokeStyle = '#ffcc00';
    g.beginPath(); g.moveTo(x - 12, y); g.lineTo(x + 12, y); g.moveTo(x, y - 12); g.lineTo(x, y + 12); g.stroke();
  }
  for (const [a, b] of [['near_base', 'near_top'], ['far_base', 'far_top']]) {
    if (taps[a] && taps[b]) {
      g.strokeStyle = '#ffcc00aa';
      g.beginPath();
      g.moveTo(vr.x - r.left + taps[a][0] * vr.w, vr.y - r.top + taps[a][1] * vr.h);
      g.lineTo(vr.x - r.left + taps[b][0] * vr.w, vr.y - r.top + taps[b][1] * vr.h);
      g.stroke();
    }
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
  const nxt = nextPoint();
  if (!nxt) return;
  const vr = videoRect();
  const x = (cx - vr.x) / vr.w, y = (cy - vr.y) / vr.h;
  if (x < 0 || x > 1 || y < 0 || y > 1) return;
  taps[nxt[0]] = [Number(x.toFixed(4)), Number(y.toFixed(4))];
  const after = nextPoint();
  setMsg(after ? after[1] : 'All four set. Check the marks sit on the stumps, then start recording.');
  $('caldone').disabled = !!after;
  drawOverlay();
}
ov.addEventListener('pointerdown', e => { if (mode === 'calibrate' && nextPoint()) { ov.setPointerCapture(e.pointerId); showLoupe(e.clientX, e.clientY); } });
ov.addEventListener('pointermove', e => { if (mode === 'calibrate' && loupe.style.display === 'block') showLoupe(e.clientX, e.clientY); });
ov.addEventListener('pointerup', e => {
  if (mode !== 'calibrate' || loupe.style.display !== 'block') return;
  loupe.style.display = 'none';
  placeTap(e.clientX, e.clientY);
});
$('undo').onclick = () => {
  const done = POINTS.filter(([k]) => taps[k]);
  if (done.length) delete taps[done[done.length - 1][0]];
  setMsg(nextPoint()[1]);
  $('caldone').disabled = true;
  drawOverlay();
};
$('caldone').onclick = async () => {
  session.calibration = { ...taps };
  // a still of the empty net helps pick out the batter later
  const v = $('video'), c = document.createElement('canvas');
  c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0);
  session.empty = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
  await store.putSession(session);
  startRecording();
};

// ---------- recording ----------
function pickMime() {
  if (!window.MediaRecorder) return null;
  return MIME_PREFS.find(m => MediaRecorder.isTypeSupported(m)) || '';
}

function startRecording() {
  mode = 'record';
  drawOverlay();
  $('calbtns').classList.add('hidden');
  $('recbtns').classList.remove('hidden');
  $('count').classList.remove('hidden');
  if (pickMime() === null) { setMsg("This browser can't record video. Try Safari on iPhone/iPad or Chrome on Android."); return; }
  trigger = new BowlerTrigger({
    onStart: () => beginClip(),
    onConfirm: () => {},
    onAbort: () => abortClip(),
  });

  setStatus();
  loopOn = true;
  frameLoop();
}

function setStatus() {
  const d = $('dot');
  d.className = 'status-dot ' + (rec ? 'rec' : 'armed');
  setMsg(rec ? 'Recording this ball…' : 'Watching for the next bowler');
  $('count').textContent = clipCount;
}

let lastFed = 0;
function frameLoop() {
  if (!loopOn) return;
  const v = $('video');
  // look about 30 times a second whatever the camera's frame rate, so the trigger behaves
  // the same on 30 and 60 frames-a-second phones
  const tNow = performance.now();
  if (tNow - lastFed < 30) {
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(frameLoop); else setTimeout(frameLoop, 10);
    return;
  }
  lastFed = tNow;
  const portrait = v.videoHeight >= v.videoWidth;
  const w = portrait ? 72 : 128, h = portrait ? 128 : 72;
  if (small.width !== w) { small.width = w; small.height = h; }
  if (v.readyState >= 2 && document.visibilityState === 'visible') {
    sctx.drawImage(v, 0, 0, w, h);
    const d = sctx.getImageData(0, 0, w, h).data;
    const gray = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < gray.length; i++, j += 4) gray[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
    trigger.feed(gray, w, h, performance.now() / 1000);
    $("meter").style.width = `${Math.min(100, trigger.last.b * 800)}%`;
  }
  if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(frameLoop);
  else setTimeout(frameLoop, 40);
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
  const blob = new Blob(recChunks, { type });
  clipCount += 1;
  const id = `c${String(clipCount).padStart(3, '0')}`;
  lastClipId = id;
  await store.putClip({
    id: `${session.id}/${id}`, clipId: id, sessionId: session.id, blob, size: blob.size, mime: type,
    ext: type.includes('mp4') ? 'mp4' : 'webm', recordedAt: new Date(recStart).toISOString(),
    seconds: (Date.now() - recStart) / 1000, uploaded: false,
  });
  session.clipCount = clipCount;
  await store.putSession(session);
  setStatus();
}

$('manual').onclick = () => { if (!rec) { trigger.forceRecording(performance.now() / 1000); beginClip(); } };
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
  $('exTitle').textContent = `${exSession.net} · ${exSession.date}`;
  const mb = exClips.reduce((t, c) => t + c.size, 0) / 1e6;
  $('exSub').textContent = `${exClips.length} clips · ${mb.toFixed(0)} MB`;
  const left = exClips.filter(c => !c.uploaded).length;
  if (!api()) {
    $('upNote').textContent = "Uploading isn't switched on yet. Your clips are safe on this phone until it is.";
    $('upload').disabled = true;
  } else {
    $('upNote').textContent = left ? `${left} clips still to upload. Best done on WiFi.` : 'All clips uploaded.';
    $('upload').disabled = !left;
  }
  $('shareProg').textContent = '';
}
$('exBack').onclick = () => { $('export').classList.add('hidden'); $('setup').classList.remove('hidden'); listSessions(); };
$('exDelete').onclick = async () => {
  const left = exClips.filter(c => !c.uploaded).length;
  if (!confirm(left ? `${left} clips haven't been uploaded. Delete them from this phone anyway?` : 'Delete this session from the phone?')) return;
  await store.deleteSession(exSession.id);
  $('exBack').onclick();
};

function sessionFile(s) {
  const { empty, ...meta } = s;
  meta.clips = exClips.map(c => ({ id: c.clipId, file: `clips/${c.clipId}.${c.ext}`, recorded_at: c.recordedAt }));
  meta.empty = empty ? 'empty.jpg' : null;
  return meta;
}

async function shareFiles(files) {
  if (navigator.canShare && navigator.canShare({ files })) {
    await navigator.share({ files, title: 'NHCC nets clips' });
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
  if (exSession.empty) files.push(new File([exSession.empty], `empty-${exSession.id}.jpg`, { type: 'image/jpeg' }));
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

$('upload').onclick = async () => {
  let m = await me();
  if (!m) {
    $('upload').classList.add('hidden');
    m = await loginForm($('upLogin'), { title: 'Coach log in', note: 'Uploading is for club coaches.' });
    $('upload').classList.remove('hidden');
  }
  if (m.role !== 'coach') { $('upProg').textContent = 'Only club coaches can upload. Ask the club to add your email.'; return; }
  const H = { Authorization: `Bearer ${localStorage.getItem('nets-token') || ''}` };
  const base = `${api()}/api/sessions/${encodeURIComponent(exSession.id)}`;
  $('upload').disabled = true;
  try {
    let r = await fetch(base, { method: 'PUT', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify(sessionFile(exSession)) });
    if (!r.ok) throw new Error(`session: ${r.status}`);
    if (exSession.empty) await fetch(`${base}/empty.jpg`, { method: 'PUT', headers: { ...H, 'Content-Type': 'image/jpeg' }, body: exSession.empty });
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
        ? 'All uploaded. Processing has started; the session should be ready to tag in about 10 minutes.'
        : "All uploaded. Processing didn't start by itself: use Process now on the Tag a session page.";
  } catch (e) {
    $('upProg').textContent = `Upload stopped: ${e.message}. Tap Upload to carry on from where it stopped.`;
    $('upload').disabled = false;
  }
};
