// Keeps the app's own pages available offline (handy in a sports hall with poor signal).
// Clips and results are never cached here.
const CACHE = 'nhcc-nets-v15';
const SHELL = ['./', 'index.html', 'record.html', 'tag.html', 'clips.html', 'css/app.css',
  'js/recorder.js', 'js/machine.js', 'js/trigger.js', 'js/camera.js', 'js/stumps.js', 'js/stumps-worker.js', 'js/store.js', 'js/config.js', 'js/data.js', 'js/tag.js', 'js/clips.js', 'js/view3d.js', 'js/lengths.js', 'js/batting.js',
  'js/auth.js', 'js/signup.js', 'signup.html', 'privacy.html', 'help.html',
  'fonts/anton.woff', 'fonts/fira-sans-regular.woff', 'fonts/fira-sans-medium.woff', 'fonts/fira-sans-bold.woff',
  'manifest.webmanifest', 'icons/icon-192.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // network first so updates arrive straight away; fall back to the cache offline
  e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request)));
});
