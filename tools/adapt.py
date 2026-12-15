"""Convierte el index.html de la versión Claude (artefacto) en la versión Google (GitHub Pages + Apps Script)."""
import re
import sys

src, dst = sys.argv[1], sys.argv[2]
s = open(src, encoding='utf-8').read()


def R(a, b, cnt=1):
    global s
    n = s.count(a)
    assert n == cnt, (n, a[:90])
    s = s.replace(a, b)


# Cabecera: íconos como archivos y etiquetas de app instalable
s, n = re.subn(r'<link rel="icon" type="image/svg\+xml" href="data:[^"]*">\n<link rel="apple-touch-icon" href="data:[^"]*">',
               '<link rel="icon" type="image/svg+xml" href="icon.svg">\n<link rel="apple-touch-icon" href="apple-touch-icon.png">\n'
               '<link rel="manifest" href="manifest.webmanifest">\n<meta name="apple-mobile-web-app-capable" content="yes">\n'
               '<meta name="mobile-web-app-capable" content="yes">\n<meta name="apple-mobile-web-app-title" content="Pendientes">\n'
               '<meta name="theme-color" content="#233268">', s, count=1)
assert n == 1
R('<script type="application/json" id="claude-artifacts-manifest">{"permissions":["notifications"]}</script>\n', '')

# Puente con la hoja antes del código de la app
R('\n<script>\n', '\n<script src="config.js"></script>\n<script src="gas.js"></script>\n<script>\n')

# Mensajes de guardado
R("db:'Guardado en tu cuenta de Claude: lo ves igual en cualquier dispositivo.'",
  "db:'Guardado en tu hoja de Google: lo ves igual en cualquier dispositivo.'")
R("slow:'Conectando con tu cuenta… mientras tanto se guarda en este navegador.',err:'No se pudo guardar en tu cuenta; lo último quedó en este navegador.'",
  "slow:'Conectando con tu hoja de Google… mientras tanto se guarda en este navegador.',err:'No se pudo guardar en tu hoja de Google; lo último quedó en este navegador.'")

# Sin tareas programadas de Claude: la hoja revisa las alarmas cada minuto
R("function queueSync(id){later('sync'+id,()=>syncAlarm(id),1800)}",
  "function queueSync(id){/* las alarmas con la app cerrada las revisa tu hoja de Google cada minuto */}")
R("async function delTrig(tid){if(!tid||!caps.mcp)return;", "async function delTrig(tid){return;if(!tid||!caps.mcp)return;")
R("function resyncAll(){for(const t of tasks.values())if(!t.done&&(t.alarm||t.trig))queueSync(t.id)}", "function resyncAll(){}")

# El correo de la alarma lo manda la hoja (así nunca sale dos veces)
old = s[s.index('function sendRing(t){'):s.index('function ring(t){')]
R(old, """function sendRing(t){if(!ui.mailOn){mailSt[t.id]='';return}
 if(!window.GAS||!GAS.ready()){mailSt[t.id]='No mandé el correo: la app no está conectada con tu hoja de Google.';showAlarm();return}
 mailSt[t.id]='Avisando por correo…';showAlarm();
 GAS.call('ring',{id:t.id}).then(j=>{mailSt[t.id]=j.sent?'Correo enviado a '+j.to+'.':j.already?'El correo ya salió a '+j.to+'.':'';showAlarm()},e=>{mailSt[t.id]='ERR '+(e&&e.message||'No se pudo mandar el correo');showAlarm()})}
""")

# Errores: mostrar el mensaje de la hoja
R("function gErr(e,N){N=N||'Google Calendar';const c=e&&e.code;",
  "function gErr(e,N){N=N||'Google Calendar';const c=e&&e.code;if(['gas','offline','auth','setup'].includes(c))return N+': '+((e&&e.message)||'sin respuesta de tu hoja');")
R("res.reply+=' No se pudo consultar a Claude, así que lo interpreté de forma básica.'",
  "res.reply+=' No se pudo consultar a la IA, así que lo interpreté de forma básica.'")

# Correo de alarmas
R("""<p class="note">El correo sale desde tu Gmail conectado en Claude. Para que llegue aunque la app esté cerrada, cada alarma crea una tarea programada en tu cuenta de Claude (las ves en tu lista de tareas programadas); se borra o se cambia sola cuando cambias o quitas la alarma. Estado: <b>${esc(caps.cloud)}</b>.</p>""",
  """<p class="note">El correo sale desde el Gmail dueño de tu hoja de Google. La hoja revisa las alarmas cada minuto, así que el correo llega aunque la app esté cerrada, y nunca sale dos veces.</p>""")
R("toast('Para esto la app tiene que estar guardando en tu cuenta de Claude.')",
  "toast('Para esto la app tiene que estar guardando en tu hoja de Google.')")

# Ayuda
R("<p><b>Alarmas.</b> Las de esta app suenan mientras la app está abierta; si la instalas en el Mac, también llegan como aviso del sistema. Si el pendiente está en Google Calendar, su alarma viaja con el evento y llega al Mac y al celular aunque esta app esté cerrada.</p>",
  "<p><b>Alarmas.</b> Suenan en la app si está abierta y, además, tu hoja de Google manda el correo «Alarma de tarea: …» aunque la app esté cerrada. Si el pendiente está en Google Calendar, su aviso viaja también con el evento.</p>")
old = s[s.index("function installHelp(){"):s.index("async function doInstall(){")]
R(old, """function installHelp(){help('Instalar como app',`<p><b>En el Mac (Chrome).</b> Menú <b>⋮ › Transmitir, guardar y compartir › Instalar página como app</b>. Queda en el Dock con su ícono y ventana propia.</p>
<p><b>En el Mac (Safari).</b> Menú <b>Archivo › Agregar al Dock</b>.</p>
<p><b>En el iPhone (Safari).</b> Botón <b>Compartir › Agregar a pantalla de inicio</b>. Se abre como app, sin barras del navegador.</p>
<p class="note">Tus pendientes son los mismos en todos lados porque se guardan en tu hoja de Google. En cada dispositivo nuevo la app te pide una sola vez la clave de tu hoja.</p>`)}
""")
old = s[s.index("async function doInstall(){"):s.index("$('#instBtn').onclick=doInstall;")]
R(old, """let bip=null;addEventListener('beforeinstallprompt',e=>{e.preventDefault();bip=e;renderInstall()});
const standalone=()=>matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
async function doInstall(){if(bip){try{bip.prompt();const r=await bip.userChoice;bip=null;if(r&&r.outcome==='accepted')toast('Instalando… la encontrarás en tus apps.',5000);renderInstall();return}catch(e){}}installHelp()}
function renderInstall(){const b=$('#instBtn');b.hidden=standalone();b.querySelector('span').textContent='Instalar como app'}
""")

# Menú de configuración
R("""<span class="t">Avisos del Mac</span>""", """<span class="t">Avisos del sistema</span>""")
R("""else it.push(`<button data-cfg="install"><svg class="ic"><use href="#mac"/></svg><span><span class="t">${caps.install==='installed'?'Abrir en el Mac':'Instalar en el Mac'}</span><span class="s">Ventana propia y avisos del sistema</span></span></button>`);""",
  """if(!standalone())it.push(`<button data-cfg="install"><svg class="ic"><use href="#mac"/></svg><span><span class="t">Instalar como app</span><span class="s">En el Mac y en el iPhone</span></span></button>`);""")
R("""it.push(`<button data-cfg="help">""", """it.push(`<button data-cfg="gas"><svg class="ic"><use href="#help"/></svg><span><span class="t">Conexión con tu hoja</span><span class="s">${window.GAS&&GAS.ready()?'Conectada':'Falta conectar'}</span></span></button>`);
 it.push(`<button data-cfg="help">""")
R("  if(k==='mail')mailCfg();", "  if(k==='mail')mailCfg();\n  if(k==='gas'&&window.GAS)GAS.setup();")

open(dst, 'w', encoding='utf-8').write(s)
print('ok')
