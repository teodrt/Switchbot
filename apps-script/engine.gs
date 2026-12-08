/**
 * Pianificatore di Ritmo. Scaricato ed eseguito dal motore fisso (motore.gs) a ogni ritmoTick,
 * cioè ogni 10 minuti. Decide quali lavori sono dovuti, esegue le operazioni una tantum
 * (migrazioni) e tiene in ordine i trigger. Per aggiungere un lavoro o una migrazione basta
 * modificare questo file su main: non serve toccare il progetto Apps Script.
 */

const E_TZ = 'Europe/Madrid';

// Lavori ricorrenti. every: ogni giro (10 minuti); daily: una volta al giorno dopo l'ora indicata;
// weekly: [giorno ISO 1 = lunedì, ora]. until: funzione che dice se il lavoro ha trovato quello che
// cercava; se no si riprova ogni retryMin minuti fino a giveUp (poi il giorno è chiuso comunque).
const E_JOBS = [
  { id: 'switchbot', fn: 'logReading', every: true },
  { id: 'air', fn: 'airSync', every: true },
  { id: 'garmin', fn: 'garminDaily', daily: '07:30', until: 'gHasToday_', retryMin: 30, giveUp: '13:00' },
  { id: 'calendar', fn: 'cxCalendarDaily', daily: '06:30' },       // fisio e serate dal calendario (giorni finiti)
  { id: 'meteo', fn: 'cxWeatherDaily', daily: '07:15' },           // meteo della notte appena passata
  { id: 'evening', fn: 'wkEvening', daily: '21:30' },              // mail della sera: aria, cosa fare, ora ideale
  { id: 'reminder', fn: 'nCheckinReminder', daily: '07:00', until: 'nReminderDone_', retryMin: 10, giveUp: '12:30' },
  { id: 'renpho', fn: 'renphoDaily', daily: '11:00' },
  { id: 'report', fn: 'ritmoReportWeekly', weekly: [1, '08:40'] }
];

// Operazioni una tantum: girano una volta sola, al primo giro utile, una per giro.
const E_MIGRATIONS = [
  { id: '2026-11-17-attivita-3-anni', fn: 'garminActivitiesBackfill' },
  { id: '2026-11-18-storico-garmin', fn: 'eBackfillGarmin_' },   // per una nuova installazione: 90 notti
  { id: '2026-11-18-storico-renpho', fn: 'eBackfillRenpho_' },   // e tutte le pesate (no-op se ci sono già)
  { id: '2026-11-19-date-come-testo', fn: 'eFixDates_' },         // celle data diventate Date -> testo yyyy-MM-dd
  { id: '2026-12-08-test-notte-scorsa', fn: 'eTestNightLog_' }    // controllo della notte 23-7 nel registro
];

/** Riscrive come testo "yyyy-MM-dd" le date che il foglio ha trasformato in valori data (non cancella niente). */
function eFixDates_() {
  const ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID'));
  [['Umore', 1], ['Garmin', 1], ['Renpho', 1], ['Attivita', 2]].forEach(t => {
    const sh = ss.getSheetByName(t[0]); if (!sh || sh.getLastRow() < 2) return;
    const rg = sh.getRange(2, t[1], sh.getLastRow() - 1, 1), v = rg.getValues();
    if (!v.some(r => r[0] instanceof Date)) return;
    rg.setNumberFormat('@');
    rg.setValues(v.map(r => [r[0] instanceof Date ? Utilities.formatDate(r[0], E_TZ, 'yyyy-MM-dd') : r[0]]));
    eLog_('date sistemate come testo nella scheda ' + t[0]);
  });
}

/** Storico Garmin solo se la scheda è quasi vuota (nuova installazione). */
function eBackfillGarmin_() {
  const sh = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID')).getSheetByName(GARMIN_TAB);
  if (!sh || sh.getLastRow() < 30) garminBackfill();
}

/** Storico Renpho solo se ci sono le credenziali e la scheda è quasi vuota. */
function eBackfillRenpho_() {
  const p = PropertiesService.getScriptProperties();
  if (!p.getProperty('RENPHO_EMAIL')) return;
  const sh = SpreadsheetApp.openById(p.getProperty('SHEET_ID')).getSheetByName(RENPHO_TAB);
  if (!sh || sh.getLastRow() < 5) renphoBackfill();
}

function ritmoEngineTick_() {
  const p = PropertiesService.getScriptProperties();
  const now = new Date();
  const day = Utilities.formatDate(now, E_TZ, 'yyyy-MM-dd');
  const hm = Utilities.formatDate(now, E_TZ, 'HH:mm');
  const isoDow = +Utilities.formatDate(now, E_TZ, 'u');
  eEnsureTriggers_();

  E_JOBS.forEach(j => {
    const doneKey = 'JOB_' + j.id, failKey = 'JOBFAIL_' + j.id;
    let due = false;
    if (j.every) due = true;
    else if (j.daily) due = hm >= j.daily && p.getProperty(doneKey) !== day;
    else if (j.weekly) due = isoDow === j.weekly[0] && hm >= j.weekly[1] && p.getProperty(doneKey) !== day;
    if (!due) return;
    if (!j.every && Date.now() - +(p.getProperty(failKey) || 0) < 3600 * 1000) return;   // riprova dopo un'ora
    const nextKey = 'JOBNEXT_' + j.id;
    if (j.until && Date.now() < +(p.getProperty(nextKey) || 0)) return;
    try {
      globalThis[j.fn]();
      if (j.until && !globalThis[j.until]() && hm < j.giveUp) {
        p.setProperty(nextKey, String(Date.now() + j.retryMin * 60 * 1000));   // dati non ancora arrivati: si riprova
      } else if (!j.every) { p.setProperty(doneKey, day); p.deleteProperty(nextKey); eLog_('ok ' + j.id); }
      p.deleteProperty(failKey);
    } catch (e) {
      p.setProperty(failKey, String(Date.now()));
      // Permesso Google mancante (es. mail mai autorizzata): riprovare ogni ora non serve, si chiude il giorno
      // con un solo messaggio che dice cosa fare.
      if (!j.every && /autorizzazion|permission|authoriz/i.test(e.message)) {
        p.setProperty(doneKey, day);
        eLog_('serve un permesso per ' + j.id + ': nello script esegui ritmoAutorizza una volta');
      } else eLog_('errore ' + j.id + ': ' + e.message);
    }
  });

  const done = JSON.parse(p.getProperty('MIGRATIONS_DONE') || '[]');
  const next = E_MIGRATIONS.find(m => done.indexOf(m.id) < 0);
  if (next && Date.now() - +(p.getProperty('MIGFAIL_' + next.id) || 0) > 3600 * 1000) {
    try {
      globalThis[next.fn]();
      done.push(next.id); p.setProperty('MIGRATIONS_DONE', JSON.stringify(done));
      p.deleteProperty('MIGFAIL_' + next.id);
      eLog_('migrazione fatta: ' + next.id);
    } catch (e) {
      p.setProperty('MIGFAIL_' + next.id, String(Date.now()));
      eLog_('migrazione fallita ' + next.id + ': ' + e.message);
    }
  }
  p.setProperty('ENGINE_LAST', Utilities.formatDate(new Date(), E_TZ, 'yyyy-MM-dd HH:mm'));
  try { eWriteStatus_(); } catch (e) { eLog_('errore scheda Motore: ' + e.message); }
}

/**
 * Scheda "Motore" del foglio: stato leggibile da fuori (anche da Claude col connettore Drive),
 * così la diagnosi non richiede di aprire l'app. Nessuna chiave o credenziale qui.
 */
function eWriteStatus_() {
  const p = PropertiesService.getScriptProperties();
  const ss = SpreadsheetApp.openById(p.getProperty('SHEET_ID'));
  const sh = ss.getSheetByName('Motore') || ss.insertSheet('Motore');
  let url = '';
  try { url = ScriptApp.getService().getUrl() || ''; } catch (e) { url = ''; }
  const seen = JSON.parse(p.getProperty('APP_SEEN') || 'null');
  const st = eStatus_();
  const count = name => { const t = ss.getSheetByName(name); return t ? Math.max(0, t.getLastRow() - 1) : 0; };
  const rows = [
    ['voce', 'valore'],
    ['ultimo giro del motore', st.last],
    ['versione del codice (md5)', st.code],
    ['codice aggiornato il', st.updated],
    ['migrazioni fatte', p.getProperty('MIGRATIONS_DONE') || '[]'],
    ['trigger', ScriptApp.getProjectTriggers().map(t => t.getHandlerFunction()).join(', ')],
    ['link web app (servizio)', url],
    ['app aperta l\'ultima volta', seen ? seen.at : 'mai (con la versione che segnala)'],
    ['versione app aperta', seen ? (seen.release + ' · ' + seen.ref) : ''],
    ['sezione e larghezza schermo', seen ? (seen.view + ' · ' + (seen.w || '') + ' px') : ''],
    ['righe SwitchBot', count(ss.getSheets()[0].getName())],
    ['righe Garmin', count('Garmin')], ['righe Attivita', count('Attivita')], ['righe Renpho', count('Renpho')], ['righe Umore', count('Umore')],
    ['aria camera adesso', eAirNow_(ss)],
    ['aria camera notte scorsa', eAirNight_(ss)],
    ['notte scorsa calcolata il', Utilities.formatDate(new Date(), E_TZ, 'yyyy-MM-dd HH:mm')],
    ['errori recenti', st.errors.map(e => e[0] + ' ' + e[1]).join(' | ')],
    ['registro', st.log.map(e => e[0] + ' ' + e[1]).join(' | ')]
  ];
  sh.clearContents();
  sh.getRange(1, 1, rows.length, 2).setValues(rows.map(r => [String(r[0]), String(r[1])]));
}

/** Tiene un solo trigger: ritmoTick ogni 10 minuti. Rimuove quelli vecchi (logReading, garminDaily...). */
function eEnsureTriggers_() {
  const all = ScriptApp.getProjectTriggers();
  const ticks = all.filter(t => t.getHandlerFunction() === 'ritmoTick');
  all.filter(t => t.getHandlerFunction() !== 'ritmoTick').forEach(t => ScriptApp.deleteTrigger(t));
  ticks.slice(1).forEach(t => ScriptApp.deleteTrigger(t));
  if (!ticks.length) ScriptApp.newTrigger('ritmoTick').timeBased().everyMinutes(10).create();
}

/**
 * Chiavi della colonna A (date o id) come testo 'yyyy-MM-dd'. Una cella che il foglio ha trasformato
 * in data viene riconosciuta lo stesso, così non si creano righe doppie.
 */
function eKeys_(sh) {
  const n = sh.getLastRow() - 1;
  if (n <= 0) return [];
  return sh.getRange(2, 1, n, 1).getValues().map(r => r[0] instanceof Date ? Utilities.formatDate(r[0], E_TZ, 'yyyy-MM-dd') : String(r[0]));
}

/** Aggiunge righe in fondo con le prime textCols colonne in formato testo (prima di scrivere, non dopo). */
function eAppend_(sh, rows, textCols) {
  if (!rows.length) return;
  const r0 = sh.getLastRow() + 1, need = r0 + rows.length - 1 - sh.getMaxRows();
  if (need > 0) sh.insertRowsAfter(sh.getMaxRows(), need);
  sh.getRange(r0, 1, rows.length, textCols).setNumberFormat('@');
  sh.getRange(r0, 1, rows.length, rows[0].length).setValues(rows);
}

/** Registro breve del motore (ultime 30 righe), mostrato nell'app. */
function eLog_(msg) {
  const p = PropertiesService.getScriptProperties();
  const log = JSON.parse(p.getProperty('ENGINE_LOG') || '[]');
  log.push([Utilities.formatDate(new Date(), E_TZ, 'yyyy-MM-dd HH:mm'), String(msg).slice(0, 200)]);
  p.setProperty('ENGINE_LOG', JSON.stringify(log.slice(-30)));
}

/** Stato del motore per l'app. */
function eStatus_() {
  const p = PropertiesService.getScriptProperties();
  const log = JSON.parse(p.getProperty('ENGINE_LOG') || '[]');
  return { last: p.getProperty('ENGINE_LAST') || '', code: p.getProperty('RITMO_MD5') || '', updated: p.getProperty('RITMO_UPDATED') || '',
    errors: log.filter(l => /errore|fallita/.test(l[1])).slice(-5), log: log.slice(-8) };
}

/**
 * Righe valide del log SwitchBot degli ultimi `hours`, per la scheda Motore e la mail della sera:
 * [timestamp "yyyy-MM-dd HH:mm", temperatura, umidità, CO2]. Una cella vuota non vale 0: la riga si scarta
 * (sensore che ha perso l'Hub, risposta di errore). Il timestamp è testo; se il foglio l'ha trasformato in data
 * si riporta a testo nel fuso di Madrid, così i confronti tra stringhe restano giusti.
 */
function eAirRows_(ss, hours) {
  const sh = ss.getSheets()[0], n = Math.min(sh.getLastRow() - 1, Math.ceil(hours * 12) + 12);   // margine per letture ogni 5 minuti
  if (n <= 0) return [];
  const since = Utilities.formatDate(new Date(Date.now() - hours * 3600000), E_TZ, 'yyyy-MM-dd HH:mm');
  const num = v => (v === '' || v === null || v === undefined) ? NaN : Number(v);
  return sh.getRange(sh.getLastRow() - n + 1, 1, n, 4).getValues()
    .map(r => [r[0] instanceof Date ? Utilities.formatDate(r[0], E_TZ, 'yyyy-MM-dd HH:mm') : String(r[0]).slice(0, 16), num(r[1]), num(r[2]), num(r[3])])
    .filter(r => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(r[0]) && r[0] >= since && isFinite(r[1]) && r[2] > 0 && r[3] > 0);
}

/** "2026-11-25 08:35 · 19,5 °C · 52 % · CO2 534 ppm": l'ultima lettura valida, per chi legge il foglio da fuori. */
function eAirNow_(ss) {
  const r = eAirRows_(ss, 2).pop();
  return r ? r[0] + ' · ' + String(r[1]).replace('.', ',') + ' °C · ' + r[2] + ' % · CO2 ' + r[3] + ' ppm' : 'nessuna lettura valida nelle ultime 2 ore';
}

/** Finestra della notte (ora di Madrid): dalle 23 alle 7. Dalle 7 in poi "la notte scorsa" è quella appena finita. */
const E_NIGHT_FROM = '23:00', E_NIGHT_TO = '07:00';

/**
 * Quale notte è "la scorsa" in un dato istante: { start, end } come "yyyy-MM-dd" (sera e mattina).
 * Prima delle 7 è la notte precedente (quella di stanotte non è ancora finita), dalle 7 in poi quella appena finita.
 * Il giorno prima si calcola sulla data di testo (cxPrevDay_), quindi niente errori a cambio di mese, anno o ora legale.
 */
function eNightFor_(now) {
  const day = Utilities.formatDate(now, E_TZ, 'yyyy-MM-dd'), hm = Utilities.formatDate(now, E_TZ, 'HH:mm');
  const end = hm >= E_NIGHT_TO ? day : cxPrevDay_(day);
  return { start: cxPrevDay_(end), end: end };
}

/** "notte 07/08 · CO2 media 411 ppm, minima 400, massima 418 alle 01:25, sopra 1000 per 0 min, sopra 1400 per 0 min · ..." */
function eAirNight_(ss) {
  const s = eAirNightStats_(ss), f1 = v => String(v).replace('.', ',');
  const label = 'notte ' + s.start.slice(8) + '/' + s.end.slice(8);
  if (!s.n) return 'nessuna lettura valida per la ' + label + ' (' + E_NIGHT_FROM + '-' + E_NIGHT_TO + ')';
  return label + ' · CO2 media ' + s.co2Avg + ' ppm, minima ' + s.co2Min + ', massima ' + s.co2Max + ' alle ' + s.peakAt +
    ', sopra 1000 per ' + s.over1000 + ' min, sopra 1400 per ' + s.over1400 + ' min · temperatura media ' + f1(s.tAvg) +
    ' °C · umidità media ' + f1(s.rhAvg) + ' % · ' + s.n + ' letture' +
    (s.n >= 24 && s.co2Max <= N_EMPTY_CO2 ? ' · camera vuota? (CO2 ferma al livello di fuori: notte fuori casa, non conta)' : '');
}

/**
 * Numeri della notte scorsa (23-7, vedi eNightFor_): CO2 media, minima, massima con l'ora del picco, minuti sopra 1000 e
 * sopra 1400, temperatura e umidità medie, letture. Si ricalcola da zero a ogni giro: niente cache, niente "già fatto oggi".
 */
function eAirNightStats_(ss, now) {
  const w = eNightFor_(now || new Date());
  const rows = eAirRows_(ss, 40).filter(r => r[0] >= w.start + ' ' + E_NIGHT_FROM && r[0] <= w.end + ' ' + E_NIGHT_TO);
  return Object.assign({ start: w.start, end: w.end }, eNightNumbers_(rows));
}

/** Funzione pura: righe [ts, temp, rh, co2] di una notte -> numeri. I minuti usano l'intervallo tipico tra le letture. */
function eNightNumbers_(rows) {
  if (!rows.length) return { n: 0 };
  const avg = a => a.reduce((s, x) => s + x, 0) / a.length, r1 = v => Math.round(v * 10) / 10;
  const mins = t => Date.UTC(+t.slice(0, 4), +t.slice(5, 7) - 1, +t.slice(8, 10), +t.slice(11, 13), +t.slice(14, 16)) / 60000;
  const gaps = rows.slice(1).map((r, i) => mins(r[0]) - mins(rows[i][0])).filter(g => g > 0).sort((a, b) => a - b);
  const step = gaps.length ? Math.min(30, Math.max(1, gaps[Math.floor(gaps.length / 2)])) : 10;
  const co2 = rows.map(r => r[3]), max = Math.max.apply(null, co2);
  return { n: rows.length, co2Avg: Math.round(avg(co2)), co2Min: Math.min.apply(null, co2), co2Max: max,
    peakAt: rows[co2.indexOf(max)][0].slice(11, 16),
    over1000: co2.filter(x => x > 1000).length * step, over1400: co2.filter(x => x > 1400).length * step,
    tAvg: r1(avg(rows.map(r => r[1]))), rhAvg: Math.round(avg(rows.map(r => r[2]))) };
}

/**
 * Prova della scelta della notte: alcuni orari (ora di Madrid) e la notte che verrebbe scelta. Scrive nei log e
 * restituisce le righe. Gira una volta da sola come migrazione (risultato nel registro della scheda Motore).
 */
function testNotteScorsa() {
  const cases = ['2026-12-08T06:59:00+01:00', '2026-12-08T07:00:00+01:00', '2026-12-08T07:05:00+01:00', '2026-12-08T23:30:00+01:00',
    '2026-12-01T06:59:00+01:00', '2027-01-01T07:05:00+01:00', '2027-03-01T06:30:00+01:00', '2027-03-28T07:05:00+02:00'];
  const out = cases.map(c => {
    const d = new Date(c), w = eNightFor_(d);
    return Utilities.formatDate(d, E_TZ, 'yyyy-MM-dd HH:mm') + ' -> notte ' + w.start.slice(8) + '/' + w.end.slice(8) +
      ' (' + w.start + ' ' + E_NIGHT_FROM + ' - ' + w.end + ' ' + E_NIGHT_TO + ')';
  });
  out.forEach(l => (typeof Logger !== 'undefined' ? Logger.log(l) : console.log(l)));
  return out;
}

/** Migrazione una tantum: il risultato di testNotteScorsa nel registro del motore. */
function eTestNightLog_() {
  eLog_('test notte scorsa: ' + testNotteScorsa().slice(0, 4).map(l => l.slice(11, 16) + ' -> ' + l.split(' -> ')[1].slice(0, 11)).join(', '));
}
