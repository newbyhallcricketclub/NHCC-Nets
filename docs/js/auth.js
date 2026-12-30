// Logging in with a code sent by email. The token is kept on this device.
import { API_BASE } from './config.js';

export const api = () => localStorage.getItem('nets-api') || API_BASE;   // nets-api: override for testing
export const token = () => localStorage.getItem('nets-token') || '';
export function logout() { localStorage.removeItem('nets-token'); localStorage.removeItem('nets-me'); location.reload(); }

export async function call(method, path, body, { raw, headers } = {}) {
  const h = { ...(headers || {}) };
  if (token()) h.Authorization = `Bearer ${token()}`;
  let b = body;
  if (body !== undefined && !raw) { h['Content-Type'] = 'application/json'; b = JSON.stringify(body); }
  const r = await fetch(api() + path, { method, headers: h, body: b });
  let data = null;
  try { data = await r.json(); } catch { /* not json */ }
  if (r.status === 401 && token()) { localStorage.removeItem('nets-token'); }
  if (!r.ok) { const e = new Error((data && data.error) || `Error ${r.status}`); e.status = r.status; throw e; }
  return data;
}

export async function me() {
  if (!token()) return null;
  try {
    const m = await call('GET', '/api/me');
    localStorage.setItem('nets-me', JSON.stringify(m));
    return m;
  } catch (e) {
    if (e.status === 401) return null;
    const cached = localStorage.getItem('nets-me');
    return cached ? JSON.parse(cached) : null;
  }
}

// Renders an email-then-code login form into `box`; resolves with the account once logged in.
export function loginForm(box, { title = 'Log in', note = '' } = {}) {
  return new Promise(resolve => {
    box.innerHTML = `
      <div class="card">
        <h2></h2>
        <p class="muted note"></p>
        <div class="step1">
          <label for="lgEmail">Email address</label>
          <input id="lgEmail" type="text" inputmode="email" autocomplete="email" autocapitalize="none">
          <button class="yellow full send" style="margin-top:14px">Send me a code</button>
        </div>
        <div class="step2 hidden">
          <label for="lgCode">6-digit code from the email</label>
          <input id="lgCode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6">
          <button class="yellow full go" style="margin-top:14px">Log in</button>
          <button class="ghost full again" style="margin-top:8px">Send another code</button>
        </div>
        <div class="notice error hidden msg"></div>
        <p class="muted" style="margin:14px 0 0">Not signed up yet? <a href="signup.html">Sign up</a>. Stuck? <a href="help.html#problems">Help</a></p>
      </div>`;
    box.querySelector('h2').textContent = title;
    box.querySelector('.note').textContent = note || 'We’ll email you a code. No password needed.';
    const msg = t => { const m = box.querySelector('.msg'); m.textContent = t; m.classList.toggle('hidden', !t); };
    const email = () => box.querySelector('#lgEmail').value.trim();
    const send = async () => {
      msg('');
      try {
        await call('POST', '/api/login', { email: email() });
        box.querySelector('.step1').classList.add('hidden');
        box.querySelector('.step2').classList.remove('hidden');
        box.querySelector('.note').textContent = `If ${email()} is signed up, a code is on its way. It can take a minute; check your junk folder too.`;
        box.querySelector('#lgCode').focus();
      } catch (e) { msg(e.message); }
    };
    box.querySelector('.send').onclick = send;
    box.querySelector('.again').onclick = send;
    box.querySelector('.go').onclick = async () => {
      msg('');
      try {
        const r = await call('POST', '/api/verify', { email: email(), code: box.querySelector('#lgCode').value });
        localStorage.setItem('nets-token', r.token);
        localStorage.setItem('nets-me', JSON.stringify(r.me));
        box.innerHTML = '';
        resolve(r.me);
      } catch (e) { msg(e.message); }
    };
  });
}

export function whoBar(m) {
  const d = document.createElement('div');
  d.className = 'account';
  const who = document.createElement('span'); who.className = 'who';
  who.append('Logged in as ');
  const b = document.createElement('b'); b.textContent = m.name || m.email; who.appendChild(b);
  if (m.role === 'coach') { const r = document.createElement('span'); r.className = 'role'; r.textContent = 'coach'; who.appendChild(r); }
  const out = document.createElement('button'); out.className = 'ghost small-btn'; out.type = 'button'; out.textContent = 'Log out';
  out.onclick = () => logout();
  d.append(who, out);
  return d;
}
