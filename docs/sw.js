/* Hors ligne : toute l'app est en cache.
 * À CHAQUE mise en ligne, changer VERSION : sinon les téléphones gardent l'ancienne app. */
const VERSION = '28.0';
const CACHE = 'tp-' + VERSION, FONTS = 'tp-fonts';
const FILES = ['./', 'store.js', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png'];
const FONT_CSS = 'https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600;700;800&family=Barlow:wght@400;500;600;700&display=swap';

async function fonts() {
  const c = await caches.open(FONTS);
  if (await c.match(FONT_CSS, {ignoreVary: true})) return;
  const r = await fetch(FONT_CSS);
  if (!r.ok) return;
  const css = await r.clone().text();
  const urls = css.split('/*').filter(b => /^\s*latin\s*\*\//.test(b)).map(b => (b.match(/url\((https:[^)]+)\)/) || [])[1]).filter(Boolean);
  await c.addAll([...new Set(urls)]);
  await c.put(FONT_CSS, r);
}
self.addEventListener('install', e => e.waitUntil((async () => {
  const c = await caches.open(CACHE);
  await c.addAll(FILES.map(f => new Request(f, {cache: 'reload'})));
  await fonts().catch(() => {}); // sans les polices, l'app marche avec celles du système
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('tp-') && k !== CACHE && k !== FONTS) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET') return; // les échanges avec le Sheet ne passent jamais par le cache
  if (/^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) {
    e.respondWith((async () => {
      const c = await caches.open(FONTS), hit = await c.match(r.url, {ignoreVary: true});
      if (hit) return hit;
      const res = await fetch(r);
      if (res.ok) c.put(r.url, res.clone());
      return res;
    })());
  } else if (u.origin === location.origin) {
    e.respondWith((async () => {
      const c = await caches.open(CACHE);
      return (await c.match(r.mode === 'navigate' ? './' : r.url, {ignoreSearch: true, ignoreVary: true})) || fetch(r);
    })());
  }
});
