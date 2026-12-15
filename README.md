# App Pendientes David

App personal de pendientes: Hoy, Próximos y A futuro, timeline, alarmas y Google Calendar.

- **La App** (esta carpeta) se publica con GitHub Pages: `https://davosum.github.io/pendientes/`.
- **Los datos** viven en la hoja de Google «App Pendientes David (datos)».
- **El servidor** es el Apps Script pegado a esa hoja (`apps-script/Code.gs`): guarda y lee los pendientes, manda el correo «Alarma de tarea: …» aunque la App esté cerrada, revisa los correos con asunto «Pendiente para David: …» y hace de puente con Google Calendar y la IA.

En la hoja no hay claves en el código: la clave de la App se genera en `setup()` y cada dispositivo la guarda una sola vez.

## Pendientes desde otras apps (por ejemplo, la de CECAPFI)

Mandar un correo a la cuenta dueña de la hoja con asunto `Pendiente para David: <título>`. En el cuerpo se puede poner una línea `Fecha: 2027-01-20` (o `Fecha: 2027-01-20 10:30`) y otra `Alarma: 2027-01-20 10:15`. Cada 5 minutos la hoja lo suma a Hoy.

## Archivos

- `index.html`: la App (mismo diseño que la versión en Claude).
- `gas.js`: puente entre la App y la hoja.
- `config.js`: dirección de la aplicación web de Apps Script.
- `apps-script/Code.gs`: código del servidor (se pega en Extensiones › Apps Script de la hoja).
- `tools/adapt.py`: convierte la versión de Claude en esta.
