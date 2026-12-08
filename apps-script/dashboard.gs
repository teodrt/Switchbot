/**
 * Ritmo: web app che legge il foglio hub (SwitchBot, Garmin, Renpho) e mostra la dashboard.
 * Si apre con il link della distribuzione "App web" (Esegui come: me, Accesso: solo io).
 *
 * Proprietà dello script richieste: SHEET_ID.
 * File HTML richiesto nello stesso progetto: "ritmo" (apps-script/ritmo.html). Non può chiamarsi
 * "dashboard": Apps Script non accetta un file Script e uno HTML con lo stesso nome.
 */

const N_TZ = 'Europe/Madrid';
const N_DAYS = 400;   // notti mandate alla pagina
const N_RECENT_DAYS = 30;  // giorni di storico di casa mandati alla pagina (ultimi 7 a 10 minuti, prima medie orarie)
const N_RAW_DAYS = 7;

function doGet() {
  const t = HtmlService.createTemplateFromFile('ritmo');
  t.json = JSON.stringify(nData_()).replace(/</g, '\\u003c');
  t.branch = PropertiesService.getScriptProperties().getProperty('RITMO_BRANCH') || 'main';
  return t.evaluate()
    .setTitle('Ritmo')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

function nData_() {
  const id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!id) throw new Error('Proprietà dello script mancante: SHEET_ID');
  const ss = SpreadsheetApp.openById(id);
  // Il foglio può trasformare il testo in date ("2026-11-18") o in orari ("23:11"): qui tutto torna testo,
  // così nessuna riga e nessun orario viene scartato più avanti.
  const fmt = v => (v instanceof Date) ? Utilities.formatDate(v, N_TZ, 'yyyy-MM-dd HH:mm') : v;
  const cell = v => !(v instanceof Date) ? v : v.getFullYear() < 1900 ? Utilities.formatDate(v, N_TZ, 'HH:mm') : Utilities.formatDate(v, N_TZ, 'yyyy-MM-dd');
  const vals = sh => sh ? sh.getDataRange().getValues().map(r => [fmt(r[0])].concat(r.slice(1).map(cell))) : [];
  const S = { sb: vals(ss.getSheets()[0]) };
  ['Garmin', 'Renpho', 'Attivita', N_MOOD_TAB, 'Calendario', 'Meteo'].forEach(n => { S[n] = vals(ss.getSheetByName(n)); });
  const out = nAssemble_(S, Utilities.formatDate(new Date(), N_TZ, 'yyyy-MM-dd HH:mm'), nSettings_());
  try { out.engine = typeof eStatus_ === 'function' ? eStatus_() : null; } catch (e) { out.engine = null; }
  return out;
}

/**
 * Funzione pura: righe di tutte le schede -> DATA per l'app. La usano sia la web app (nData_) sia
 * l'anteprima live (tools/live-preview.py), così vedono sempre gli stessi dati.
 * S = { sb, Garmin, Renpho, Attivita, Umore, Calendario, Meteo } (righe con intestazione).
 */
function nAssemble_(S, now, settings) {
  const out = nBuild_(S.sb || [], S.Garmin || [], S.Renpho || [], now);
  out.activities = nActivities_(S.Attivita || []);
  out.mood = nMood_(S[N_MOOD_TAB] || []);
  nAway_(out, settings);
  out.settings = settings || {};
  out.calendar = nCal_(S.Calendario || []);
  out.weather = nMeteo_(S.Meteo || []);
  out.bedWindow = nBedWindow_(out.nights);
  return out;
}

/**
 * Notti fuori casa: l'aria della camera non è la tua notte, quindi non entra nei calcoli.
 * - casella "Fuori casa" (via) del check-in: confermata;
 * - camera vuota (CO2 ferma al livello dell'aria esterna tutta la notte, nEmptyRoom_): tolta anche senza casella,
 *   con away_auto, così l'app chiede conferma. "No, ero a casa" la salva in APP_SETTINGS.home e la notte torna a contare.
 */
function nAway_(out, settings) {
  const tagged = {}, home = {};
  (out.mood || []).forEach(m => { if ((m.tags || []).indexOf('via') >= 0) tagged[m.date] = true; });
  ((settings && settings.home) || []).forEach(d => { home[d] = true; });
  (out.nights || []).forEach(n => {
    if (tagged[n.date]) { n.away = true; n.air = null; }
    else if (!home[n.date] && nEmptyRoom_(n.air)) { n.away = true; n.away_auto = true; n.empty_co2 = n.air.co2_avg; n.air_auto = n.air; n.air = null; }
    if (n.away && out.nightSeries) delete out.nightSeries[n.date];
  });
  out.nights = (out.nights || []).filter(n => n.score !== undefined || n.air || n.away);
}

// Camera vuota: con qualcuno che dorme la CO2 sale sempre sopra l'aria esterna (~420 ppm), anche a finestre aperte
// (notti a casa con due finestre aperte: media 500-600, massimo 700). Ferma sotto 460 per tutta la notte = nessuno.
const N_EMPTY_CO2 = 460;
function nEmptyRoom_(a) { return !!(a && a.n >= 24 && typeof a.co2_max === 'number' && a.co2_max > 0 && a.co2_max <= N_EMPTY_CO2); }

/** Scheda Calendario -> { 'yyyy-MM-dd': { fisio, sera, last, n } } (giorno dell'impegno). */
function nCal_(rows) {
  const out = {};
  if (rows.length < 2) return out;
  const h = {}; rows[0].forEach((n, i) => { h[String(n).trim()] = i; });
  rows.slice(1).forEach(r => {
    const d = String(r[h.date] || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    out[d] = { fisio: +r[h.fisio] === 1, sera: +r[h.sera] === 1, last: String(r[h.fine_ultimo] || '').slice(0, 5), n: +r[h.eventi] || 0 };
  });
  return out;
}

/** Scheda Meteo -> { 'yyyy-MM-dd' (risveglio): { t, rh, p, dp, tmax } }. */
function nMeteo_(rows) {
  const out = {};
  if (rows.length < 2) return out;
  const h = {}; rows[0].forEach((n, i) => { h[String(n).trim()] = i; });
  const num = v => typeof v === 'number' && isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && isFinite(+v.replace(',', '.')) ? +v.replace(',', '.') : null);
  rows.slice(1).forEach(r => {
    const d = String(r[h.date] || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    out[d] = { t: num(r[h.t_notte]), rh: num(r[h.rh_notte]), p: num(r[h.p_notte]), dp: num(r[h.dp24]), tmax: num(r[h.t_max]) };
  });
  return out;
}

/**
 * La tua ora ideale per addormentarti: tra il 25° e il 75° percentile dell'ora delle tue notti migliori
 * (terzo più alto per sleep score, ultime 90 notti, almeno 14), larga tra 30 e 90 minuti, arrotondata a 5.
 * Con lo score medio delle notti dentro e fuori, e la serie di notti di fila dentro la finestra.
 */
function nBedWindow_(nights) {
  const bm = s => { if (!/^\d{2}:\d{2}$/.test(s || '')) return null; const m = +s.slice(0, 2) * 60 + +s.slice(3, 5); return m >= 720 ? m - 1440 : m; };
  const all = (nights || []).filter(n => typeof n.score === 'number' && bm(n.bed_start) !== null).slice(-90);
  if (all.length < 14) return null;
  const top = all.slice().sort((a, b) => b.score - a.score).slice(0, Math.max(5, Math.round(all.length / 3)));
  const q = (a, p) => { const s = a.slice().sort((x, y) => x - y), i = (s.length - 1) * p, lo = Math.floor(i); return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo); };
  const tb = top.map(n => bm(n.bed_start)), med = q(tb, .5);
  let a = q(tb, .25), b = q(tb, .75);
  if (b - a < 30) { a = med - 15; b = med + 15; }
  if (b - a > 90) { a = med - 45; b = med + 45; }
  a = Math.round(a / 5) * 5; b = Math.round(b / 5) * 5;
  const inside = n => { const m = bm(n.bed_start); return m >= a && m <= b; };
  const mean = xs => xs.length ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length * 10) / 10 : null;
  const ins = all.filter(inside), outs = all.filter(n => !inside(n));
  let streak = 0; for (let i = all.length - 1; i >= 0 && inside(all[i]); i--) streak++;
  const clock = m => { const x = ((m % 1440) + 1440) % 1440; return String(Math.floor(x / 60)).padStart(2, '0') + ':' + String(x % 60).padStart(2, '0'); };
  return { from: clock(a), to: clock(b), fromMin: a, toMin: b, nTop: top.length, nAll: all.length,
    inAvg: mean(ins.map(n => n.score)), outAvg: mean(outs.map(n => n.score)), inN: ins.length, outN: outs.length, streak: streak,
    last: all.slice(-7).map(n => ({ date: n.date, bed: n.bed_start, ok: inside(n) })) };
}

const N_MOOD_TAB = 'Umore';
const N_MOOD_HEADER = ['date', 'time', 'energy', 'mood', 'pain', 'note', 'tags'];
const N_TAGS = ['fisio', 'antidolorifico', 'alcol', 'caffe', 'cena', 'finestra', 'ufficio', 'te', 'via'];   // caselle del check-in (ieri e stanotte)
const N_EXPS = ['temp', 'co2', 'bed', 'caffe'];
const N_FEATURES = ['recovery', 'tonight'];   // parti dell'app che si possono nascondere   // esperimenti di 7 notti che l'app sa misurare

/** Impostazioni dell'utente salvate dall'app (es. data dell'operazione): proprietà APP_SETTINGS, mai nel repo. */
function nSettings_() {
  let st = {};
  try { st = JSON.parse(PropertiesService.getScriptProperties().getProperty('APP_SETTINGS') || '{}'); } catch (e) { st = {}; }
  if (!('op_date' in st) && (st.hide || []).indexOf('recovery') < 0) st.op_date = N_OP_DATE;
  if (!st.place) st.place = N_PLACE;
  return st;
}
// Data dell'operazione del proprietario del ramo main: messa nel codice pubblico con il suo consenso (19/11/2026),
// così l'app non la chiede. Si può cambiare dall'app ("giorno N ›"): il valore salvato in APP_SETTINGS ha la precedenza.
// Il ramo p2 della seconda persona non deve avere questa riga.
const N_OP_DATE = '2026-10-21';
// Città per il meteo del proprietario del ramo main (solo la città, coordinate del centro), con il suo consenso
// (25/11/2026). Una città scelta nell'app ha la precedenza. Il ramo p2 non deve avere questa riga.
const N_PLACE = { name: 'Barcellona', lat: 41.39, lon: 2.16 };

/** Attività sportive (scheda "Attivita"): [data, ora, tipo, nome, minuti, km, FC media, FC max, kcal, TE aerobico, TE anaerobico, carico, VO2max]. */
function nActivities_(rows) {
  if (rows.length < 2) return [];
  const h = {}; rows[0].forEach((n, i) => { h[String(n).trim()] = i; });
  const num = v => (typeof v === 'number' && isFinite(v)) ? v : (typeof v === 'string' && v.trim() !== '' && isFinite(+v.replace(',', '.')) ? +v.replace(',', '.') : null);
  const str = v => (v instanceof Date) ? Utilities.formatDate(v, N_TZ, 'yyyy-MM-dd') : String(v || '');
  return rows.slice(1).filter(r => /^\d{4}-\d{2}-\d{2}/.test(str(r[h.date]))).map(r => [
    str(r[h.date]).slice(0, 10), String(r[h.start] || '').slice(0, 5), String(r[h.type] || ''), String(r[h.name] || '').slice(0, 60),
    num(r[h.duration_min]), num(r[h.distance_km]), num(r[h.avg_hr]), nHr_(num(r[h.max_hr])), num(r[h.calories]),
    num(r[h.aerobic_te]), num(r[h.anaerobic_te]), num(r[h.training_load]), num(r[h.vo2max])]);
}

/** Battito oltre 200 = errore del sensore al polso: scartato. */
function nHr_(v) { return v !== null && v > 200 ? null : v; }

/** Check-in (scheda "Umore"): una riga per giorno. */
function nMood_(rows) {
  if (rows.length < 2) return [];
  const h = {}; rows[0].forEach((n, i) => { h[String(n).trim()] = i; });
  const str = v => (v instanceof Date) ? Utilities.formatDate(v, N_TZ, 'yyyy-MM-dd') : String(v || '');
  const num = v => (typeof v === 'number' && isFinite(v)) ? v : null;
  // La data può arrivare come testo "yyyy-MM-dd", come "yyyy-MM-dd HH:mm" (cella diventata data e formattata
  // da nData_) o come Date: si guarda solo il giorno, così nessun check-in viene scartato.
  return rows.slice(1).filter(r => /^\d{4}-\d{2}-\d{2}/.test(str(r[h.date]))).map(r => ({
    date: str(r[h.date]).slice(0, 10), time: String(r[h.time] || ''), energy: num(r[h.energy]), mood: num(r[h.mood]),
    pain: num(r[h.pain]), note: String(r[h.note] || '').slice(0, 280),
    tags: h.tags === undefined ? [] : String(r[h.tags] || '').split(',').map(t => t.trim()).filter(t => N_TAGS.indexOf(t) >= 0) }));
}

/**
 * Salva il check-in del giorno (chiamata dall'app con google.script.run).
 * Una riga per data: se esiste già la aggiorna. Restituisce la riga salvata.
 */
function ritmoSaveCheckin(c) {
  // Segnale di apertura dall'app (nessun dato salvato nel foglio Umore): versione e ora, per la diagnosi.
  if (c && c.ping) {
    PropertiesService.getScriptProperties().setProperty('APP_SEEN', JSON.stringify({
      at: Utilities.formatDate(new Date(), N_TZ, 'yyyy-MM-dd HH:mm'), release: String(c.release || '').slice(0, 40),
      ref: String(c.ref || '').slice(0, 12), view: String(c.view || '').slice(0, 20), w: Number(c.w) || null }));
    // Link dell'app di questa persona (dalla pagina che la contiene), per il pulsante nelle mail.
    const m = String(c.url || '').match(/^https:\/\/script\.google\.com\/(?:a\/[\w.-]+\/)?macros\/s\/[\w-]+\/(?:dev|exec)/);
    if (m) PropertiesService.getScriptProperties().setProperty('APP_URL', m[0]);
    return { ok: true };
  }
  // Impostazioni dall'app (nessun dato nel foglio): data dell'operazione ed esperimenti.
  if (c && c.settings) {
    const st = nSettings_(), s = c.settings, isDay = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
    if ('op_date' in s) { if (isDay(s.op_date)) st.op_date = s.op_date; else delete st.op_date; }
    if (s.city) {   // città per il meteo: posizione arrotondata, poi subito lo storico delle notti
      st.place = cxGeocode_(s.city);
      PropertiesService.getScriptProperties().setProperty('APP_SETTINGS', JSON.stringify(st));
      let weather = {};
      try { cxWeatherDaily(); weather = cxWeatherMap_(); } catch (e) { weather = {}; }
      return Object.assign({}, st, { weather: weather });
    }
    if (isDay(s.home_add)) st.home = (st.home || []).filter(d => d !== s.home_add).concat([s.home_add]).slice(-60);   // "ero a casa"
    if (s.weather_raw && st.place) {   // meteo scaricato dall'app (ripiego quando Open-Meteo rifiuta lo script)
      const j = s.weather_raw, h = j && j.hourly, ok = k => Array.isArray(h && h[k]) && h[k].length === h.time.length && h[k].every(v => v === null || typeof v === 'number');
      if (!h || !Array.isArray(h.time) || h.time.length > 24 * 100 || !h.time.every(t => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t)) ||
        !['temperature_2m', 'relative_humidity_2m', 'surface_pressure'].every(ok)) return { weather: null };
      const ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID'));
      cxWrite_(ss, CX_MET_TAB, CX_MET_HEADER, cxMeteoRows_({ hourly: h }, Utilities.formatDate(new Date(), N_TZ, "yyyy-MM-dd'T'HH:mm")), 1);
      return { weather: cxWeatherMap_() };
    }
    if ('hide' in s) st.hide = (s.hide || []).filter(x => N_FEATURES.indexOf(x) >= 0);   // riquadri che la persona non vuole vedere
    if (s.exp_start && N_EXPS.indexOf(s.exp_start.id) >= 0 && isDay(s.exp_start.start))
      st.exps = (st.exps || []).filter(e => e.start !== s.exp_start.start).concat([{ id: s.exp_start.id, start: s.exp_start.start }]).slice(-12);
    if (s.exp_stop && isDay(s.exp_stop)) st.exps = (st.exps || []).map(e => e.start === s.exp_stop && !e.stop ? { id: e.id, start: e.start, stop: Utilities.formatDate(new Date(), N_TZ, 'yyyy-MM-dd') } : e);
    PropertiesService.getScriptProperties().setProperty('APP_SETTINGS', JSON.stringify(st));
    return st;
  }
  const day = Utilities.formatDate(new Date(), N_TZ, 'yyyy-MM-dd');
  const date = (c && /^\d{4}-\d{2}-\d{2}$/.test(c.date || '')) ? c.date : day;
  const int = (v, a, b) => { const x = Math.round(Number(v)); return isFinite(x) && x >= a && x <= b ? x : ''; };
  const row = [date, Utilities.formatDate(new Date(), N_TZ, 'HH:mm'), int(c && c.energy, 1, 5), int(c && c.mood, 1, 5),
    int(c && c.pain, 0, 10), String((c && c.note) || '').replace(/[\r\n]+/g, ' ').slice(0, 280),
    ((c && c.tags) || []).filter(t => N_TAGS.indexOf(t) >= 0).join(',')];
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID'));
    const sh = ss.getSheetByName(N_MOOD_TAB) || ss.insertSheet(N_MOOD_TAB);
    sh.getRange('A:B').setNumberFormat('@');
    if (sh.getLastRow() === 0) sh.appendRow(N_MOOD_HEADER);
    else if (sh.getLastColumn() < N_MOOD_HEADER.length) sh.getRange(1, 1, 1, N_MOOD_HEADER.length).setValues([N_MOOD_HEADER]);
    const i = eKeys_(sh).indexOf(date);
    if (i >= 0) sh.getRange(i + 2, 1, 1, row.length).setValues([row]); else eAppend_(sh, [row], 2);
  } finally { lock.releaseLock(); }
  return { date: row[0], time: row[1], energy: row[2] === '' ? null : row[2], mood: row[3] === '' ? null : row[3],
    pain: row[4] === '' ? null : row[4], note: row[5], tags: row[6] ? row[6].split(',') : [] };
}

/** Funzione pura (provabile fuori da Apps Script): righe delle tre schede -> dati per la pagina. */
function nBuild_(sbRows, gRows, rRows, now) {
  const num = v => {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v === 'string' && v.trim() !== '') { const x = Number(v.replace(',', '.')); return isFinite(x) ? x : null; }
    return null;
  };
  const idx = rows => {
    const h = {}; (rows[0] || []).forEach((name, i) => { h[String(name).trim()] = i; }); return h;
  };
  // minuti "assoluti" trattando l'ora locale come UTC (basta per confronti e differenze)
  const absMin = (day, hm) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10),
    +hm.slice(0, 2), +hm.slice(3, 5)) / 60000;
  const prevDay = d => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) - 86400000)
    .toISOString().slice(0, 10);
  const isDay = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s);

  // --- SwitchBot: letture valide (umidità > 0) ---
  const hs = idx(sbRows);
  const air = [];
  let latest = null, latestHub = null;
  for (let i = 1; i < sbRows.length; i++) {
    const r = sbRows[i], ts = r[hs.timestamp];
    if (!isDay(ts) || ts.length < 16) continue;
    const rh = num(r[hs.rh_pct]);
    if (rh && rh > 0) {
      const p = { t: absMin(ts.slice(0, 10), ts.slice(11, 16)), ts: ts.slice(0, 16),
        co2: num(r[hs.co2_ppm]), temp: num(r[hs.temp_c]), rh: rh, bat: num(r[hs.battery]),
        htemp: hs.hub_temp_c === undefined ? null : num(r[hs.hub_temp_c]),
        hrh: hs.hub_rh_pct === undefined ? null : num(r[hs.hub_rh_pct]) };
      air.push(p); latest = p;
    }
    if (hs.hub_rh_pct !== undefined && num(r[hs.hub_rh_pct])) {
      latestHub = { ts: ts.slice(0, 16), temp: num(r[hs.hub_temp_c]), rh: num(r[hs.hub_rh_pct]),
        light: num(r[hs.hub_light]) };
    }
  }

  // --- Garmin: una riga per data (data del risveglio) ---
  const hg = idx(gRows);
  const garmin = {};
  const gv = (r, k) => (hg[k] === undefined ? null : num(r[hg[k]]));
  const gs = (r, k) => (hg[k] === undefined || r[hg[k]] === null ? '' : String(r[hg[k]]));
  for (let i = 1; i < gRows.length; i++) {
    const r = gRows[i], d = r[hg.date];
    if (!isDay(d)) continue;
    garmin[d.slice(0, 10)] = {
      score: gv(r, 'sleep_score'), sleep_h: gv(r, 'sleep_h'), deep: gv(r, 'deep_min'),
      light: gv(r, 'light_min'), rem: gv(r, 'rem_min'), awake: gv(r, 'awake_min'),
      awake_count: gv(r, 'awake_count'), bed_start: gs(r, 'bed_start'), bed_end: gs(r, 'bed_end'),
      hr: gv(r, 'sleep_hr_avg'), resp: gv(r, 'resp_avg'), spo2: gv(r, 'spo2_avg'),
      hrv: gv(r, 'hrv_night_ms'), hrv_week: gv(r, 'hrv_weekly_ms'), hrv_status: gs(r, 'hrv_status'),
      rhr: gv(r, 'rhr'), bb_wake: gv(r, 'bb_wake'), stress: gv(r, 'stress_avg'), steps: gv(r, 'steps')
    };
  }

  // Passi e stress del giorno sono parziali finché il giorno non è finito e Garmin non l'ha riletto: la riga di oggi
  // (arriva al mattino) e quella di ieri se la riga di oggi non è ancora arrivata. Si tolgono dai calcoli.
  const todayG = now.slice(0, 10);
  Object.keys(garmin).forEach(d => {
    if (d >= todayG || (d === prevDay(todayG) && !garmin[todayG])) {
      const g = garmin[d];
      if (g.steps !== null || g.stress !== null) { g.day_partial = true; g.steps_so_far = g.steps; g.steps = null; g.stress = null; }
    }
  });

  // Finestra di sonno della notte che finisce il giorno d: orari Garmin, altrimenti 23:00-07:30.
  const windowOf = d => {
    const g = garmin[d];
    const ok = s => /^\d{2}:\d{2}$/.test(s || '');
    if (g && ok(g.bed_start) && ok(g.bed_end)) {
      const startDay = +g.bed_start.slice(0, 2) >= 12 ? prevDay(d) : d;
      return { start: absMin(startDay, g.bed_start), end: absMin(d, g.bed_end), fromGarmin: true };
    }
    return { start: absMin(prevDay(d), '23:00'), end: absMin(d, '07:30'), fromGarmin: false };
  };

  const airStats = d => {
    const w = windowOf(d);
    const pts = air.filter(p => p.t >= w.start && p.t <= w.end && p.co2 !== null);
    if (pts.length < 6) return null;
    const avg = a => a.reduce((s, x) => s + x, 0) / a.length;
    const co2 = pts.map(p => p.co2);
    const peak = pts.reduce((a, b) => (b.co2 > a.co2 ? b : a));
    return {
      co2_avg: Math.round(avg(co2)), co2_max: peak.co2, co2_max_at: peak.ts.slice(11, 16),
      over1000_min: pts.filter(p => p.co2 > 1000).length * 10,
      temp_avg: Math.round(avg(pts.map(p => p.temp)) * 10) / 10,
      rh_avg: Math.round(avg(pts.map(p => p.rh))), n: pts.length
    };
  };

  // Date da considerare: tutte quelle Garmin più quelle con dati della camera.
  const today = now.slice(0, 10);
  const dates = {};
  Object.keys(garmin).forEach(d => { dates[d] = true; });
  air.forEach(p => { const d = p.ts.slice(0, 10); if (d <= today) dates[d] = true; });
  const sorted = Object.keys(dates).sort().slice(-N_DAYS);
  const nights = sorted.map(d => Object.assign({ date: d }, garmin[d] || {}, { air: airStats(d) }))
    .filter(n => n.score !== undefined || n.air);

  // Ultima notte: oggi se la camera ha dati della notte, altrimenti l'ultima data Garmin.
  let last = nights.length ? nights[nights.length - 1] : null;
  for (let i = nights.length - 1; i >= 0; i--) {
    if (nights[i].air || nights[i].score !== undefined) { last = nights[i]; break; }
  }
  let series = [], win = null;
  if (last) {
    win = windowOf(last.date);
    const from = absMin(prevDay(last.date), '22:00'), to = absMin(last.date, '10:00');
    series = air.filter(p => p.t >= from && p.t <= to).map(p => [p.t - from, p.co2, p.temp, p.rh]);
    win = { start: win.start - from, end: win.end - from, fromGarmin: win.fromGarmin };
  }

  // --- Renpho ---
  const hr = idx(rRows);
  const body = [];
  for (let i = 1; i < rRows.length; i++) {
    const r = rRows[i], d = r[hr.date];
    if (!isDay(d)) continue;
    const w = num(r[hr.weight_kg]);
    if (!w) continue;
    body.push({ date: d.slice(0, 10), w: w, fat: num(r[hr.bodyfat_pct]), water: num(r[hr.water_pct]),
      muscle: num(r[hr.muscle]), bone: num(r[hr.bone]), visfat: num(r[hr.visfat]), bmi: num(r[hr.bmi]) });
  }
  body.sort((a, b) => (a.date < b.date ? -1 : 1));

  // Curve di ogni notte con dati della camera (22:00-10:00): [minuti dalle 22, CO2, temperatura].
  const nightSeries = {};
  nights.forEach(n => {
    if (!n.air) return;
    const from = absMin(prevDay(n.date), '22:00'), to = absMin(n.date, '10:00');
    const w = windowOf(n.date);
    nightSeries[n.date] = { win: [w.start - from, w.end - from],
      pts: air.filter(p => p.t >= from && p.t <= to).map(p => [p.t - from, p.co2, p.temp]) };
  });
  // Ultimi giorni di letture grezze di casa: [minuti assoluti, CO2, temp, umidità, temp e umidità seconda stanza].
  const lastT = air.length ? air[air.length - 1].t : 0;
  const cutRaw = lastT - N_RAW_DAYS * 1440, hours = {};
  air.filter(p => p.t >= lastT - N_RECENT_DAYS * 1440 && p.t < cutRaw).forEach(p => { const k = Math.floor(p.t / 60) * 60; (hours[k] = hours[k] || []).push(p); });
  const mean = (a, f) => { const v = a.map(f).filter(x => typeof x === 'number' && isFinite(x)); return v.length ? Math.round(v.reduce((s, x) => s + x, 0) / v.length * 10) / 10 : null; };
  const recent = Object.keys(hours).map(Number).sort((a, b) => a - b)
    .map(k => [k, mean(hours[k], p => p.co2), mean(hours[k], p => p.temp), mean(hours[k], p => p.rh), mean(hours[k], p => p.htemp), mean(hours[k], p => p.hrh)])
    .concat(air.filter(p => p.t >= cutRaw).map(p => [p.t, p.co2, p.temp, p.rh, p.htemp, p.hrh]));

  return { now: now, last: last, series: series, win: win, nights: nights, body: body,
    nightSeries: nightSeries, recent: recent,
    room: latest ? { ts: latest.ts, co2: latest.co2, temp: latest.temp, rh: latest.rh, bat: latest.bat } : null,
    hub: latestHub };
}

/**
 * Promemoria del check-in, appena sveglio: il pianificatore lo prova dalle 7 ogni 10 minuti. Manda la mail quando
 * Garmin ha importato la notte appena passata (cioè dopo il risveglio e la sincronizzazione dell'orologio), oppure
 * alle 12 se la notte non arriva. Una mail al giorno al massimo, e niente se il check-in è già fatto.
 * Il link è quello della propria app: RITMO_URL se impostata, altrimenti APP_URL salvata dall'app all'apertura.
 */
function nCheckinReminder() {
  const p = PropertiesService.getScriptProperties();
  const today = Utilities.formatDate(new Date(), N_TZ, 'yyyy-MM-dd'), hm = Utilities.formatDate(new Date(), N_TZ, 'HH:mm');
  if (p.getProperty('REMINDER_DAY') === today) return false;
  const ss = SpreadsheetApp.openById(p.getProperty('SHEET_ID'));
  const sh = ss.getSheetByName(N_MOOD_TAB);
  if (sh && eKeys_(sh).indexOf(today) >= 0) { p.setProperty('REMINDER_DAY', today); return false; }
  let night = null;
  try {
    const g = ss.getSheetByName('Garmin');
    const i = g ? eKeys_(g).indexOf(today) : -1;
    if (i >= 0) { const r = g.getRange(i + 2, 1, 1, 10).getValues()[0]; if (r[1] !== '' && r[1] !== null) night = { score: r[1], h: r[2], end: r[9] instanceof Date ? Utilities.formatDate(r[9], N_TZ, 'HH:mm') : String(r[9] || '') }; }
  } catch (e) { night = null; }
  if (!night && hm < '12:00') return false;   // non ancora sveglio (o orologio non sincronizzato): si riprova
  const url = p.getProperty('RITMO_URL') || p.getProperty('APP_URL') || '';
  const hrs = typeof night?.h === 'number' ? Math.floor(night.h) + 'h ' + String(Math.round((night.h % 1) * 60)).padStart(2, '0') : '';
  MailApp.sendEmail({ to: Session.getEffectiveUser().getEmail(), subject: 'Ritmo · buongiorno, com\'è andata?', name: 'Ritmo',
    htmlBody: '<div style="font-family:-apple-system,Segoe UI,sans-serif;font-size:15px;color:#1d2433">' +
      (night ? '<p>Buongiorno. Stanotte: sleep score <b>' + night.score + '</b>' + (hrs ? ', <b>' + hrs + '</b> di sonno' : '') + (night.end ? ', sveglia alle ' + night.end : '') + '.</p>' : '') +
      '<p>Fai il check-in di oggi: energia, umore, dolore e cosa hai fatto ieri. Bastano 10 secondi.</p>' +
      (url ? '<p><a href="' + url + '" style="display:inline-block;background:#ff6a2b;color:#fff;text-decoration:none;padding:12px 22px;border-radius:12px;font-weight:600">Apri Ritmo e fai il check-in</a></p>' : '<p>Apri Ritmo dal tuo link.</p>') + '</div>' });
  p.setProperty('REMINDER_DAY', today);
  return true;
}

/** Per il pianificatore: il promemoria di oggi è chiuso (mandato o non necessario). */
function nReminderDone_() {
  return PropertiesService.getScriptProperties().getProperty('REMINDER_DAY') === Utilities.formatDate(new Date(), N_TZ, 'yyyy-MM-dd');
}
