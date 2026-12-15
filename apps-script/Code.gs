/**
 * App Pendientes David: servidor en Google Apps Script.
 *
 * Va pegado a la hoja «App Pendientes David (datos)» (Extensiones > Apps Script).
 * Hace cuatro cosas:
 *  1. Guarda y lee los pendientes de la hoja (la App los pide por internet con una clave).
 *  2. Revisa las alarmas cada minuto y manda el correo «Alarma de tarea: …» aunque la App esté cerrada.
 *  3. Revisa el correo cada 5 minutos: cada mail con asunto «Pendiente para David: …» se suma a Hoy.
 *  4. Hace de puente con Google Calendar y, si hay clave de Anthropic, con la IA (Claude).
 *
 * Instalación: correr una vez la función setup() y publicar como aplicación web
 * (Ejecutar como: Yo · Quién tiene acceso: Cualquier persona).
 */

const COLS = ['id', 'titulo', 'fecha', 'alarma', 'hecho', 'notas', 'actualizado', 'json'];
const TAREAS = 'tareas';
const CONFIG = 'config';
const ASUNTO_ENTRADA = 'Pendiente para David';
const ETIQUETA = 'Pendientes procesados';

/* ---------------- entrada web ---------------- */

function doGet(e) {
  return handle_((e && e.parameter) || {});
}

function doPost(e) {
  let q = {};
  try { q = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (x) { q = {}; }
  return handle_(q);
}

function handle_(q) {
  try {
    if (!auth_(q.key)) return out_({ ok: false, error: 'clave' });
    const col = q.col || TAREAS;
    switch (q.action) {
      case 'ping':
        return out_({ ok: true, ai: !!prop_('ANTHROPIC_KEY'), cuenta: Session.getEffectiveUser().getEmail(), version: 1 });
      case 'list':
        return out_({ ok: true, docs: readAll_(col).map(function (x) { return x.data; }), t: Date.now() });
      case 'get': {
        const it = find_(col, String(q.id));
        return out_({ ok: true, exists: !!it, data: it ? it.data : null });
      }
      case 'set':
        put_(col, String(q.id), q.data || {});
        return out_({ ok: true });
      case 'del':
        del_(col, String(q.id));
        return out_({ ok: true });
      case 'ring':
        return out_(ring_(String(q.id)));
      case 'mail':
        GmailApp.sendEmail(q.to || mailTo_(), String(q.subject || 'App Pendientes'), String(q.body || ''));
        return out_({ ok: true });
      case 'cal_list':
        return out_({ ok: true, events: calList_(q) });
      case 'cal_create':
        return out_({ ok: true, event: calCreate_(q) });
      case 'cal_update':
        return out_({ ok: true, event: calUpdate_(q) });
      case 'ai':
        return out_(ai_(q));
      default:
        return out_({ ok: false, error: 'accion desconocida: ' + q.action });
    }
  } catch (err) {
    return out_({ ok: false, error: String((err && err.message) || err) });
  }
}

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }

function auth_(key) {
  const k = prop_('KEY');
  return !!k && String(key || '') === k;
}

/* ---------------- hoja ---------------- */

function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }

function sheet_(name) {
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, COLS.length).setValues([COLS]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('A:H').setNumberFormat('@');
  }
  return sh;
}

function readAll_(name) {
  const sh = sheet_(name);
  const last = sh.getLastRow();
  if (last < 2) return [];
  const vals = sh.getRange(2, 1, last - 1, COLS.length).getValues();
  const res = [];
  for (let i = 0; i < vals.length; i++) {
    const r = vals[i];
    if (!r[0]) continue;
    let d = {};
    try { d = JSON.parse(r[7] || '{}'); } catch (x) { d = {}; }
    d.id = String(r[0]);
    res.push({ row: i + 2, data: d });
  }
  return res;
}

function find_(name, id) {
  const sh = sheet_(name);
  const c = sh.getRange('A:A').createTextFinder(id).matchEntireCell(true).findNext();
  if (!c) return null;
  const r = sh.getRange(c.getRow(), 1, 1, COLS.length).getValues()[0];
  let d = {};
  try { d = JSON.parse(r[7] || '{}'); } catch (x) { d = {}; }
  d.id = id;
  return { row: c.getRow(), data: d };
}

function rowValues_(d) {
  const notas = String(d.notes || '').slice(0, 1000);
  return [d.id, d.title || '', d.due || '', d.alarm || '', d.done ? 'sí' : '', notas,
    Utilities.formatDate(new Date(d.updated || Date.now()), tz_(), 'yyyy-MM-dd HH:mm'), JSON.stringify(d)];
}

function writeRow_(name, row, d) {
  const sh = sheet_(name);
  const vals = [rowValues_(d)];
  if (row) sh.getRange(row, 1, 1, COLS.length).setValues(vals);
  else sh.getRange(sh.getLastRow() + 1, 1, 1, COLS.length).setNumberFormat('@').setValues(vals);
}

function put_(name, id, d) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    d.id = id;
    const prev = find_(name, id);
    // «mailed» = ya salió el correo de esta alarma. Lo maneja solo el servidor:
    // se conserva mientras la alarma sea la misma y se reinicia cuando cambia.
    if (name === TAREAS) {
      if (prev && prev.data.alarm === d.alarm) { if (prev.data.mailed) d.mailed = true; if (prev.data.fired) d.fired = true; }
      else d.mailed = false;
    }
    writeRow_(name, prev ? prev.row : 0, d);
  } finally { lock.releaseLock(); }
}

function del_(name, id) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const prev = find_(name, id);
    if (prev) sheet_(name).deleteRow(prev.row);
  } finally { lock.releaseLock(); }
}

function prefs_() {
  const it = find_(CONFIG, 'prefs');
  return it ? it.data : {};
}

function tz_() {
  try { const p = prefs_(); if (p.tz) return p.tz; } catch (x) {}
  return Session.getScriptTimeZone() || 'America/Mexico_City';
}

function mailTo_() {
  const p = prefs_();
  return p.mailTo || Session.getEffectiveUser().getEmail();
}

function parseLocal_(s, tz) {
  s = String(s || '');
  if (!s) return null;
  if (s.length === 10) s += 'T09:00';
  try { return Utilities.parseDate(s.slice(0, 16), tz, "yyyy-MM-dd'T'HH:mm"); } catch (x) { return null; }
}

function cuando_(d, tz) {
  const s = parseLocal_(d.due, tz);
  if (!s) return '';
  return d.due.length === 10 ? Utilities.formatDate(s, tz, 'dd/MM/yyyy') : Utilities.formatDate(s, tz, 'dd/MM/yyyy HH:mm');
}

/* ---------------- alarmas ---------------- */

function mailAlarm_(d, to, tz) {
  const body = (d.notes && String(d.notes).trim() ? String(d.notes).trim() : '(Sin notas)') +
    '\n\n— App Pendientes' + (d.due ? ' · ' + cuando_(d, tz) : '');
  GmailApp.sendEmail(to, 'Alarma de tarea: ' + (d.title || 'Pendiente'), body);
}

/** Lo corre un activador cada minuto. */
function revisarAlarmas() {
  const p = prefs_();
  if (p.mailOn === false) return;
  const tz = tz_();
  const to = mailTo_();
  const now = Date.now();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    readAll_(TAREAS).forEach(function (it) {
      const d = it.data;
      if (d.done || !d.alarm || d.mailed) return;
      const a = parseLocal_(d.alarm, tz);
      if (!a || a.getTime() > now) return;
      if (now - a.getTime() < 2 * 86400000) mailAlarm_(d, to, tz); // las muy viejas solo se marcan
      d.mailed = true;
      d.fired = true;
      d.updated = Date.now();
      writeRow_(TAREAS, it.row, d);
    });
  } finally { lock.releaseLock(); }
}

/** La App, cuando suena una alarma estando abierta, pide el correo por aquí: así nunca llega dos veces. */
function ring_(id) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const it = find_(TAREAS, id);
    if (!it) return { ok: false, error: 'no existe' };
    const d = it.data;
    const to = mailTo_();
    if (d.mailed) return { ok: true, sent: false, already: true, to: to };
    if (prefs_().mailOn !== false) mailAlarm_(d, to, tz_());
    d.mailed = true;
    d.fired = true;
    d.updated = Date.now();
    writeRow_(TAREAS, it.row, d);
    return { ok: true, sent: prefs_().mailOn !== false, to: to };
  } finally { lock.releaseLock(); }
}

/* ---------------- correos que traen pendientes (por ejemplo, desde la App de CECAPFI) ---------------- */

/**
 * Lo corre un activador cada 5 minutos. Un correo con asunto «Pendiente para David: Llamar a X»
 * se suma a Hoy. En el cuerpo puede venir una línea «Fecha: 2027-01-20» (o «Fecha: 2027-01-20 10:30»)
 * y otra «Alarma: 2027-01-20 10:15»; el resto va a las notas.
 */
function revisarCorreos() {
  const label = GmailApp.getUserLabelByName(ETIQUETA) || GmailApp.createLabel(ETIQUETA);
  const threads = GmailApp.search('subject:"' + ASUNTO_ENTRADA + '" -label:' + ETIQUETA.replace(/ /g, '-') + ' newer_than:14d', 0, 20);
  if (!threads.length) return;
  const tz = tz_();
  threads.forEach(function (th) {
    th.getMessages().forEach(function (m) {
      const id = 'gm' + m.getId();
      if (find_(TAREAS, id)) return;
      const subj = m.getSubject() || '';
      const title = subj.replace(new RegExp('^.*?' + ASUNTO_ENTRADA + '\\s*[:\\-–]?\\s*', 'i'), '').trim() || subj;
      let body = (m.getPlainBody() || '').trim();
      let due = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
      let alarm = '';
      body = body.replace(/^\s*fecha\s*:\s*(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}:\d{2}))?\s*$/im, function (_, f, h) {
        due = h ? f + 'T' + ('0' + h).slice(-5) : f; return '';
      });
      body = body.replace(/^\s*alarma\s*:\s*(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{2})\s*$/im, function (_, f, h) {
        alarm = f + 'T' + ('0' + h).slice(-5); return '';
      });
      const now = Date.now();
      put_(TAREAS, id, {
        id: id, title: title, notes: (body.trim().slice(0, 3000) + '\n\n(Llegó por correo de ' + m.getFrom() + ')').trim(),
        prio: 'i', due: due, dur: 60, alarm: alarm, fired: false, done: false,
        order: -now, created: now, updated: now, origen: 'correo'
      });
    });
    th.addLabel(label);
  });
}

/* ---------------- Google Calendar ---------------- */

function cal_() { return CalendarApp.getDefaultCalendar(); }

function parseIso_(s, tz) {
  s = String(s || '');
  return Utilities.parseDate(s.slice(0, 19), tz, "yyyy-MM-dd'T'HH:mm:ss");
}

function evOut_(ev, tz) {
  const all = ev.isAllDayEvent();
  return {
    id: ev.getId(), summary: ev.getTitle(), status: 'confirmed', htmlLink: '',
    start: all ? { date: Utilities.formatDate(ev.getAllDayStartDate(), tz, 'yyyy-MM-dd') } : { dateTime: ev.getStartTime().toISOString() },
    end: all ? { date: Utilities.formatDate(ev.getAllDayEndDate(), tz, 'yyyy-MM-dd') } : { dateTime: ev.getEndTime().toISOString() }
  };
}

function calList_(q) {
  const tz = q.timeZone || tz_();
  const evs = cal_().getEvents(parseIso_(q.startTime, tz), parseIso_(q.endTime, tz));
  return evs.map(function (ev) { return evOut_(ev, tz); });
}

function reminders_(ev, q) {
  if (q.overrideReminders && q.overrideReminders.length) {
    ev.removeAllReminders();
    q.overrideReminders.forEach(function (r) { ev.addPopupReminder(r.minutes); });
  }
}

function calCreate_(q) {
  const tz = q.timeZone || tz_();
  const opts = { description: q.description || '' };
  let ev;
  if (q.allDay) ev = cal_().createAllDayEvent(q.summary || 'Pendiente', parseIso_(q.startTime, tz), parseIso_(q.endTime, tz), opts);
  else ev = cal_().createEvent(q.summary || 'Pendiente', parseIso_(q.startTime, tz), parseIso_(q.endTime, tz), opts);
  reminders_(ev, q);
  return evOut_(ev, tz);
}

function calUpdate_(q) {
  const tz = q.timeZone || tz_();
  const ev = cal_().getEventById(q.eventId);
  if (!ev) throw new Error('El evento ya no existe en Google Calendar');
  ev.setTitle(q.summary || ev.getTitle());
  if (q.description != null) ev.setDescription(q.description);
  if (q.allDay) ev.setAllDayDates(parseIso_(q.startTime, tz), parseIso_(q.endTime, tz));
  else ev.setTime(parseIso_(q.startTime, tz), parseIso_(q.endTime, tz));
  reminders_(ev, q);
  return evOut_(ev, tz);
}

/* ---------------- IA (Claude) ---------------- */

/**
 * Necesita la propiedad del script ANTHROPIC_KEY (Configuración del proyecto > Propiedades del script).
 * Acepta texto y archivos: PDF e imágenes van tal cual; otros archivos, como texto.
 */
function ai_(q) {
  const key = prop_('ANTHROPIC_KEY');
  if (!key) return { ok: false, error: 'ia_no_configurada' };
  const content = [];
  (q.files || []).forEach(function (f) {
    if (f.mime === 'application/pdf' && f.data) content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: f.data } });
    else if (/^image\/(png|jpeg|gif|webp)$/.test(f.mime || '') && f.data) content.push({ type: 'image', source: { type: 'base64', media_type: f.mime, data: f.data } });
    else if (f.text) content.push({ type: 'text', text: 'Archivo «' + (f.name || 'sin nombre') + '»:\n' + String(f.text).slice(0, 200000) });
  });
  content.push({ type: 'text', text: String(q.prompt || '') });
  const res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify({ model: prop_('AI_MODEL') || 'claude-haiku-5-5', max_tokens: 8000, messages: [{ role: 'user', content: content }] })
  });
  const code = res.getResponseCode();
  const j = JSON.parse(res.getContentText() || '{}');
  if (code !== 200) return { ok: false, error: 'IA: ' + ((j.error && j.error.message) || ('HTTP ' + code)) };
  const text = (j.content || []).filter(function (c) { return c.type === 'text'; }).map(function (c) { return c.text; }).join('\n');
  let json = null;
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a >= 0 && b > a) { try { json = JSON.parse(text.slice(a, b + 1)); } catch (x) { json = null; } }
  return { ok: true, json: json, text: text };
}

/* ---------------- instalación ---------------- */

/** Correr UNA vez desde el editor (botón Ejecutar con «setup» elegido). */
function setup() {
  const props = PropertiesService.getScriptProperties();
  let key = props.getProperty('KEY');
  if (!key) { key = Utilities.getUuid().replace(/-/g, ''); props.setProperty('KEY', key); }
  sheet_(TAREAS);
  sheet_(CONFIG);
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['revisarAlarmas', 'revisarCorreos'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('revisarAlarmas').timeBased().everyMinutes(1).create();
  ScriptApp.newTrigger('revisarCorreos').timeBased().everyMinutes(5).create();
  GmailApp.getUserLabelByName(ETIQUETA) || GmailApp.createLabel(ETIQUETA);
  CalendarApp.getDefaultCalendar();
  Logger.log('Listo. Tu clave para la App es: ' + key);
}

/** Menú en la hoja para volver a ver la clave. */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Pendientes').addItem('Ver mi clave', 'verClave').addToUi();
}

function verClave() {
  SpreadsheetApp.getUi().alert('Tu clave para la App:\n\n' + (prop_('KEY') || 'Todavía no: corre setup() en Apps Script.'));
}
