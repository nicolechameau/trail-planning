/* Données sur le téléphone (IndexedDB) + synchro avec le Google Sheet.
 * - Chaque modification est écrite tout de suite sur le téléphone, avec une entrée dans la file d'envoi.
 * - Synchro : d'abord envoyer la file, puis relire le Sheet.
 * - Conflit : la modification la plus récente gagne (heure de la modification, pas de l'envoi).
 * Chemins : plans/<id>, foods/<id>, gear/<id>, config/besoins, tracks/<id>, tracks/real:<id>. */
const Store = (() => {
  let db = null, conf = null, last = 0, queued = 0;
  let running = false, again = null, timer = 0, err = null, lastAt = 0, paused = false;
  const seen = {};     // dernier contenu connu de cet onglet, pour ne redessiner que si ça change
  const editedAt = {}; // heure de la dernière modification locale
  const sentAt = {};   // heure de fin du dernier envoi
  const L = {change() {}, data() {}, track() {}};
  const COLS = ['foods', 'gear', 'plans'];

  /* ---------- IndexedDB ---------- */
  const req = r => new Promise((ok, ko) => { r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); });
  function open() {
    const r = indexedDB.open('trail-planning', 1);
    r.onupgradeneeded = () => ['docs', 'tracks', 'queue', 'meta'].forEach(n => r.result.createObjectStore(n));
    return req(r);
  }
  function tx(names, mode, fn) {
    return new Promise((ok, ko) => {
      const t = db.transaction(names, mode);
      let out;
      t.oncomplete = () => ok(out);
      t.onerror = t.onabort = () => ko(t.error || new Error('Stockage indisponible'));
      Promise.resolve(fn(...names.map(n => t.objectStore(n)))).then(v => { out = v; }, e => { try { t.abort(); } catch (x) {} ko(e); });
    });
  }
  async function entries(store) {
    const [k, v] = await Promise.all([req(store.getAllKeys()), req(store.getAll())]);
    return k.map((x, i) => [x, v[i]]);
  }

  /* ---------- comparaison ---------- */
  function canon(v) {
    if (v == null) return 'null';
    const o = {};
    Object.keys(v).sort().forEach(k => { if (!['id', '_h', '_n'].includes(k) && v[k] !== '' && v[k] != null) o[k] = v[k]; });
    return JSON.stringify(o);
  }
  const sigTrk = p => p?.trk ? JSON.stringify([p.trk.name, p.trk.L]) : null;
  const sigReal = p => p?.real ? JSON.stringify([p.real.name, p.real.T, p.real.L].concat(p.real.v || [])) : null;

  /* ---------- API du Sheet ---------- */
  class ApiError extends Error { constructor(kind, msg) { super(msg); this.kind = kind; } }
  async function api(fn, args, at) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 60000);
    let j;
    try {
      // text/plain : pas de requête CORS préalable, qu'Apps Script ne gère pas
      const r = await fetch(conf.url, {method: 'POST', headers: {'Content-Type': 'text/plain;charset=utf-8'}, body: JSON.stringify({key: conf.key, fn, args, at}), credentials: 'omit', cache: 'no-store', signal: ctl.signal});
      j = await r.json();
    } catch (e) { throw new ApiError('net', 'Sheet injoignable'); }
    finally { clearTimeout(t); }
    if (!j.ok) throw new ApiError(j.auth ? 'auth' : 'app', j.error || 'Erreur du Sheet');
    return j;
  }

  /* ---------- écriture locale ---------- */
  async function count() { queued = await tx(['queue'], 'readonly', q => req(q.count())); }
  function save(path, data, sig) {
    const at = lastAt = Math.max(Date.now(), lastAt + 1);
    const isT = path.startsWith('tracks/');
    editedAt[path] = at;
    if (!isT) seen[path] = canon(data);
    return tx([isT ? 'tracks' : 'docs', 'queue'], 'readwrite', (s, q) => {
      if (data === null) s.delete(path); else s.put(isT ? {s: data, sig} : data, path);
      q.put({at, data}, path);
    }).then(count).then(() => { L.change(); schedule(); });
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(() => sync(false), 1500); }

  /* ---------- envoi ---------- */
  function call(path, d, at) {
    const i = path.indexOf('/'), col = path.slice(0, i), id = path.slice(i + 1);
    if (col === 'config') return api('saveCfg', [JSON.stringify(d)], at);
    if (col === 'tracks') return d === null ? api('deleteTrack', [id], at) : api('saveTrack', [id, d], at);
    const fn = {plans: 'Plan', foods: 'Food', gear: 'Gear'}[col];
    return d === null ? api('delete' + fn, [id], at) : api('save' + fn, [id, JSON.stringify(d)], at);
  }
  async function push() {
    const bad = {};
    let firstErr = null, stale = false;
    for (;;) {
      const list = await tx(['queue'], 'readonly', entries);
      const next = list.filter(([p, e]) => bad[p] !== e.at).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [path, e] = next;
      try {
        const r = await call(path, e.data, e.at);
        if (r.skipped) { delete seen[path]; stale = true; } // le Sheet a plus récent : la relecture remplacera
        sentAt[path] = Date.now();
        await tx(['queue', 'tracks'], 'readwrite', async (q, t) => {
          const cur = await req(q.get(path));
          if (cur && cur.at === e.at) { q.delete(path); if (r.skipped && path.startsWith('tracks/')) t.delete(path); }
        });
        await count(); L.change();
      } catch (x) {
        if (x.kind !== 'app') throw x;
        bad[path] = e.at; firstErr = firstErr || x; // les autres modifications partent quand même
      }
    }
    return {bad: firstErr, stale};
  }

  /* ---------- relecture ---------- */
  async function pull() {
    const t0 = Date.now();
    const all = JSON.parse((await api('getAll', [])).data);
    const got = {};
    COLS.forEach(c => Object.entries(all[c] || {}).forEach(([id, v]) => { got[c + '/' + id] = v; }));
    if (Object.keys(all.cfg || {}).length) got['config/besoins'] = all.cfg;
    const recent = p => (editedAt[p] || 0) >= t0 || (sentAt[p] || 0) >= t0;
    const kept = await tx(['docs', 'queue'], 'readwrite', async (s, q) => {
      const waiting = new Set(await req(q.getAllKeys())), local = new Map(await entries(s));
      const keep = p => waiting.has(p) || recent(p);
      const strava = local.get('config/besoins')?.strava; // l'analyse Strava n'a pas de ligne dans le Sheet
      if (strava && got['config/besoins'] && !got['config/besoins'].strava) got['config/besoins'].strava = strava;
      Object.keys(got).forEach(p => { if (!keep(p)) s.put(got[p], p); });
      local.forEach((v, p) => { if (!(p in got) && p !== 'config/besoins' && !keep(p)) s.delete(p); });
      return waiting;
    });
    const diff = {};
    new Set([...Object.keys(got), ...Object.keys(seen)]).forEach(p => {
      if (kept.has(p) || recent(p) || (p === 'config/besoins' && !got[p])) return;
      const v = got[p] ?? null, c = canon(v);
      if (seen[p] === c) return;
      seen[p] = c; diff[p] = v;
    });
    last = Date.now();
    await tx(['meta'], 'readwrite', m => { m.put(last, 'last'); });
    if (Object.keys(diff).length) L.data(diff);
  }
  // Garde sur le téléphone toutes les traces utiles, pour les ouvrir sans réseau.
  async function pullTracks() {
    const want = new Map();
    const [docs, have, waiting] = await tx(['docs', 'tracks', 'queue'], 'readonly', async (d, t, q) => Promise.all([entries(d), entries(t), req(q.getAllKeys())]));
    docs.forEach(([p, v]) => {
      if (!p.startsWith('plans/')) return;
      const id = p.slice(6);
      if (sigTrk(v)) want.set('tracks/' + id, sigTrk(v));
      if (sigReal(v)) want.set('tracks/real:' + id, sigReal(v));
    });
    const mine = new Map(have);
    for (const p of mine.keys()) if (!want.has(p) && !waiting.includes(p)) await tx(['tracks'], 'readwrite', t => { t.delete(p); });
    for (const [p, sig] of want) {
      if (waiting.includes(p) || mine.get(p)?.sig === sig) continue;
      const t0 = Date.now(), s = (await api('getTrack', [p.slice(7)])).data;
      if (!s || (editedAt[p] || 0) >= t0) continue;
      await tx(['tracks'], 'readwrite', t => { t.put({s, sig}, p); });
      L.track(p.slice(7));
    }
  }

  /* ---------- synchro ---------- */
  async function sync(full) {
    if (!db || !conf || paused) return; // en Live : aucun réseau
    if (running) { again = again || full; return; }
    if (!navigator.onLine) { err = {kind: 'net'}; L.change(); return; }
    running = true; clearTimeout(timer); L.change();
    try {
      const {bad, stale} = await push();
      if (full || stale) { await pull(); await pullTracks(); }
      err = bad;
    } catch (e) { err = {kind: e.kind || 'app', message: e.message}; }
    running = false;
    try { await count(); } catch (e) {}
    L.change();
    if (again !== null) { const f = again; again = null; if (!err) sync(f); }
  }

  /* ---------- interface ---------- */
  return {
    async boot(listeners) {
      Object.assign(L, listeners);
      db = await open();
      const [docs, c, l] = await tx(['docs', 'meta'], 'readonly', async (d, m) => Promise.all([entries(d), req(m.get('conf')), req(m.get('last'))]));
      conf = c || null; last = l || 0;
      await count();
      const all = {};
      docs.forEach(([p, v]) => { seen[p] = canon(v); all[p] = v; });
      navigator.storage?.persist?.().catch(() => {});
      return all;
    },
    save, sync,
    pause(on) { paused = on; if (on) clearTimeout(timer); },
    async track(id) { // le téléphone d'abord, le Sheet sinon
      const h = await tx(['tracks'], 'readonly', t => req(t.get('tracks/' + id)));
      if (h) return h.s;
      if (!conf || !navigator.onLine) throw new ApiError('net', 'Trace pas encore sur le téléphone');
      return (await api('getTrack', [id])).data;
    },
    async tracks() { return (await tx(['tracks'], 'readonly', entries)).filter(([p]) => !p.startsWith('tracks/real:')).map(([p, v]) => [p.slice(7), v.s]); },
    async setConf(c) { conf = c; err = null; await tx(['meta'], 'readwrite', m => { m.put(c, 'conf'); }); L.change(); },
    conf: () => conf,
    status: () => ({conf: !!conf, queued, running, err, last}),
    sigTrk, sigReal
  };
})();
