/**
 * Report settimanale di Ritmo: ogni lunedì mattina una email con la settimana appena finita
 * (lunedì-domenica) confrontata con le 4 settimane precedenti.
 *
 * Usa nData_() di dashboard.gs (stesso progetto). Manda l'email all'indirizzo del proprietario
 * dello script. Proprietà facoltativa: RITMO_URL (link dell'app, per il pulsante "Apri Ritmo").
 *
 * Funzioni da eseguire a mano:
 *   ritmoReportTest   manda subito il report dell'ultima settimana completa
 *   ritmoReportSetup  crea il trigger del lunedì (8:40) senza toccare gli altri
 */

const WK_TZ = 'Europe/Madrid';
const WK_MESI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];

function ritmoReportWeekly() { wkSend_(); }
function ritmoReportTest() { wkSend_(); }

function ritmoReportSetup() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'ritmoReportWeekly')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('ritmoReportWeekly').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY)
    .atHour(8).nearMinute(40).inTimezone(WK_TZ).create();
}

function wkSend_() {
  const today = Utilities.formatDate(new Date(), WK_TZ, 'yyyy-MM-dd');
  const w = wkBuild_(nData_(), today);
  const url = PropertiesService.getScriptProperties().getProperty('RITMO_URL') || '';
  MailApp.sendEmail({ to: Session.getEffectiveUser().getEmail(), subject: 'Ritmo · la tua settimana ' + w.label,
    htmlBody: wkHtml_(w, url), name: 'Ritmo' });
}

/** Funzione pura: dati dell'app -> riepilogo dell'ultima settimana completa prima di oggi. */
function wkBuild_(D, today) {
  const dn = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000;
  const fd = n => new Date(n * 86400000).toISOString().slice(0, 10);
  const isNum = x => typeof x === 'number' && isFinite(x);
  const avg = a => { const v = a.filter(isNum); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const t = dn(today), dow = (new Date(t * 86400000).getUTCDay() + 6) % 7;   // 0 = lunedì
  const end = t - dow - 1, start = end - 6, pStart = start - 28, pEnd = start - 1;
  const inW = (d, a, b) => { const x = dn(d); return x >= a && x <= b; };
  const nights = D.nights || [];
  const cur = nights.filter(n => inW(n.date, start, end)), prev = nights.filter(n => inW(n.date, pStart, pEnd));
  const bed = s => { if (!/^\d{2}:\d{2}$/.test(s || '')) return null; const m = +s.slice(0, 2) * 60 + +s.slice(3, 5); return m >= 720 ? m - 1440 : m; };
  const metric = (k, get, better, dec, unit, label, fmt) => {
    const a = avg(cur.map(get)), b = avg(prev.map(get));
    return { k: k, label: label, now: a, was: b, better: better, dec: dec, unit: unit, fmt: fmt || null,
      delta: isNum(a) && isNum(b) ? a - b : null };
  };
  const M = [
    metric('score', n => n.score, 1, 0, '', 'Sleep score'),
    metric('sleep_h', n => n.sleep_h, 1, 1, ' h', 'Ore di sonno'),
    metric('bed', n => bed(n.bed_start), -1, 0, '', 'Ti addormenti alle', 'clock'),
    metric('hrv', n => n.hrv, 1, 0, ' ms', 'HRV notturna'),
    metric('rhr', n => n.rhr, -1, 0, ' bpm', 'Battito a riposo'),
    metric('bb', n => n.bb_wake, 1, 0, '', 'Body Battery al risveglio'),
    metric('stress', n => n.stress, -1, 0, '', 'Stress medio'),
    metric('steps', n => n.steps, 1, 0, '', 'Passi al giorno'),
    metric('co2', n => n.air ? n.air.co2_avg : null, -1, 0, ' ppm', 'CO2 notturna in camera'),
    metric('temp', n => n.air ? n.air.temp_avg : null, 0, 1, ' °C', 'Temperatura della camera')
  ];
  const scored = cur.filter(n => isNum(n.score));
  const best = scored.length ? scored.reduce((a, b) => (b.score > a.score ? b : a)) : null;
  const worst = scored.length ? scored.reduce((a, b) => (b.score < a.score ? b : a)) : null;
  const co2High = cur.filter(n => n.air && n.air.over1000_min >= 60).length;
  const acts = (D.activities || []).filter(a => inW(a[0], start, end));
  const actsPrev = (D.activities || []).filter(a => inW(a[0], pStart, pEnd));
  const sum = (l, i) => l.reduce((s, a) => s + (isNum(a[i]) ? a[i] : 0), 0);
  const sport = { n: acts.length, min: sum(acts, 4), load: sum(acts, 11), prevMinWeek: sum(actsPrev, 4) / 4 };
  const body = (D.body || []).filter(b => inW(b.date, start, end));
  const bodyBefore = (D.body || []).filter(b => dn(b.date) < start);
  const weight = body.length ? { now: body[body.length - 1].w, was: bodyBefore.length ? bodyBefore[bodyBefore.length - 1].w : null } : null;
  const mood = (D.mood || []).filter(m => inW(m.date, start, end)), moodPrev = (D.mood || []).filter(m => inW(m.date, pStart, pEnd));
  const feel = { n: mood.length, energy: avg(mood.map(m => m.energy)), mood: avg(mood.map(m => m.mood)), pain: avg(mood.map(m => m.pain)),
    energyWas: avg(moodPrev.map(m => m.energy)), moodWas: avg(moodPrev.map(m => m.mood)), painWas: avg(moodPrev.map(m => m.pain)),
    fisio: mood.filter(m => (m.tags || []).indexOf('fisio') >= 0).length,
    notes: mood.filter(m => m.note).sort((a, b) => a.date < b.date ? -1 : 1).map(m => [m.date, m.note]) };
  // Le variazioni più grandi rispetto alla variabilità delle 4 settimane prima.
  const sd = (get) => { const v = prev.map(get).filter(isNum); if (v.length < 5) return null; const m = avg(v); return Math.sqrt(v.reduce((s, x) => s + (x - m) * (x - m), 0) / (v.length - 1)); };
  const getters = { score: n => n.score, sleep_h: n => n.sleep_h, bed: n => bed(n.bed_start), hrv: n => n.hrv, rhr: n => n.rhr, bb: n => n.bb_wake, stress: n => n.stress, steps: n => n.steps };
  const moves = M.filter(m => isNum(m.delta) && m.better !== 0 && getters[m.k]).map(m => { const s = sd(getters[m.k]); return s ? Object.assign({ z: m.delta / s }, m) : null; })
    .filter(m => m && Math.abs(m.z) >= 0.5).sort((a, b) => Math.abs(b.z) - Math.abs(a.z)).slice(0, 3);
  // Contesto: cosa è stato diverso dal solito (check-in e notti fuori casa), contro la media delle 4 settimane prima.
  const realCi = mood.filter(m => isNum(m.energy) || isNum(m.mood) || (m.tags || []).some(t => t !== 'via')).length;   // check-in veri, non solo note di viaggio
  const tagN = (list, t) => list.filter(m => (m.tags || []).indexOf(t) >= 0).length;
  const context = [['ufficio', 'giorni in ufficio'], ['via', 'notti fuori casa'], ['fisio', 'sedute di fisio'], ['antidolorifico', 'giorni con antidolorifico'],
    ['alcol', 'sere con alcol'], ['caffe', 'caffè dopo le 15']].map(x => {
    const n = x[0] === 'via' ? cur.filter(v => v.away).length : tagN(mood, x[0]);
    const was = x[0] === 'via' ? prev.filter(v => v.away).length / 4 : moodPrev.length ? tagN(moodPrev, x[0]) / 4 : null;
    return { t: x[0], label: x[1], n: n, was: was };
  }).filter(x => (x.t === 'via' || realCi >= 3) && (x.n > 0 || (isNum(x.was) && x.was >= 0.5)));   // con meno di 3 check-in uno 0 non vuol dire niente
  // Un consiglio solo: il primo problema che i dati mostrano, in quest'ordine.
  const f1 = v => (Math.round(v * 10) / 10).toFixed(1).replace('.', ','), mk = k => M.find(m => m.k === k);
  const office = tagN(mood, 'ufficio'), hrvM = mk('hrv'), hrvMove = moves.find(m => m.k === 'hrv'), bedM = mk('bed'), tempM = mk('temp');
  let advice;
  if (co2High >= 2) advice = { t: 'Più aria in camera di notte', why: co2High + ' notti con la CO2 sopra 1000 ppm per più di un\'ora. Socchiudi un po\' di più la finestra o lascia aperta la porta.' };
  else if (isNum(tempM.now) && tempM.now > 20.5) advice = { t: 'Camera più fresca', why: 'Di notte la camera è stata in media a ' + f1(tempM.now) + ' °C. Sotto i 20 °C di solito il sonno profondo aumenta: abbassa il riscaldamento la sera.' };
  else if (isNum(bedM.delta) && bedM.delta >= 30) advice = { t: 'Torna al tuo orario', why: 'Ti sei addormentato in media ' + Math.round(bedM.delta) + ' minuti più tardi delle 4 settimane prima.' + (D.bedWindow ? ' La finestra delle tue notti migliori è ' + D.bedWindow.from + '-' + D.bedWindow.to + '.' : '') };
  else if (hrvMove && hrvMove.delta < 0) advice = { t: 'Recupero sotto il solito', why: 'HRV media ' + Math.round(hrvM.now) + ' ms contro ' + Math.round(hrvM.was) + ' nelle 4 settimane prima.' + (office >= 2 ? ' Con ' + office + ' giorni in ufficio: nelle sere dopo, a letto presto e cena leggera.' : ' Sere tranquille e orario regolare aiutano a risalire.') };
  else if (isNum(feel.pain) && isNum(feel.painWas) && feel.pain - feel.painWas >= 1) advice = { t: 'Il dolore è salito', why: 'Media ' + f1(feel.pain) + '/10 contro ' + f1(feel.painWas) + ' prima. Segnalalo alla prossima fisio.' };
  else advice = { t: 'Continua così', why: 'Nessun segnale da correggere questa settimana: tieni le abitudini di adesso.' };
  const dl = n => { const d = fd(n); return +d.slice(8, 10) + ' ' + WK_MESI[+d.slice(5, 7) - 1]; };
  return { context: context, advice: advice, label: dl(start) + ' - ' + dl(end), start: fd(start), end: fd(end), nights: cur.length, metrics: M, best: best, worst: worst,
    co2High: co2High, airNights: cur.filter(n => n.air).length, sport: sport, weight: weight, feel: feel, moves: moves };
}

function wkHtml_(w, url) {
  const isNum = x => typeof x === 'number' && isFinite(x);
  const f = (v, d) => !isNum(v) ? '-' : v.toFixed(d || 0).replace('.', ',');
  const clock = m => { let x = Math.round(m); x = ((x % 1440) + 1440) % 1440; return ('0' + Math.floor(x / 60)).slice(-2) + ':' + ('0' + x % 60).slice(-2); };
  const val = m => m.fmt === 'clock' ? (isNum(m.now) ? clock(m.now) : '-') : f(m.now, m.dec) + (isNum(m.now) ? m.unit : '');
  const dlt = m => {
    if (!isNum(m.delta)) return '';
    const good = m.better === 0 ? null : m.delta * m.better > 0;
    const col = good === null || Math.abs(m.delta) < Math.pow(10, -m.dec) ? '#6b7593' : good ? '#19976a' : '#cc4247';
    const zero = Math.abs(m.delta) < 0.5 * Math.pow(10, -m.dec);
    const txt = zero ? '=' : m.fmt === 'clock' ? (m.delta > 0 ? '+' : '-') + f(Math.abs(m.delta), 0) + ' min' : (m.delta > 0 ? '+' : '-') + f(Math.abs(m.delta), m.dec);
    return '<span style="color:' + col + ';font-size:13px">' + txt + '</span>';
  };
  const row = m => '<tr><td style="padding:9px 0;border-bottom:1px solid #e6e9f2;color:#3b4560">' + m.label + '</td><td style="padding:9px 0;border-bottom:1px solid #e6e9f2;text-align:right;font-family:Menlo,monospace">' + val(m) + '</td><td style="padding:9px 0 9px 12px;border-bottom:1px solid #e6e9f2;text-align:right;white-space:nowrap">' + dlt(m) + '</td></tr>';
  const card = (title, body) => '<div style="background:#fff;border:1px solid #e1e5f0;border-radius:16px;padding:18px 20px;margin:0 0 14px">' +
    '<div style="font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:#6b7593;font-weight:600;margin-bottom:8px">' + title + '</div>' + body + '</div>';
  const moves = w.moves.map(m => { const good = m.delta * m.better > 0;
    return '<p style="margin:6px 0;color:#1b2340"><span style="display:inline-block;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;padding:2px 8px;border-radius:999px;margin-right:6px;color:' + (good ? '#19976a;background:#e3f5ee' : '#cc4247;background:#fbe7e8') + '">' + (good ? 'meglio' : 'peggio') + '</span>' +
      m.label + ': ' + val(m) + ' contro ' + (m.fmt === 'clock' ? clock(m.was) : f(m.was, m.dec) + m.unit) + ' nelle 4 settimane prima.</p>'; }).join('');
  const dname = d => { const x = new Date(d + 'T12:00:00Z'); return ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'][x.getUTCDay()] + ' ' + +d.slice(8, 10); };
  let h = '<div style="background:#eef1f8;padding:24px 12px;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#111a2e">' +
    '<div style="max-width:560px;margin:0 auto">' +
    '<div style="background:linear-gradient(135deg,#1b2550,#0d1430);border-radius:20px;padding:24px;color:#eaeefa;margin-bottom:14px">' +
    '<div style="font-size:12px;letter-spacing:.12em;text-transform:uppercase;opacity:.75">Ritmo · settimana</div>' +
    '<div style="font-size:26px;font-weight:700;margin:6px 0 4px">' + w.label + '</div>' +
    '<div style="opacity:.8;font-size:14px">' + w.nights + ' notti registrate' + (w.airNights ? ', ' + w.airNights + ' con i dati della camera' : '') + '</div></div>';
  h += card('Il consiglio della settimana', '<p style="margin:0;font-size:16px;font-weight:700;color:#1b2340">' + wkEsc_(w.advice.t) + '</p><p style="margin:6px 0 0;font-size:14px;color:#3b4560">' + wkEsc_(w.advice.why) + '</p>');
  const ctx = (w.context || []).map(x => '<b>' + x.n + '</b> ' + x.label + (isNum(x.was) ? ' <span style="color:#6b7593">(di solito ' + f(x.was, x.was % 1 ? 1 : 0) + ')</span>' : '')).join(' · ');
  const ctxP = ctx ? '<p style="margin:0 0 8px;font-size:14px;color:#1b2340">' + ctx + '.' + ((w.context || []).some(x => x.t === 'via' && x.n) ? ' L\'aria della camera delle notti fuori casa non conta.' : '') + '</p>' : '';
  if (moves || ctxP) h += card('Cosa è cambiato', ctxP + moves);
  h += card('Sonno e recupero', '<table style="width:100%;border-collapse:collapse;font-size:14px">' + w.metrics.slice(0, 7).map(row).join('') + '</table>' +
    (w.best ? '<p style="margin:12px 0 0;font-size:13px;color:#3b4560">Notte migliore: <b>' + dname(w.best.date) + '</b> (' + w.best.score + ') · peggiore: <b>' + dname(w.worst.date) + '</b> (' + w.worst.score + ')</p>' : ''));
  h += card('Casa', '<table style="width:100%;border-collapse:collapse;font-size:14px">' + w.metrics.slice(8).map(row).join('') + '</table>' +
    '<p style="margin:12px 0 0;font-size:13px;color:#3b4560">' + (w.airNights ? (w.co2High ? '<b style="color:#cc4247">' + w.co2High + ' notti</b> con CO2 sopra 1000 ppm per più di un\'ora.' : 'Nessuna notte con CO2 sopra 1000 ppm a lungo.') : 'Nessun dato della camera questa settimana.') + '</p>');
  h += card('Attività', '<table style="width:100%;border-collapse:collapse;font-size:14px">' + row(w.metrics[7]) + '</table>' +
    '<p style="margin:12px 0 0;font-size:14px">' + (w.sport.n ? '<b>' + w.sport.n + '</b> ' + (w.sport.n === 1 ? 'allenamento' : 'allenamenti') + ', <b>' + f(w.sport.min) + '</b> minuti' + (w.sport.load ? ', carico ' + f(w.sport.load) : '') + ' (media delle 4 settimane prima: ' + f(w.sport.prevMinWeek) + ' minuti).' : 'Nessun allenamento registrato: durante il recupero va benissimo.') + '</p>');
  if (w.weight) h += card('Corpo', '<p style="margin:0;font-size:14px">Peso <b>' + f(w.weight.now, 1) + ' kg</b>' + (isNum(w.weight.was) ? ' (' + (w.weight.now - w.weight.was > 0 ? '+' : '') + f(w.weight.now - w.weight.was, 1) + ' kg dalla pesata precedente)' : '') + '.</p>');
  h += card('Come ti sei sentito', w.feel.n ? '<p style="margin:0;font-size:14px">' + w.feel.n + ' check-in · energia <b>' + f(w.feel.energy, 1) + '</b>/5 · umore <b>' + f(w.feel.mood, 1) + '</b>/5 · dolore <b>' + f(w.feel.pain, 1) + '</b>/10' +
    (isNum(w.feel.painWas) ? ' (prima ' + f(w.feel.painWas, 1) + ')' : '') + '.</p>' +
    (isNum(w.feel.moodWas) ? '<p style="margin:6px 0 0;font-size:13px;color:#3b4560">Settimana prima: energia ' + f(w.feel.energyWas, 1) + ', umore ' + f(w.feel.moodWas, 1) + ', dolore ' + f(w.feel.painWas, 1) + '.</p>' : '') +
    (w.feel.fisio ? '<p style="margin:6px 0 0;font-size:14px">Fisioterapia: <b>' + w.feel.fisio + '</b> ' + (w.feel.fisio === 1 ? 'seduta' : 'sedute') + '.</p>' : '') +
    (w.feel.notes.length ? '<p style="margin:12px 0 4px;font-size:13px;color:#3b4560">I tuoi commenti</p>' + w.feel.notes.map(nt => '<p style="margin:0 0 6px;font-size:14px"><b>' + wkDay_(nt[0]) + '</b> · ' + wkEsc_(nt[1]) + '</p>').join('') : '') : '<p style="margin:0;font-size:14px;color:#3b4560">Nessun check-in questa settimana. Bastano pochi secondi al giorno dall\'app: più check-in, più Ritmo capisce cosa ti fa stare bene.</p>');
  if (url) h += '<div style="text-align:center;margin:18px 0 6px"><a href="' + url + '" style="display:inline-block;background:#3d56d4;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:600">Apri Ritmo</a></div>';
  h += '<p style="text-align:center;font-size:11px;color:#8a93ab;margin-top:14px">Confronto con le 4 settimane precedenti. Generato automaticamente da Ritmo.</p></div></div>';
  return h;
}

function wkEsc_(t) { return String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function wkDay_(d) { const g = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'][new Date(d + 'T12:00:00Z').getUTCDay()]; return g + ' ' + (+d.slice(8, 10)) + '/' + (+d.slice(5, 7)); }

// ===== Mail della sera (21:30): aria della camera adesso, cosa fare prima di dormire, ora ideale, esperimento =====
const WK_EXPS = {
  temp: { t: 'Camera sotto i 20 °C', how: 'abbassa il riscaldamento o arieggia: la camera deve restare sotto i 20 °C.' },
  co2: { t: 'Aria fresca: CO2 sotto 800', how: 'socchiudi la finestra o la porta: la CO2 media della notte deve restare sotto 800 ppm.' },
  bed: { t: 'A dormire entro le 23', how: 'spegni la luce in tempo per addormentarti entro le 23:00.' },
  caffe: { t: 'Niente caffè dopo le 15', how: 'ultimo caffè entro le 15; se sgarri, segnalo nel check-in di domattina.' }
};

function wkEvening() {
  const p = PropertiesService.getScriptProperties();
  const ss = SpreadsheetApp.openById(p.getProperty('SHEET_ID'));
  const last = eAirRows_(ss, 2).pop();
  const night = eAirNightStats_(ss);
  const D = nData_();
  const today = Utilities.formatDate(new Date(), WK_TZ, 'yyyy-MM-dd');
  const e = ((D.settings && D.settings.exps) || []).filter(x => !x.stop).pop();
  let exp = null;
  if (e && WK_EXPS[e.id]) {
    const k = Math.round((Date.parse(today) - Date.parse(e.start)) / 86400000) + 1;
    if (k >= 1 && k <= 7) exp = { t: WK_EXPS[e.id].t, how: WK_EXPS[e.id].how, k: k };
  }
  const w = wkEveningBuild_({ room: last ? { ts: last[0], t: last[1], rh: last[2], co2: last[3] } : null, out: cxOutsideNow_(),
    night: night.n ? night : null, bw: D.bedWindow, exp: exp, url: p.getProperty('RITMO_URL') || p.getProperty('APP_URL') || '' });
  MailApp.sendEmail({ to: Session.getEffectiveUser().getEmail(), subject: w.subject, htmlBody: w.html, name: 'Ritmo' });
}

/** Funzione pura: dati della sera -> { subject, html, fix (cose da sistemare in camera), all (tutti i consigli) }. */
function wkEveningBuild_(x) {
  const f1 = v => String(Math.round(v * 10) / 10).replace('.', ',');
  const dur = m => m < 60 ? m + ' minuti' : Math.floor(m / 60) + (Math.floor(m / 60) === 1 ? ' ora' : ' ore') + (m % 60 ? ' e ' + (m % 60) + ' minuti' : '');
  const r = x.room, o = x.out, fix = [], more = [];
  if (!r) fix.push('Nessuna lettura recente dalla camera: controlla che il sensore sia acceso e vicino all\'Hub 2.');
  else {
    if (r.t > 20) fix.push('Camera a ' + f1(r.t) + ' °C: abbassa il riscaldamento di 1-2 gradi (per dormire l\'ideale è 17-20 °C).');
    else if (r.t < 16) fix.push('Camera a ' + f1(r.t) + ' °C: un po\' fredda, alza leggermente il riscaldamento.');
    if (r.co2 > 800) fix.push('CO2 a ' + r.co2 + ' ppm: arieggia 10 minuti' + (o && typeof o.t === 'number' ? ' (fuori ci sono ' + f1(o.t) + ' °C)' : '') + '.');
    if (r.rh > 60) fix.push('Umidità al ' + r.rh + ' %: arieggia qualche minuto.');
    else if (r.rh < 40) fix.push('Umidità al ' + r.rh + ' %: aria secca, una bacinella d\'acqua vicino al termosifone aiuta.');
  }
  if (x.night && x.night.over1000 >= 60) fix.push('Stanotte la CO2 è rimasta sopra 1000 ppm per ' + dur(x.night.over1000) + ': se puoi, dormi con la finestra o la porta socchiusa.');
  if (x.bw) more.push('Prova ad addormentarti tra le ' + x.bw.from + ' e le ' + x.bw.to + ': è la finestra delle tue notti migliori' +
    (x.bw.streak ? ' (sei a ' + x.bw.streak + (x.bw.streak === 1 ? ' notte' : ' notti') + ' di fila dentro)' : '') + '.');
  if (x.exp) more.push('Esperimento "' + x.exp.t + '", notte ' + x.exp.k + ' di 7: ' + x.exp.how);
  const all = fix.concat(more);
  const subject = 'Ritmo · stasera: ' + (fix.length ? fix.length + (fix.length === 1 ? ' cosa da sistemare' : ' cose da sistemare') : 'camera a posto');
  const head = r ? 'Camera alle ' + String(r.ts).slice(11, 16) + ': <b>' + f1(r.t) + ' °C</b> · <b>' + r.rh + ' %</b> · CO2 <b>' + r.co2 + ' ppm</b>' +
    (o && typeof o.t === 'number' ? ' · fuori ' + f1(o.t) + ' °C' : '') : '';
  const html = '<div style="font-family:-apple-system,Segoe UI,sans-serif;font-size:15px;color:#1d2433;max-width:560px">' +
    (head ? '<p style="margin:0 0 12px">' + head + '</p>' : '') +
    (fix.length ? '' : '<p style="margin:0 0 10px">La camera è a posto per dormire.</p>') +
    (all.length ? '<ul style="margin:0 0 14px;padding-left:20px">' + all.map(t => '<li style="margin:0 0 8px">' + t + '</li>').join('') + '</ul>' : '') +
    (x.url ? '<p><a href="' + x.url + '" style="display:inline-block;background:#3d6bff;color:#fff;text-decoration:none;padding:11px 20px;border-radius:12px;font-weight:600">Apri Ritmo</a></p>' : '') +
    '<p style="font-size:12px;color:#8a93ab">Mail della sera di Ritmo, alle 21:30 con i dati del sensore in quel momento.</p></div>';
  return { subject: subject, html: html, fix: fix, all: all };
}
