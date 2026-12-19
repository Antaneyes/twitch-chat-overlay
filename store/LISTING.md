# Fichas de las tiendas

Textos para la Chrome Web Store y addons.mozilla.org (AMO). Las capturas están en `screenshots/` (1280×800) y la imagen promocional pequeña de Chrome en `promo-440x280.png`.

## Nombre

Overchat – Floating Chat for Twitch

## Resumen (AMO, máx. 250 caracteres) / descripción corta

**ES:** El chat de Twitch, transparente y encima del vídeo, en directos y VODs. Emotes de 7TV, BTTV y FFZ, insignias, respuestas y menciones. Escribe sin salir de pantalla completa.

**EN:** Twitch chat on top of the video, transparent, for live streams and VODs. 7TV, BTTV and FFZ emotes, badges, replies and mentions. Chat without leaving fullscreen.

## Descripción

### Español

Overchat pone el chat de Twitch encima del vídeo, con fondo transparente, para que puedas seguir la conversación en modo teatro o en pantalla completa sin encoger el reproductor.

**Lo que hace**
- Muestra el chat sobre el vídeo en directos y VODs. En los VODs, el chat avanza sincronizado con el vídeo.
- Mueve la caja a donde quieras y dale el tamaño que quieras, desde muy pequeña hasta todo el reproductor. La posición se guarda en proporción al reproductor, así que no se descoloca al cambiar de monitor o de resolución.
- Se aparta sola de los controles y menús del reproductor: puedes cambiar la calidad o salir de pantalla completa con el chat encima.
- Emotes de Twitch, 7TV, BTTV y FFZ sin instalar nada más. Pasa el ratón por un emote para ver su ficha: nombre, de dónde es y quién lo subió.
- Insignias (sub, mod, VIP…) con su ficha al pasar el ratón, respuestas («respondiendo a…») y tus menciones resaltadas. Pulsa una respuesta para saltar al mensaje original.
- Pulsa un nombre para ver su ficha: avatar, insignias, antigüedad de la cuenta, seguidores y los mensajes que ha escrito en el chat.
- Los mensajes borrados, de usuarios con timeout o baneados no desaparecen: se atenúan y llevan una etiqueta.
- Escribe en el chat sin salir de pantalla completa: pulsa Intro, escribe y envía. Tab autocompleta emotes y @nombres. Si Twitch no deja enviar (normas del canal, chat solo para seguidores…), el aviso aparece en la propia caja.
- Desplázate por el historial con la rueda del ratón; un botón te devuelve a los mensajes nuevos.
- Filtros para ocultar bots, comandos (!…) y usuarios concretos.
- Ajusta la opacidad del fondo y el tamaño del texto desde la propia caja o desde el icono de la extensión.

**Privacidad**
Overchat no tiene cuentas, anuncios ni analíticas. Lee el chat público de Twitch de forma anónima y solo escribe cuando tú envías un mensaje, a través del propio chat de Twitch. Para cargar los emotes consulta las API públicas de 7TV, BTTV y FFZ con el identificador del canal que estás viendo.

Overchat es un proyecto independiente y no está afiliado a Twitch, 7TV, BetterTTV ni FrankerFaceZ.

### English

Overchat puts Twitch chat on top of the video with a transparent background, so you can follow the conversation in theatre mode or fullscreen without shrinking the player.

**What it does**
- Shows chat over the video for live streams and VODs. On VODs, chat replay stays in sync with the video.
- Move the box anywhere and make it any size, from tiny to the whole player. Its position is stored relative to the player, so it stays in place across monitors and resolutions.
- Moves out of the way of the player controls and menus, so you can change quality or exit fullscreen with chat on top.
- Twitch, 7TV, BTTV and FFZ emotes with nothing else to install. Hover an emote to see its card: name, provider and author.
- Badges (sub, mod, VIP…) with a card on hover, replies and highlighted mentions. Click a reply to jump to the original message.
- Click a username to see their card: avatar, badges, account age, followers and the messages they sent in chat.
- Deleted, timed-out and banned messages don't vanish: they're dimmed and labelled.
- Chat without leaving fullscreen: press Enter, type and send. Tab completes emotes and @names. If Twitch blocks the message (channel rules, followers-only chat…), the notice shows up right in the box.
- Scroll back through chat with the mouse wheel; a button takes you back to new messages.
- Filters to hide bots, commands (!…) and specific users.
- Adjust background opacity and text size from the box itself or the extension icon.

**Privacy**
Overchat has no accounts, ads or analytics. It reads public Twitch chat anonymously and only writes when you send a message, through Twitch's own chat. To load emotes it queries the public 7TV, BTTV and FFZ APIs with the ID of the channel you are watching.

Overchat is an independent project and is not affiliated with Twitch, 7TV, BetterTTV or FrankerFaceZ.

## Categoría

- Chrome: Entretenimiento (Entertainment). Alternativa: Comunicación.
- AMO: Social y comunicación; Juegos y entretenimiento.

## Chrome: pestaña «Prácticas de privacidad»

**Propósito único**
Mostrar el chat de Twitch superpuesto sobre el reproductor de vídeo de twitch.tv y permitir escribir en él sin salir de la pantalla completa.

**Justificación de permisos**
- `storage`: guardar los ajustes del usuario (posición, tamaño, opacidad, filtros).
- `https://www.twitch.tv/*`: mostrar el chat encima del reproductor de twitch.tv y enviar mensajes a través del chat de la propia página.
- `https://gql.twitch.tv/*`: obtener el chat de los VODs, las insignias de Twitch y los datos públicos de perfil del usuario cuya ficha se abre.
- `https://7tv.io/*`, `https://api.betterttv.net/*`, `https://api.frankerfacez.com/*`: obtener los emotes de 7TV, BTTV y FFZ del canal.
- `https://*.ext-twitch.tv/*`: detectar la tecla Intro cuando el foco está en una extensión de Twitch colocada sobre el vídeo, para abrir la caja de escritura.

**Código remoto:** No, no uso código remoto.

**Uso de datos**
- Marcar: **Historial web**. El identificador del canal o del VOD que se está viendo se envía a las API de 7TV, BTTV, FFZ y Twitch para cargar emotes, insignias y el chat de los VODs. Al abrir la ficha de un usuario del chat, su nombre de usuario se envía a Twitch para obtener su perfil público.
- Certificar las tres casillas: no se venden datos a terceros, no se usan para fines ajenos al propósito único y no se usan para determinar solvencia ni conceder préstamos.

**URL de la política de privacidad:** publicar `PRIVACY.md` (ver más abajo) y poner aquí su URL.

## AMO

- Política de privacidad: pegar el contenido de `PRIVACY.md` en el campo de política de privacidad del complemento.
- Licencia: MIT.
- Notas para los revisores: «No hay código minificado ni generado; el ZIP contiene el código fuente tal cual. Las peticiones de red van a gql.twitch.tv, irc-ws.chat.twitch.tv, 7tv.io, events.7tv.io, api.betterttv.net, sockets.betterttv.net y api.frankerfacez.com, solo para mostrar el chat, los emotes y las insignias.»
