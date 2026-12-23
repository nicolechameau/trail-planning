/**
 * Trail Planning : API JSON qui lit / écrit les données de l'app dans ce Google Sheet.
 * Onglets : Plans, Aliments, Besoins (réglages), Matériel, Traces (créé au premier GPX).
 */
const TABS = {plans: 'Plans', foods: 'Aliments', cfg: 'Besoins', tracks: 'Traces', gear: 'Matériel'};
const GEAR_HEAD = ['id', 'Catégorie', 'Type', 'Modèle', 'Poids (g)', 'Notes', 'Contenance (mL)'];
const EFFORTS = ['leger', 'modere', 'fort'];

// Libellés des réglages du modèle d'allure, écrits dans l'onglet Besoins.
const CFG_LABELS = {
  pace: 'Allure plat de référence (s/km)',
  fast: 'Scénario rapide (% plus rapide)',
  slow: 'Scénario lent (% plus lent)',
  tech: 'Malus technicité (% par niveau)',
  fatigue: 'Dégradation (% par heure après la 1re heure)',
  curve: 'Allure selon la pente (‰ ; s/km)',
  gmax: 'Glucose max (g/h)',
  fmax: 'Fructose max (g/h)'
};

/* ---------- API JSON ---------- */

const API = {
  getAll: getAll, getTrack: getTrack, savePlan: savePlan, deletePlan: deletePlan, saveTrack: saveTrack, deleteTrack: deleteTrack,
  saveFood: saveFood, deleteFood: deleteFood, saveGear: saveGear, deleteGear: deleteGear, saveCfg: saveCfg
};
const COL = {Plan: 'plans', Food: 'foods', Gear: 'gear', Track: 'tracks', Cfg: 'config'};

// À lancer une fois depuis l'éditeur : crée la clé secrète et l'affiche dans le journal. La relancer change la clé.
function creerCle() {
  const key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('API_KEY', key);
  console.log('Clé à coller dans Trail Planning > Réglages > Synchronisation : ' + key);
}

// Ouvrir l'adresse /exec dans un navigateur suffit pour vérifier le déploiement. Aucune donnée ici.
function doGet() { return json_({ok: true, app: 'Trail Planning'}); }

// Corps en text/plain : {key, fn, args, at}. « at » = heure de la modification sur l'appareil.
function doPost(e) {
  try {
    const q = JSON.parse(e.postData.contents);
    const props = PropertiesService.getScriptProperties(), key = props.getProperty('API_KEY');
    if (!key || q.key !== key) return json_({ok: false, auth: true, error: 'Clé refusée'});
    if (!Object.prototype.hasOwnProperty.call(API, q.fn)) return json_({ok: false, error: 'Fonction inconnue'});
    const args = q.args || [], m = /^(save|delete)(Plan|Food|Gear|Track|Cfg)$/.exec(q.fn);
    if (!m) return json_({ok: true, data: API[q.fn].apply(null, args)});
    // Conflit : la modification la plus récente gagne, même si elle arrive en premier.
    const mk = 'at:' + COL[m[2]] + '/' + (m[2] === 'Cfg' ? 'besoins' : args[0]), at = num_(q.at);
    if (at && num_(props.getProperty(mk)) > at) return json_({ok: true, skipped: true});
    API[q.fn].apply(null, args);
    if (at) props.setProperty(mk, String(at));
    return json_({ok: true});
  } catch (err) { return json_({ok: false, error: String(err && err.message || err)}); }
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ---------- Lecture ---------- */

function getAll() {
  ensurePlanCols_();
  const plans = {}, foods = {}, cfg = {}, gear = {};
  rows_(TABS.plans).forEach(function (r) {
    const id = String(r[0]);
    if (!id) return;
    let data = {};
    try { data = JSON.parse(r[5] || '{}'); } catch (e) {}
    if (Array.isArray(data)) data = {sections: data};
    data.name = String(r[1]);
    data.t = r[4] instanceof Date ? r[4].getTime() : num_(r[4]);
    data.date = day_(r[6]);
    plans[id] = data;
  });
  rows_(TABS.foods).forEach(function (r) {
    const id = String(r[0]);
    if (!id) return;
    foods[id] = {name: String(r[1]), kcal: num_(r[2]), c: num_(r[3]), p: num_(r[4]),
                 f: num_(r[5]), w: num_(r[6]), gp: num_(r[7]), pw: num_(r[8])};
  });
  rows_(TABS.cfg).forEach(function (r) {
    const k = String(r[0]);
    if (!k || k === 'Clé') return;
    if (EFFORTS.indexOf(k) >= 0) {
      cfg[k] = {kcal: num_(r[2]), c: num_(r[3]), p: num_(r[4]), f: num_(r[5]), w: num_(r[6])};
    } else if (CFG_LABELS[k]) {
      const v = r[2];
      if (typeof v === 'string' && /^[\[{]/.test(v)) { try { cfg[k] = JSON.parse(v); } catch (e) {} }
      else if (v !== '' && v != null) cfg[k] = num_(v);
    }
  });
  const gsh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(TABS.gear);
  if (gsh) rows_(TABS.gear).forEach(function (r) {
    const id = String(r[0]);
    if (!id) return;
    gear[id] = {c: String(r[1]), t: String(r[2]), name: String(r[3]), w: num_(r[4]), notes: String(r[5] == null ? '' : r[5]), cap: num_(r[6])};
  });
  return JSON.stringify({plans: plans, foods: foods, cfg: cfg, gear: gear});
}

function getTrack(id) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(TABS.tracks);
  if (!sh) return '';
  const r = rowOf_(sh, id);
  if (!r) return '';
  const vals = sh.getRange(r, 3, 1, Math.max(1, sh.getLastColumn() - 2)).getValues()[0];
  return vals.map(String).join('');
}

/* ---------- Écriture ---------- */

function savePlan(id, json) {
  const p = JSON.parse(json);
  const data = {};
  Object.keys(p).forEach(function (k) {
    if (['name', 't', 'date', '_h', '_n', 'id'].indexOf(k) < 0) data[k] = p[k];
  });
  const s = JSON.stringify(data);
  if (s.length > 49000) throw new Error('Plan trop volumineux : réduis le nombre de sections.');
  const row = [txt_(id), txt_(p.name), num_(p._h), num_(p._n), new Date(p.t || Date.now()), s, txt_(p.date || '')];
  ensurePlanCols_();
  return upsert_(TABS.plans, id, row);
}

function deletePlan(id) {
  remove_(TABS.plans, id);
  deleteTrack(id);
  deleteTrack('real:' + id);
  return true;
}

function saveTrack(id, str) {
  return locked_(function () {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName(TABS.tracks);
    if (!sh) {
      sh = ss.insertSheet(TABS.tracks);
      sh.appendRow(['id', 'Plan', 'Profil (ne pas modifier)']);
    }
    const chunks = [];
    for (let i = 0; i < str.length; i += 40000) chunks.push(txt_(str.slice(i, i + 40000)));
    const width = Math.max(chunks.length, sh.getLastColumn() - 2, 1);
    while (chunks.length < width) chunks.push('');
    const row = [txt_(id), ''].concat(chunks);
    const r = rowOf_(sh, id);
    if (r) sh.getRange(r, 1, 1, row.length).setValues([row]);
    else sh.appendRow(row);
    return true;
  });
}

function deleteTrack(id) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(TABS.tracks);
  if (!sh) return true;
  return locked_(function () {
    const r = rowOf_(sh, id);
    if (r) sh.deleteRow(r);
    return true;
  });
}

function saveFood(id, json) {
  const f = JSON.parse(json);
  const row = [txt_(id), txt_(f.name), num_(f.kcal), num_(f.c), num_(f.p), num_(f.f), num_(f.w), num_(f.gp), num_(f.pw)];
  head_(TABS.foods, 9, 'Poids portion (g)');
  return upsert_(TABS.foods, id, row);
}

function deleteFood(id) { return remove_(TABS.foods, id); }

function saveGear(id, json) {
  const g = JSON.parse(json);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss.getSheetByName(TABS.gear)) locked_(function () {
    if (!ss.getSheetByName(TABS.gear)) ss.insertSheet(TABS.gear).appendRow(GEAR_HEAD);
  });
  head_(TABS.gear, 7, 'Contenance (mL)');
  return upsert_(TABS.gear, id, [txt_(id), txt_(g.c), txt_(g.t), txt_(g.name), num_(g.w), txt_(g.notes || ''), num_(g.cap)]);
}

function deleteGear(id) {
  if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName(TABS.gear)) return true;
  return remove_(TABS.gear, id);
}

function saveCfg(json) {
  const c = JSON.parse(json);
  return locked_(function () {
    const sh = tab_(TABS.cfg);
    EFFORTS.forEach(function (e) {
      const v = c[e];
      if (!v) return;
      const r = rowOf_(sh, e);
      if (r) sh.getRange(r, 3, 1, 5).setValues([[num_(v.kcal), num_(v.c), num_(v.p), num_(v.f), num_(v.w)]]);
    });
    Object.keys(CFG_LABELS).forEach(function (k) {
      if (!(k in c)) return;
      const v = typeof c[k] === 'object' ? txt_(JSON.stringify(c[k])) : num_(c[k]);
      const r = rowOf_(sh, k);
      if (r) sh.getRange(r, 3).setValue(v);
      else sh.appendRow([txt_(k), CFG_LABELS[k], v]);
    });
    return true;
  });
}

/* ---------- Outils ---------- */

function ensurePlanCols_() {
  const sh = tab_(TABS.plans);
  if (String(sh.getRange(1, 7).getValue()) !== 'Date') sh.getRange(1, 7).setValue('Date');
}

function tab_(name) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error('Onglet introuvable : ' + name);
  return sh;
}

// Écrit l'en-tête d'une colonne ajoutée après coup, si elle manque.
function head_(name, col, label) {
  const sh = tab_(name);
  if (sh.getMaxColumns && sh.getMaxColumns() < col) sh.insertColumnsAfter(sh.getMaxColumns(), col - sh.getMaxColumns());
  if (!sh.getRange(1, col).getValue()) sh.getRange(1, col).setValue(label);
}

function rows_(name) {
  const sh = tab_(name), n = sh.getLastRow();
  return n < 2 ? [] : sh.getRange(2, 1, n - 1, sh.getLastColumn()).getValues();
}

function rowOf_(sh, id) {
  const n = sh.getLastRow();
  if (n < 2) return 0;
  const ids = sh.getRange(2, 1, n - 1, 1).getDisplayValues();
  for (let i = 0; i < ids.length; i++) if (ids[i][0] === id) return i + 2;
  return 0;
}

function upsert_(name, id, row) {
  return locked_(function () {
    const sh = tab_(name), r = rowOf_(sh, id);
    if (r) sh.getRange(r, 1, 1, row.length).setValues([row]);
    else sh.appendRow(row);
    return true;
  });
}

function remove_(name, id) {
  return locked_(function () {
    const sh = tab_(name), r = rowOf_(sh, id);
    if (r) sh.deleteRow(r);
    return true;
  });
}

function locked_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function day_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const s = String(v == null ? '' : v).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

// L'apostrophe force le texte : un nom comme « 2T2M » ou « =x » reste tel quel.
function txt_(v) { return "'" + String(v == null ? '' : v); }

function num_(v) { const x = Number(v); return isFinite(x) ? x : 0; }
