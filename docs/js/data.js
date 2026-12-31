// Loading and saving processed sessions and tags through the club's private storage.
// For testing without storage, pages can also be pointed at local files:
//   tag.html?src=<folder with results.json>&lib=<players.json>
import { call, api } from './auth.js';
import { LENGTH_ZONES, zoneFor } from './lengths.js';

const params = new URLSearchParams(location.search);
export const localMode = !api() && !!params.get('src');

let files = null;   // {base, query} for signed links to the current session's files
export function fileUrl(path) {
  if (localMode) return (params.get('src') || '').replace(/\/?$/, '/') + path;
  return files ? `${files.base}${path}?${files.query}` : '';
}

export const data = {
  async sessions() {
    if (localMode) return [{ id: params.get('session') || 'local', state: 'ready' }];
    return call('GET', '/api/sessions');
  },
  async results(sessionId) {
    if (localMode) {
      const r = await fetch(fileUrl('results.json'));
      return r.json();
    }
    const r = await call('GET', `/api/sessions/${encodeURIComponent(sessionId)}/results`);
    files = r.files;
    return r.results;
  },
  async players() {
    if (localMode) return params.get('lib') ? (await fetch(params.get('lib'))).json() : { players: [] };
    return call('GET', '/api/players');
  },
  async tags(sessionId) {
    if (localMode) return { clips: {} };
    try { return await call('GET', `/api/sessions/${encodeURIComponent(sessionId)}/tags`); } catch { return { clips: {} }; }
  },
  async saveTags(sessionId, tags) {
    if (localMode) return 'Test mode: nothing saved.';
    const r = await call('PUT', `/api/sessions/${encodeURIComponent(sessionId)}/tags`, tags);
    return `Saved. ${r.tagged} clips named.`;
  },
};

export function lengthLabel(m) {
  if (m == null) return '';
  if (m < 1.5) return 'yorker';
  if (m < 5) return 'full';
  if (m < 8) return 'good length';
  if (m < 10) return 'short of a length';
  return 'short';
}

// Pitch map seen from the bowler's end: batter's stumps at the top. With the batter's hand
// known, the sides are marked off and leg (off is the bowler's left for a right-hander).
export function pitchMap(ball, pitchM = 20.12, hand = null) {
  const W = 90, H = 160, pad = 8;
  const halfW = 1.6;
  const sx = x => W / 2 + (x / halfW) * (W / 2 - pad);
  const sy = d => pad + (1 - d / pitchM) * (H - 2 * pad);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'pitchmap');
  const el = (tag, attrs) => { const e = document.createElementNS(ns, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); svg.appendChild(e); return e; };
  el('rect', { x: sx(-1.32), y: pad, width: sx(1.32) - sx(-1.32), height: H - 2 * pad, fill: '#d9c9a3', rx: 3 });
  // length patches (yorker, full, good, short), as in the 3D view; the one it pitched in stronger
  const hitZone = ball && ball.bounce ? zoneFor(ball.bounce.from_batter_stumps) : null;
  for (const z of LENGTH_ZONES) {
    el('rect', { x: sx(-1.32), width: sx(1.32) - sx(-1.32), y: sy(pitchM - z.from), height: sy(pitchM - z.to) - sy(pitchM - z.from),
      fill: z.rgb === '255,255,255' ? '#f4efe2' : `rgb(${z.rgb})`, opacity: z === hitZone ? 0.75 : 0.32 });
  }
  for (const d of [pitchM - 1.22, 1.22]) el('line', { x1: sx(-1.32), x2: sx(1.32), y1: sy(d), y2: sy(d), stroke: '#fff', 'stroke-width': 1.5 });
  for (const d of [pitchM, 0]) el('rect', { x: sx(-0.115), y: sy(d) - 2, width: sx(0.115) - sx(-0.115), height: 4, fill: '#0d244d' });
  if (hand) {
    const offLeft = hand !== 'left';
    for (const [x, text, anchor] of [[sx(-1.22), offLeft ? 'off' : 'leg', 'start'], [sx(1.22), offLeft ? 'leg' : 'off', 'end']]) {
      el('text', { x, y: H - pad - 4, 'font-size': 10, 'font-weight': 500, fill: '#0c2147', 'text-anchor': anchor, 'font-family': 'Fira Sans, system-ui, sans-serif' }).textContent = text;
    }
  }
  if (ball && ball.bounce) {
    el('circle', { cx: sx(Math.max(-halfW, Math.min(halfW, ball.bounce.x))), cy: sy(Math.max(0, Math.min(pitchM, ball.bounce.d))), r: 5, fill: '#e02424', stroke: '#fff', 'stroke-width': 1.5 });
  }
  return svg;
}
