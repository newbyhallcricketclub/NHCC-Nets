// Loading and saving processed sessions, tags and the players list.
// With API_BASE set, everything goes through the club's private storage (login needed).
// Without it (until storage is set up), pages can be pointed at files for testing:
//   tag.html?src=<folder with results.json>&lib=<players.json>
import { API_BASE } from './config.js';

const params = new URLSearchParams(location.search);
export const localMode = !API_BASE;
const token = () => localStorage.getItem('nets-token') || '';

async function getJSON(url, auth) {
  const r = await fetch(url, auth ? { headers: { Authorization: `Bearer ${token()}` } } : {});
  if (!r.ok) throw new Error(`${r.status} loading ${url}`);
  return r.json();
}

export const data = {
  // base URL that results.json paths (view/..., img/...) are relative to
  base(sessionId) {
    if (localMode) return (params.get('src') || '').replace(/\/?$/, '/');
    return `${API_BASE}/files/sessions/${encodeURIComponent(sessionId)}/out/`;
  },
  async sessions() {
    if (localMode) return params.get('src') ? [{ id: params.get('session') || 'local', local: true }] : [];
    return getJSON(`${API_BASE}/api/sessions`, true);
  },
  async results(sessionId) {
    return getJSON(`${this.base(sessionId)}results.json`, !localMode);
  },
  async players() {
    if (localMode) return params.get('lib') ? getJSON(params.get('lib')) : { players: [] };
    return getJSON(`${API_BASE}/api/players`, true);
  },
  async tags(sessionId) {
    if (localMode) return { clips: {} };
    try { return await getJSON(`${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}/tags`, true); }
    catch { return { clips: {} }; }
  },
  async saveTags(sessionId, tags, library) {
    if (localMode) {
      download(`tags-${sessionId}.json`, tags);
      download('players.json', library);
      return 'Downloaded tags and players files (storage not set up yet).';
    }
    const H = { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' };
    let r = await fetch(`${API_BASE}/api/players`, { method: 'PUT', headers: H, body: JSON.stringify(library) });
    if (!r.ok) throw new Error(`saving players: ${r.status}`);
    r = await fetch(`${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}/tags`, { method: 'PUT', headers: H, body: JSON.stringify(tags) });
    if (!r.ok) throw new Error(`saving tags: ${r.status}`);
    return 'Saved. Thanks!';
  },
};

function download(name, obj) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 1)], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export function lengthLabel(m) {
  if (m == null) return '';
  if (m < 1.5) return 'yorker';
  if (m < 5) return 'full';
  if (m < 8) return 'good length';
  if (m < 10) return 'short of a length';
  return 'short';
}

// Pitch map seen from the bowler's end: batter's stumps at the top.
export function pitchMap(ball, pitchM = 20.12) {
  const W = 90, H = 160, pad = 8;
  const halfW = 1.6;                  // metres either side of middle stump shown
  const sx = x => W / 2 + (x / halfW) * (W / 2 - pad);
  const sy = d => pad + (1 - d / pitchM) * (H - 2 * pad);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'pitchmap');
  const el = (tag, attrs) => { const e = document.createElementNS(ns, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); svg.appendChild(e); return e; };
  el('rect', { x: sx(-1.32), y: pad, width: sx(1.32) - sx(-1.32), height: H - 2 * pad, fill: '#d9c9a3', rx: 3 });
  for (const [d, c] of [[pitchM - 1.22, '#fff'], [1.22, '#fff']]) el('line', { x1: sx(-1.32), x2: sx(1.32), y1: sy(d), y2: sy(d), stroke: c, 'stroke-width': 1.5 });
  // good length band (5–8 m from the batter's stumps), lightly shaded
  el('rect', { x: sx(-1.32), width: sx(1.32) - sx(-1.32), y: sy(pitchM - 5), height: sy(pitchM - 8) - sy(pitchM - 5), fill: '#b9d7b0', opacity: 0.6 });
  for (const d of [pitchM, 0]) el('rect', { x: sx(-0.115), y: sy(d) - 2, width: sx(0.115) - sx(-0.115), height: 4, fill: '#0d244d' });
  if (ball && ball.bounce) {
    el('circle', { cx: sx(Math.max(-halfW, Math.min(halfW, ball.bounce.x))), cy: sy(Math.max(0, Math.min(pitchM, ball.bounce.d))), r: 5, fill: '#e02424', stroke: '#fff', 'stroke-width': 1.5 });
  }
  return svg;
}
