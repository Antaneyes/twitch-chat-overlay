# Política de privacidad de Overchat

Última actualización: 19 de diciembre de 2026

Overchat es una extensión para navegador que muestra el chat de Twitch encima del reproductor de vídeo de twitch.tv. No tiene cuentas, anuncios ni analíticas, y su autor no recibe ni almacena ningún dato de quien la usa.

## Qué datos usa y para qué

- **Ajustes de la extensión** (posición y tamaño de la caja, opacidad, tamaño de letra, filtros): se guardan en el almacenamiento del navegador y, si tienes la sincronización activada, en la sincronización de tu navegador. No salen de ahí.
- **Tu nombre de usuario de Twitch:** se lee de la cookie `login` de twitch.tv únicamente para resaltar los mensajes que te mencionan. No se envía a ningún sitio. Overchat no lee tokens ni cookies de sesión.
- **Canal o VOD que estás viendo:** su identificador se envía a estos servicios para mostrar el chat:
  - Twitch (`gql.twitch.tv` e `irc-ws.chat.twitch.tv`): chat del directo en modo anónimo, chat de los VODs e insignias.
  - 7TV (`7tv.io` y `events.7tv.io`), BetterTTV (`api.betterttv.net` y `sockets.betterttv.net`) y FrankerFaceZ (`api.frankerfacez.com`): emotes del canal y sus cambios durante el directo.

  Estas peticiones se hacen directamente desde tu navegador a esos servicios, sujetas a sus propias políticas de privacidad.
- **Fichas de usuario:** al pulsar el nombre de alguien del chat, su nombre de usuario se envía a Twitch (`gql.twitch.tv`) para mostrar su perfil público (avatar, banner, descripción, fecha de creación de la cuenta y seguidores). El historial de mensajes de la ficha sale de los mensajes que el chat ya ha mostrado y no se guarda: se borra al cambiar de canal o cerrar la pestaña.
- **Mensajes que escribes:** solo se envían cuando tú pulsas enviar, y se envían a través del propio chat de Twitch, con tu sesión, como si los escribieras en él.

## Qué no hace

- No vende ni comparte datos con nadie.
- No envía datos a servidores del autor (no los hay).
- No usa los datos para publicidad, perfiles ni ningún fin distinto de mostrar el chat.

## Contacto

Para cualquier duda sobre esta política, usa la página de soporte del complemento en addons.mozilla.org.

---

# Overchat privacy policy (English)

Last updated: December 19, 2026

Overchat is a browser extension that shows Twitch chat on top of the twitch.tv video player. It has no accounts, ads or analytics, and its author does not receive or store any user data.

- **Extension settings** are stored in browser storage (and browser sync, if enabled) and never leave it.
- **Your Twitch username** is read from twitch.tv's `login` cookie only to highlight messages that mention you. It is not sent anywhere. Overchat does not read tokens or session cookies.
- **The channel or VOD you are watching:** its ID is sent to Twitch (`gql.twitch.tv`, `irc-ws.chat.twitch.tv`), 7TV (`7tv.io`, `events.7tv.io`), BetterTTV (`api.betterttv.net`, `sockets.betterttv.net`) and FrankerFaceZ (`api.frankerfacez.com`) to load chat, emotes (including changes made during the stream) and badges. These requests go directly from your browser to those services.
- **User cards:** when you click someone's name in chat, their username is sent to Twitch (`gql.twitch.tv`) to show their public profile (avatar, banner, description, account creation date and followers). The card's message history comes from messages the chat has already shown and is not stored: it is cleared when you change channel or close the tab.
- **Messages you write** are only sent when you press send, through Twitch's own chat, with your session.

Overchat does not sell or share data, has no servers of its own, and does not use data for advertising or profiling.

Contact: use the add-on's support page on addons.mozilla.org.
