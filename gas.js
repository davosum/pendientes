/*
 * Puente entre la App y tu hoja de Google (Apps Script).
 * Imita la interfaz claude.use(...) que la App usaba dentro de Claude, para que el resto
 * del código no cambie: db (pendientes y preferencias), mcp (Gmail y Google Calendar),
 * sample (IA, solo si la hoja tiene clave de Anthropic) y avisos del sistema.
 */
(function () {
  'use strict';
  var LSK = 'pend.gas';
  var DEFAULT_URL = window.PEND_API_URL || '';
  var TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Mexico_City';

  function cfg() { try { return JSON.parse(localStorage.getItem(LSK) || '{}'); } catch (e) { return {}; } }
  function setCfg(c) { try { localStorage.setItem(LSK, JSON.stringify(c)); } catch (e) {} }

  // Enlace de configuración: …/#u=URL&k=CLAVE (o solo #k=CLAVE si la URL ya viene en config.js)
  (function fromHash() {
    var h = location.hash || '';
    if (!/[#&]k=/.test(h)) return;
    var p = new URLSearchParams(h.slice(1));
    var c = cfg();
    if (p.get('u')) c.u = p.get('u');
    if (p.get('k')) c.k = p.get('k');
    setCfg(c);
    history.replaceState(null, '', location.pathname + location.search);
  })();

  function url() { return cfg().u || DEFAULT_URL; }
  function ready() { return !!(url() && cfg().k); }

  function err(code, msg) { var e = new Error(msg || code); e.code = code; return e; }

  function call(action, body) {
    if (!ready()) { showSetup(); return Promise.reject(err('setup', 'Falta conectar la App con tu hoja de Google.')); }
    var payload = Object.assign({ key: cfg().k, action: action }, body || {});
    return fetch(url(), { method: 'POST', body: JSON.stringify(payload), redirect: 'follow' })
      .then(function (r) { if (!r.ok) throw err('gas', 'La hoja respondió ' + r.status); return r.json(); })
      .then(function (j) {
        if (j && j.ok) return j;
        if (j && j.error === 'clave') { showSetup('La clave no coincide con la de tu hoja.'); throw err('auth', 'Clave incorrecta'); }
        throw err((j && j.error) === 'ia_no_configurada' ? 'no_ai' : 'gas', (j && j.error) || 'Error de la hoja');
      }, function (e) { if (e && e.code) throw e; throw err('offline', 'Sin conexión con tu hoja de Google'); });
  }

  /* ---------- base de datos (colecciones en pestañas de la hoja) ---------- */
  var pend = new Map();      // "col/id" -> {v: datos | null (borrado), n: número de escritura}
  var seq = 0;
  var watchers = [];         // {col, cb, err}
  var docWatchers = [];      // {col, id, cb}
  var last = {};             // col -> Map(id -> datos) del último sondeo

  function snap(col) {
    var m = new Map(last[col] || []);
    pend.forEach(function (p, k) {
      var i = k.indexOf('/'); if (k.slice(0, i) !== col) return;
      var id = k.slice(i + 1);
      if (p.v === null) m.delete(id); else m.set(id, p.v);
    });
    var docs = []; m.forEach(function (v, id) { docs.push({ id: id, data: function () { return v; } }); });
    return { docs: docs, metadata: { fromCache: false } };
  }

  function poll(col) {
    return call('list', { col: col }).then(function (j) {
      var m = new Map(); (j.docs || []).forEach(function (d) { m.set(String(d.id), d); });
      last[col] = m;
      watchers.forEach(function (w) { if (w.col === col) w.cb(snap(col)); });
      docWatchers.forEach(function (w) { if (w.col === col) { var d = m.get(w.id); w.cb({ exists: !!d, data: function () { return d; } }); } });
    });
  }

  var timer = null;
  function pollAll() {
    var cols = {};
    watchers.forEach(function (w) { cols[w.col] = 1; });
    docWatchers.forEach(function (w) { cols[w.col] = 1; });
    Object.keys(cols).forEach(function (c) {
      poll(c).catch(function (e) { watchers.forEach(function (w) { if (w.col === c && w.err) w.err(e); }); });
    });
  }
  function startPolling() {
    if (timer) return;
    timer = setInterval(function () { if (document.visibilityState === 'visible') pollAll(); }, 20000);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') pollAll(); });
    window.addEventListener('focus', pollAll);
  }

  function write(col, id, v) {
    var k = col + '/' + id, n = ++seq;
    pend.set(k, { v: v, n: n });
    var p = v === null ? call('del', { col: col, id: id }) : call('set', { col: col, id: id, data: v });
    return p.then(function () {
      var cur = pend.get(k);
      if (cur && cur.n === n) {
        pend.delete(k);
        var m = last[col] || (last[col] = new Map());
        if (v === null) m.delete(id); else m.set(id, v);
      }
    });
  }

  function colName(path) { return /cfg\/prefs$|\/prefs$/.test(path) ? 'config' : 'tareas'; }

  var db = {
    collection: function (path) {
      var col = colName(path);
      return {
        onSnapshot: function (cb, e) { watchers.push({ col: col, cb: cb, err: e }); poll(col).catch(function (x) { if (e) e(x); }); startPolling(); return function () {}; },
        doc: function (id) {
          return {
            set: function (v) { return write(col, String(id), Object.assign({}, v, { id: String(id) })); },
            delete: function () { return write(col, String(id), null); }
          };
        }
      };
    },
    doc: function (path) {
      var col = colName(path), id = 'prefs';
      return {
        onSnapshot: function (cb) {
          var tzChecked = false;
          docWatchers.push({ col: col, id: id, cb: function (sn) {
            // La hoja usa tu zona horaria para las alarmas: si viajas, se actualiza sola.
            if (!tzChecked && sn.exists) { tzChecked = true; var v = sn.data() || {}; if (v.tz !== TZ) write(col, id, Object.assign({}, v, { id: id, tz: TZ })).catch(function () {}); }
            cb(sn);
          } });
          poll(col).catch(function () {}); startPolling(); return function () {};
        },
        set: function (v) { return write(col, id, Object.assign({}, v, { id: id, tz: TZ })); }
      };
    }
  };

  /* ---------- conectores: Google Calendar y Gmail, a través de la hoja ---------- */
  var mcp = {
    callTool: function (server, tool, input) {
      input = input || {};
      if (server === 'Google Calendar') {
        if (tool === 'list_events') return call('cal_list', input).then(function (j) { return { payload: { events: j.events } }; });
        if (tool === 'create_event') return call('cal_create', input).then(function (j) { return { payload: { event: j.event } }; });
        if (tool === 'update_event') return call('cal_update', input).then(function (j) { return { payload: { event: j.event } }; });
      }
      if (server === 'Gmail' && tool === 'send_message') {
        return call('mail', { to: (input.to || [])[0], subject: input.subject, body: input.body }).then(function () { return { payload: {} }; });
      }
      return Promise.reject(err('server_not_connected', server + ' no está disponible fuera de Claude'));
    }
  };

  /* ---------- IA ---------- */
  var files = []; // archivos adjuntos para el próximo mensaje del chat
  var sample = {
    json: function (prompt) {
      var f = files; files = [];
      return call('ai', { prompt: prompt + '\n\nResponde únicamente con el objeto JSON.', files: f }).then(function (j) {
        if (!j.json) throw err('gas', 'La IA no devolvió un resultado válido');
        return j.json;
      });
    }
  };

  /* ---------- avisos del sistema (en lugar de los del Mac de Claude) ---------- */
  var hasN = 'Notification' in window;
  function nstate() { if (!hasN) return 'unavailable'; return Notification.permission === 'granted' ? 'granted' : Notification.permission === 'denied' ? 'denied' : 'prompt'; }
  var desktop = {
    install: { state: function () { return Promise.resolve('unavailable'); } },
    app: { dock: {
      setIcon: function () { return Promise.resolve({ written: false }); },
      setBadge: function (t) { try { if (navigator.setAppBadge) { if (t) navigator.setAppBadge(+t || 0); else navigator.clearAppBadge(); } } catch (e) {} return Promise.resolve(true); }
    } },
    permissions: {
      state: function () { return Promise.resolve(nstate()); },
      request: function () { return (hasN ? Notification.requestPermission() : Promise.resolve('denied')).then(function () { return { notifications: nstate() }; }); },
      manage: function () { return Promise.resolve(); }
    },
    notification: hasN ? { show: function (o) { try { if (Notification.permission === 'granted') new Notification('App Pendientes', { body: o.body, icon: 'icon-192.png' }); } catch (e) {} return Promise.resolve(); } } : null
  };

  /* ---------- pantalla para conectar con la hoja ---------- */
  function showSetup(msg) {
    if (document.getElementById('gasSetup')) return;
    var go = function () {
      var d = document.createElement('div');
      d.id = 'gasSetup';
      d.setAttribute('style', 'position:fixed;inset:0;z-index:200;background:rgba(15,20,40,.55);display:grid;place-items:center;padding:16px;font-family:inherit');
      var c = cfg();
      d.innerHTML = '<div style="background:var(--surface,#fff);color:var(--ink,#17203a);border-radius:16px;max-width:460px;width:100%;padding:22px 22px 18px;box-shadow:0 20px 60px rgba(0,0,0,.3)">' +
        '<h2 style="margin:0 0 6px;font-size:20px">Conectar con tu hoja de Google</h2>' +
        '<p style="margin:0 0 14px;color:var(--mut,#5b6680);font-size:14px">' + (msg ? '<b>' + msg + '</b> ' : '') + 'Pega la dirección de la aplicación web y la clave que te dio la hoja (menú <b>Pendientes › Ver mi clave</b>). Se pide una sola vez en cada dispositivo.</p>' +
        '<label style="font-size:13px;font-weight:600">Dirección (termina en /exec)</label>' +
        '<input id="gasU" style="width:100%;box-sizing:border-box;margin:4px 0 12px;padding:10px;border:1px solid var(--line,#d9e1ee);border-radius:10px;font:inherit" placeholder="https://script.google.com/macros/s/…/exec">' +
        '<label style="font-size:13px;font-weight:600">Clave</label>' +
        '<input id="gasK" style="width:100%;box-sizing:border-box;margin:4px 0 16px;padding:10px;border:1px solid var(--line,#d9e1ee);border-radius:10px;font:inherit" autocomplete="off">' +
        '<div style="display:flex;gap:8px;justify-content:flex-end"><button id="gasX" style="padding:9px 14px;border-radius:10px;border:1px solid var(--line,#d9e1ee);background:transparent;color:inherit;font:inherit">Ahora no</button>' +
        '<button id="gasOk" style="padding:9px 16px;border-radius:10px;border:0;background:var(--brand,#233268);color:#fff;font:inherit;font-weight:600">Conectar</button></div></div>';
      document.body.appendChild(d);
      document.getElementById('gasU').value = c.u || DEFAULT_URL;
      document.getElementById('gasK').value = c.k || '';
      document.getElementById('gasX').onclick = function () { d.remove(); };
      document.getElementById('gasOk').onclick = function () {
        var u = document.getElementById('gasU').value.trim(), k = document.getElementById('gasK').value.trim();
        if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(u)) { alertMsg('La dirección tiene que empezar con https://script.google.com/ y terminar en /exec'); return; }
        if (!k) { alertMsg('Falta la clave'); return; }
        setCfg({ u: u, k: k });
        location.reload();
      };
      function alertMsg(t) { var p = d.querySelector('p'); p.innerHTML = '<b style="color:#b42318">' + t + '</b>'; }
    };
    if (document.body) go(); else document.addEventListener('DOMContentLoaded', go);
  }

  /* ---------- claude.use(...) ---------- */
  var aiP = null;
  function aiReady() {
    if (!aiP) aiP = ready() ? call('ping').then(function (j) { return !!j.ai; }, function () { return false; }) : Promise.resolve(false);
    return aiP;
  }

  window.GAS = {
    call: call, ready: ready, setup: function () { showSetup(); }, tz: TZ,
    attach: function (list) { files = list || []; }, aiReady: aiReady
  };

  window.claude = {
    use: function (name) {
      if (!ready()) { if (name === 'db') showSetup(); return Promise.resolve(name === 'desktop' ? desktop : null); }
      switch (name) {
        case 'user': return Promise.resolve({ id: function () { return Promise.resolve('david'); } });
        case 'db': return Promise.resolve(db);
        case 'mcp': return Promise.resolve(mcp);
        case 'sample': return aiReady().then(function (ok) { return ok ? sample : null; });
        case 'desktop': return Promise.resolve(desktop);
        default: return Promise.resolve(null);
      }
    }
  };
})();
