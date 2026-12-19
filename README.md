# Overchat – Floating Chat for Twitch

Extensión para Firefox y Chrome/Chromium que muestra los mensajes del chat sobre el vídeo en modo normal, teatro y pantalla completa, tanto en directos como en VODs. Conserva el panel y sus mensajes al cambiar de modo. En los VODs sincroniza el chat replay con la posición del vídeo. Usa un fondo transparente y renderiza directamente los emotes de Twitch, 7TV, BTTV y FFZ y las insignias de cada usuario. En los directos también permite escribir en el chat a través del propio chat de Twitch.

## Instalación en Firefox

### Instalación permanente

Instálala desde [addons.mozilla.org](https://addons.mozilla.org/firefox/addon/overchat/), o abre con Firefox el `.xpi` firmado de la [última release](https://github.com/Antaneyes/twitch-chat-overlay/releases/latest). Las versiones firmadas también se guardan en `firmadas/` (no se suben a git).

### Carga temporal para usarla o probarla

1. Abre `about:debugging#/runtime/this-firefox`.
2. Pulsa **Cargar complemento temporal**.
3. Selecciona `dist/overchat-firefox-v<versión>.zip` o el `manifest.json` de `dist/firefox`.
4. Abre un directo o un VOD de Twitch. El overlay aparece solo; el botón de chat de los controles del reproductor lo muestra u oculta.
5. Si el popup de la extensión avisa de que no tiene acceso permanente a Twitch, pulsa **Permitir siempre en Twitch**. Sin ese permiso, Firefox solo ejecuta la extensión cuando se pulsa en el menú de extensiones y el botón del reproductor no siempre aparece.

La carga temporal desaparece al cerrar Firefox. Para una instalación permanente, el ZIP debe enviarse a [addons.mozilla.org](https://addons.mozilla.org/developers/) para que Mozilla lo firme; Firefox estable no instala permanentemente complementos locales sin firmar.

Esta versión requiere Firefox 142 o posterior para incluir la declaración de privacidad exigida actualmente por Mozilla.

## Instalación en Chrome/Chromium

1. Abre `chrome://extensions`.
2. Activa **Modo de desarrollador**.
3. Pulsa **Cargar descomprimida**.
4. Selecciona la carpeta `dist/chrome` (o la raíz del proyecto durante el desarrollo).
5. Abre un directo o un VOD de Twitch. El overlay aparece solo; el botón de chat de los controles del reproductor lo muestra u oculta.

Los emotes de Twitch, 7TV, BTTV y FFZ se cargan directamente. No hace falta abrir el panel lateral ni instalar las extensiones de 7TV, BTTV o FFZ. Si durante el directo se añade, renombra o quita un emote del canal, los de 7TV y BTTV se actualizan al momento y los de FFZ en unos cinco minutos.

## Uso

- Arrastra el panel cogiéndolo desde cualquier punto (también desde la barra superior, salvo sus controles).
- Redimensiónalo desde la esquina inferior derecha, sin límites: desde el 3 % hasta todo el reproductor.
- Al pasar el cursor aparece una barra con opacidad, escala de texto, restablecer y cierre. Restablecer posición y tamaño pide confirmación en la propia barra.
- Los mismos ajustes están disponibles en el icono de la extensión, donde además puedes elegir si el ancho y el alto se aplican al modo normal/teatro o a pantalla completa.
- La posición se guarda por separado para teatro y pantalla completa.
- El panel no tapa los controles del reproductor ni lo que otras extensiones (7TV, FFZ…) dejen encima del vídeo: se recorta hasta la parte visible.
- En los VODs el chat replay avanza siguiendo el tiempo actual del vídeo.
- Puedes desplazarte por el historial con la rueda del ratón. Mientras lees mensajes anteriores el chat no se mueve; un botón «↓ mensajes nuevos» te devuelve abajo.
- Al pasar el ratón por un emote aparece su ficha, como en el chat de Twitch: el emote en grande, su nombre, de dónde es (Twitch, 7TV, BTTV o FFZ) y, en los de terceros, su autor y si es del canal o global.
- Cada mensaje muestra las insignias del usuario (sub, mod, VIP…). Al pasar el ratón por una insignia aparece su nombre en el idioma del navegador y, en las de suscriptor, los meses suscrito.
- Si un mensaje es una respuesta, muestra a qué responde; al pulsar esa línea el chat salta al mensaje original y lo resalta (solo en directo: el chat replay de los VODs no indica a qué mensaje responde cada respuesta).
- Al pulsar un nombre se abre su ficha: banner, avatar, insignias, fecha de creación de la cuenta, seguidores y los mensajes que ha escrito desde que abriste el canal (hasta 100). Pulsando uno de esos mensajes el chat salta a él, y su nombre en la ficha abre el perfil en una pestaña nueva.
- Los mensajes que te mencionan o responden a ti se resaltan en morado.
- En la caja de escritura, `Tab` autocompleta emotes (de 7TV, BTTV, FFZ y los de Twitch que hayan salido en el chat) y, empezando por `@`, nombres de quien ha escrito. `Tab` avanza y `Mayús+Tab` retrocede.
- En el popup puedes ocultar bots conocidos (Nightbot, StreamElements…), comandos que empiezan por `!` y usuarios concretos.
- Los mensajes borrados, de usuarios con timeout o baneados no desaparecen: se atenúan, se tachan y llevan una etiqueta (`BORRADO`, `TIMEOUT 10 MIN`, `BANEADO`).
- En los directos, pulsa `Intro` (sin estar escribiendo en otro campo) para abrir la caja de escritura y `Esc` para cerrarla. Funciona aunque hayas desactivado el overlay con el botón del reproductor (por ejemplo, si el streamer ya muestra el chat en el directo): entonces solo aparece la caja de escritura. El mensaje se envía a través del chat de Twitch, así que necesitas haber iniciado sesión y tener el chat cargado en la página. La caja muestra los modos activos del canal (solo seguidores, modo lento…). Si Twitch no deja enviar el mensaje (normas del chat por aceptar, chat solo para seguidores o suscriptores…), su aviso aparece dentro de la caja con los mismos botones; al pulsarlos, el mensaje se reintenta sin tener que reescribirlo.
- El control de fondo va desde completamente transparente hasta negro al 80 %. Las fichas, la caja de escritura y los avisos usan un fondo translúcido desenfocado a juego.

## Desarrollo y empaquetado

No hay dependencias de ejecución ni de desarrollo.

```bash
npm test
npm run package
```

El empaquetado genera:

- `dist/firefox/` y `dist/overchat-firefox-v<versión>.zip` para Firefox.
- `dist/chrome/` y `dist/overchat-chrome-v<versión>.zip` para Chrome.

La versión se define en `manifest.json` y debe coincidir con `package.json` (lo comprueban los tests y el script de empaquetado). Los ZIP se crean con `zip` o, si no está instalado, con `bsdtar`. El manifest de Firefox se genera a partir de `manifest.json` añadiendo `manifests/firefox-overrides.json`.

## Privacidad y permisos

La extensión solicita `storage` y acceso a Twitch, a su API GraphQL, a las API de 7TV, BTTV y FFZ y a los marcos de extensiones de Twitch (`*.ext-twitch.tv`). En estos últimos solo escucha la tecla `Intro` para abrir la caja de escritura cuando el foco está en una extensión colocada sobre el vídeo; no lee ni modifica su contenido. Lee el chat público de Twitch en modo anónimo y consulta el endpoint que usa Twitch para el chat replay de VODs. Al abrir la ficha de un usuario pide a Twitch sus datos públicos de perfil (avatar, banner, descripción, fecha de creación y seguidores). Para resaltar tus menciones lee únicamente la cookie `login` de Twitch, que contiene tu nombre de usuario. No lee tokens ni cookies de sesión, no solicita inicio de sesión, no envía telemetría y no ejecuta código remoto.

Solo envía mensajes al chat cuando tú los escribes en la caja del overlay: los introduce en el campo de chat nativo de Twitch y pulsa su botón de enviar, con tu sesión de Twitch.

## Limitaciones

Twitch puede modificar el protocolo, el endpoint de chat replay o la interfaz del reproductor, y 7TV puede cambiar su API. En directos muestra mensajes nuevos desde que se activa; en VODs consulta los mensajes cercanos a la posición actual del vídeo. Los mensajes moderados solo se marcan en directo: el chat replay de los VODs no incluye esa información.
