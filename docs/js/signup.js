import { call, api, me } from './auth.js';

const $ = id => document.getElementById(id);
function addKid(v = '') {
  const row = document.createElement('div');
  row.className = 'row';
  row.style.marginBottom = '8px';
  row.innerHTML = '<input type="text" class="grow kid" placeholder="Child’s name" autocomplete="off"><button class="ghost" type="button" aria-label="Remove">✕</button>';
  row.querySelector('input').value = v;
  row.querySelector('button').onclick = () => row.remove();
  $('kids').appendChild(row);
}
$('addKid').onclick = () => addKid();

const show = (id, t) => { $(id).textContent = t; $(id).classList.toggle('hidden', !t); };
if (!api()) show('msg', "Sign-up opens once the club's storage is switched on.");

let email = '';
$('go').onclick = async () => {
  show('msg', '');
  email = $('email').value.trim();
  const juniors = [...document.querySelectorAll('.kid')].map(i => i.value.trim()).filter(Boolean);
  try {
    await call('POST', '/api/signup', { email, name: $('name').value.trim(), self: $('self').checked, juniors, consent: $('consent').checked });
    $('form').classList.add('hidden');
    $('code').classList.remove('hidden');
    $('codeNote').textContent = `We’ve sent a code to ${email}. It can take a minute; check your junk folder too.`;
    $('c').focus();
  } catch (e) { show('msg', e.message); }
};
$('verify').onclick = async () => {
  show('msg2', '');
  try {
    const r = await call('POST', '/api/verify', { email, code: $('c').value });
    localStorage.setItem('nets-token', r.token);
    localStorage.setItem('nets-me', JSON.stringify(r.me));
    $('code').classList.add('hidden');
    $('done').classList.remove('hidden');
    const names = r.me.players.map(p => p.name);
    $('doneNote').textContent = names.length
      ? `Coaches can now tag ${names.join(' and ')} in nets clips. Clips appear here once they’ve been tagged after a session.`
      : 'You’re signed in.';
  } catch (e) { show('msg2', e.message); }
};

// already logged in: this page is for adding a child to the account
me().then(m => {
  if (!m) return;
  $('formTitle').textContent = 'Add a child';
  $('formNote').textContent = `You’re logged in as ${m.email}. Add your child’s name below and we’ll email you a code to confirm.`;
  $('email').value = m.email; $('email').readOnly = true;
  if (m.name) $('name').value = m.name;
  const playing = (m.players || []).some(p => !p.junior);
  $('self').checked = false;
  if (playing) $('self').closest('label').classList.add('hidden');
  $('go').textContent = 'Add';
  document.title = 'Add a child, Phoenix Eye';
  if (!document.querySelector('.kid')) addKid();
}).catch(() => {});
