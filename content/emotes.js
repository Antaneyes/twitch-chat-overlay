(function () {
  "use strict";

  const T = globalThis.__tco;
  if (!T) return;
  const { Core, CONSTANTS, state, trimCollection, currentVodId } = T;

  // ---------- Emotes de 7TV, BTTV y FFZ ----------

  const scopeLabel = (channel) => channel ? "Emote del canal" : "Emote global";

  const EMOTE_SOURCES = {
    global: {
      "7TV": "https://7tv.io/v3/emote-sets/global",
      BTTV: "https://api.betterttv.net/3/cached/emotes/global",
      FFZ: "https://api.frankerfacez.com/v1/set/global"
    },
    channel: {
      "7TV": (roomId) => `https://7tv.io/v3/users/twitch/${roomId}`,
      BTTV: (roomId) => `https://api.betterttv.net/3/cached/users/twitch/${roomId}`,
      FFZ: (roomId) => `https://api.frankerfacez.com/v1/room/id/${roomId}`
    }
  };

  function resetThirdPartyEmotes() {
    stopLiveEmotes();
    state.emotesGeneration += 1;
    state.emotes.clear();
    state.emoteLayers.clear();
    state.emotesLoadedFor = "";
    state.badges.clear();
    for (const [provider, url] of Object.entries(EMOTE_SOURCES.global)) loadEmoteSet(provider, url, false);
    loadBadges("");
  }

  function loadChannelEmotes(roomId) {
    if (state.emotesLoadedFor === roomId) return;
    state.emotesLoadedFor = roomId;
    // En un VOD suelto los emotes no cambian mientras se ve: basta con la carga inicial.
    if (currentVodId()) for (const provider of Object.keys(EMOTE_SOURCES.channel)) loadChannelSet(provider, roomId);
    else startLiveEmotes(roomId);
    loadBadges(roomId);
  }

  function rerenderMessages() {
    state.list?.querySelectorAll(".tco-message").forEach((row) => {
      const body = row.querySelector(".tco-body");
      if (body && row._tcoMessage) {
        body.replaceChildren();
        renderBody(body, row._tcoMessage);
      }
      if (row._tcoMessage) renderBadges(row, row._tcoMessage);
    });
  }

  const loadChannelSet = (provider, roomId) => loadEmoteSet(provider, EMOTE_SOURCES.channel[provider](roomId), true);

  const layerKey = (provider, channel) => `${provider}/${channel ? "channel" : "global"}`;

  function channelLayer(provider) {
    const key = layerKey(provider, true);
    if (!state.emoteLayers.has(key)) state.emoteLayers.set(key, { provider, channel: true, emotes: new Map() });
    return state.emoteLayers.get(key).emotes;
  }

  // Mezcla las capas de menor a mayor prioridad: si se quita un emote, vuelve a
  // verse el que tapaba con el mismo nombre.
  function mergeEmotes() {
    const priority = ({ provider, channel }) => Core.EMOTE_PRIORITY[provider] + (channel ? 10 : 0);
    state.emotes.clear();
    for (const layer of [...state.emoteLayers.values()].sort((a, b) => priority(a) - priority(b))) {
      for (const [name, info] of layer.emotes) {
        state.emotes.set(name, { ...info, provider: layer.provider, scope: scopeLabel(layer.channel) });
      }
    }
  }

  // Pinta los emotes recién añadidos en los mensajes que los tenían como texto.
  // Los ya pintados no se tocan, aunque después se hayan quitado del canal.
  function renderNewEmotes() {
    mergeEmotes();
    for (const body of state.list?.querySelectorAll(".tco-body") || []) {
      for (const node of [...body.childNodes]) {
        const emote = node.nodeType === Node.TEXT_NODE && state.emotes.get(node.data);
        if (emote) node.replaceWith(makeEmote(emote.src, node.data, emote));
      }
    }
  }

  // Devuelve la respuesta del proveedor, o null si falló o ya no corresponde.
  async function loadEmoteSet(provider, url, channel) {
    const generation = state.emotesGeneration;
    try {
      const response = await fetch(url);
      if (!response.ok) return null;
      const data = await response.json();
      // Ignora respuestas que llegan después de cambiar de canal o de VOD.
      if (generation !== state.emotesGeneration) return null;
      const key = layerKey(provider, channel);
      const reload = state.emoteLayers.has(key);
      state.emoteLayers.set(key, { provider, channel, emotes: new Map(Core.parseEmoteSet(provider, data, channel)) });
      if (reload) renderNewEmotes();
      else {
        mergeEmotes();
        rerenderMessages();
      }
      return data;
    } catch (_) { return null; /* Si un proveedor no responde, el resto de emotes y el texto siguen funcionando. */ }
  }

  // ---------- Cambios de emotes durante el directo ----------

  // 7TV y BTTV avisan por WebSocket. FFZ se vuelve a consultar cada pocos
  // minutos: su respuesta es pequeña.
  function startLiveEmotes(roomId) {
    stopLiveEmotes();
    const live = { sockets: new Set(), timers: new Set() };
    state.liveEmotes = live;
    startSevenTv(live, roomId);
    startBttv(live, roomId);
    loadChannelSet("FFZ", roomId);
    live.ffzTimer = setInterval(() => loadChannelSet("FFZ", roomId), CONSTANTS.FFZ_REFRESH_DELAY);
  }

  function stopLiveEmotes() {
    const live = state.liveEmotes;
    if (!live) return;
    state.liveEmotes = null;
    clearInterval(live.ffzTimer);
    for (const timer of live.timers) clearTimeout(timer);
    for (const socket of live.sockets) socket.close();
  }

  function liveTimeout(live, callback, delay) {
    const timer = setTimeout(() => {
      live.timers.delete(timer);
      callback();
    }, delay);
    live.timers.add(timer);
    return timer;
  }

  function cancelLiveTimeout(live, timer) {
    clearTimeout(timer);
    live.timers.delete(timer);
  }

  // Mantiene un WebSocket JSON abierto mientras `live` siga vigente.
  function openLiveSocket(live, url, { onOpen, onMessage }) {
    let attempts = 0;
    let connections = 0;
    const open = () => {
      if (state.liveEmotes !== live) return;
      let socket;
      let silenceTimer = 0;
      let silenceLimit = 0;
      let closed = false;
      let openedAt = 0;
      const onClose = () => {
        if (closed) return;
        closed = true;
        cancelLiveTimeout(live, silenceTimer);
        live.sockets.delete(socket);
        if (state.liveEmotes !== live) return;
        if (openedAt && Date.now() - openedAt > 60000) attempts = 0;
        // Espera creciente y con azar para no reconectar todos a la vez.
        const delay = Math.min(5000 * 2 ** attempts, 300000) * (0.5 + Math.random() / 2);
        attempts += 1;
        liveTimeout(live, open, delay);
      };
      // Tras suspender el equipo, el socket puede quedar mudo sin llegar a cerrarse.
      const watchSilence = () => {
        cancelLiveTimeout(live, silenceTimer);
        if (silenceLimit) silenceTimer = liveTimeout(live, () => { socket.close(); onClose(); }, silenceLimit);
      };
      const connection = {
        send: (message) => { if (socket.readyState === 1) socket.send(JSON.stringify(message)); },
        expectEvery: (ms) => { silenceLimit = ms; watchSilence(); },
        close: () => socket.close()
      };
      try { socket = new WebSocket(url); } catch (_) { onClose(); return; }
      live.sockets.add(socket);
      socket.addEventListener("open", () => {
        if (state.liveEmotes !== live || closed) return;
        connections += 1;
        openedAt = Date.now();
        onOpen?.(connection, connections > 1);
      });
      socket.addEventListener("message", (event) => {
        if (state.liveEmotes !== live || closed) return;
        watchSilence();
        let message;
        try { message = JSON.parse(event.data); } catch (_) { return; }
        onMessage(message, connection, connections > 1);
      });
      socket.addEventListener("close", onClose);
      socket.addEventListener("error", () => socket.close());
    };
    open();
  }

  async function startSevenTv(live, roomId) {
    let connection = null;
    let reloadTimer = 0;
    let subscribed = [];

    const subscribe = (data) => {
      const wanted = [
        data.emote_set?.id && { type: "emote_set.update", condition: { object_id: data.emote_set.id } },
        data.user?.id && { type: "user.update", condition: { object_id: data.user.id } }
      ].filter(Boolean);
      const missingFrom = (list) => (item) => !list.some((other) => other.type === item.type && other.condition.object_id === item.condition.object_id);
      for (const d of subscribed.filter(missingFrom(wanted))) connection?.send({ op: 36, d });
      for (const d of wanted.filter(missingFrom(subscribed))) connection?.send({ op: 35, d });
      subscribed = wanted;
    };

    const reload = () => {
      cancelLiveTimeout(live, reloadTimer);
      reloadTimer = liveTimeout(live, async () => {
        const data = await loadChannelSet("7TV", roomId);
        if (data && state.liveEmotes === live) subscribe(data);
      }, 500);
    };

    const initial = await loadChannelSet("7TV", roomId);
    // Sin cuenta de 7TV no hay nada a lo que suscribirse.
    if (state.liveEmotes !== live || !initial) return;
    subscribe(initial);
    openLiveSocket(live, "wss://events.7tv.io/v3", {
      onMessage({ op, d }, current, reconnected) {
        if (op === 1) {
          connection = current;
          current.expectEvery((Number(d?.heartbeat_interval) || 45000) * 3);
          for (const subscription of subscribed) current.send({ op: 35, d: subscription });
          // Recupera lo que haya cambiado mientras no había conexión.
          if (reconnected) reload();
        } else if (op === 4 || op === 7) current.close();
        else if (op === 0 && d?.type === "emote_set.update") {
          const isActive = subscribed.some((item) => item.type === d.type && item.condition.object_id === d.body?.id);
          if (isActive && Core.applySevenTvUpdate(channelLayer("7TV"), d.body)) renderNewEmotes();
        } else if (op === 0 && d?.type === "user.update" && Core.changesSevenTvSet(d.body)) reload();
      }
    });
  }

  async function startBttv(live, roomId) {
    const channel = `twitch:${roomId}`;
    await loadChannelSet("BTTV", roomId);
    if (state.liveEmotes !== live) return;
    openLiveSocket(live, "wss://sockets.betterttv.net/ws", {
      onOpen(connection, reconnected) {
        connection.send({ name: "join_channel", data: { name: channel } });
        if (reconnected) loadChannelSet("BTTV", roomId);
      },
      onMessage({ name, data }) {
        if (data?.channel === channel && Core.applyBttvEvent(channelLayer("BTTV"), name, data)) renderNewEmotes();
      }
    });
  }

  // ---------- Insignias ----------

  // Las insignias globales se piden una vez; las del canal (subs, bits…) pisan a las globales.
  async function loadBadges(roomId) {
    const generation = state.emotesGeneration;
    const fields = "setID version title imageURL(size: DOUBLE) large: imageURL(size: QUADRUPLE)";
    const query = roomId
      ? { query: `query($id: ID!) { user(id: $id) { broadcastBadges { ${fields} } } }`, variables: { id: roomId } }
      : { query: `query { badges { ${fields} } }` };
    try {
      // Con Accept-Language Twitch devuelve los títulos traducidos («Moderador»…).
      const headers = { ...CONSTANTS.GQL_HEADERS, "Accept-Language": navigator.language || "es-ES" };
      const response = await fetch("https://gql.twitch.tv/gql", { method: "POST", headers, body: JSON.stringify(query) });
      if (!response.ok) return;
      const result = await response.json();
      if (generation !== state.emotesGeneration) return;
      const badges = roomId ? result?.data?.user?.broadcastBadges : result?.data?.badges;
      for (const badge of badges || []) {
        if (!badge?.setID || !badge.imageURL) continue;
        const key = `${badge.setID}/${badge.version}`;
        if (!roomId && state.badges.get(key)?.channel) continue;
        state.badges.set(key, { src: badge.imageURL, large: badge.large || badge.imageURL, title: badge.title || badge.setID, channel: Boolean(roomId) });
      }
      rerenderMessages();
    } catch (_) { /* Sin insignias, los mensajes se muestran igual. */ }
  }

  function renderBadges(row, message) {
    row.querySelector(".tco-badges")?.remove();
    const images = (message.badges || []).map((badge) => {
      const info = state.badges.get(`${badge.setID}/${badge.version}`);
      if (!info) return null;
      const image = document.createElement("img");
      image.className = "tco-badge";
      image.src = info.src;
      image.alt = info.title;
      // Misma ficha que los emotes, como la de Twitch al pasar el ratón.
      const months = Number(message.badgeInfo?.[badge.setID]);
      const detail = badge.setID === "subscriber" && months > 0 ? `${months} ${months === 1 ? "mes" : "meses"} suscrito` : "";
      image._tcoEmote = { name: info.title, large: info.large, provider: "", scope: detail, badge: true };
      return image;
    }).filter(Boolean);
    if (!images.length) return;
    const holder = document.createElement("span");
    holder.className = "tco-badges";
    holder.append(...images);
    row.querySelector(".tco-name")?.before(holder);
  }

  // ---------- Renderizado ----------

  const twitchEmoteUrl = (id) => `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/2.0`;
  const twitchEmoteInfo = (id) => ({ provider: "Twitch", scope: "Emote de Twitch", large: `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/3.0` });

  function appendTextWithEmotes(parent, text) {
    for (const token of text.split(/(\s+)/)) {
      const emote = state.emotes.get(token);
      if (emote) parent.append(makeEmote(emote.src, token, emote));
      else parent.append(document.createTextNode(token));
    }
  }

  // info: { provider, scope, owner, original, large } para la ficha al pasar el ratón.
  function makeEmote(src, name, info = {}) {
    const image = document.createElement("img");
    image.className = "tco-emote";
    image.src = src;
    image.alt = name;
    image.loading = "eager";
    image._tcoEmote = { name, large: info.large || src, provider: info.provider || "Twitch", scope: info.scope || "", owner: info.owner || "", original: info.original || "" };
    return image;
  }

  function rememberTwitchEmote(name, id) {
    if (!name || /\s/.test(name)) return;
    state.seenTwitchEmotes.delete(name);
    state.seenTwitchEmotes.set(name, twitchEmoteUrl(id));
    trimCollection(state.seenTwitchEmotes, 1000);
  }

  function renderBody(parent, message) {
    if (message.domFragments?.length) {
      for (const fragment of message.domFragments) {
        if (fragment.image) parent.append(makeEmote(fragment.image, fragment.text, Core.domEmoteInfo(fragment.image)));
        else appendTextWithEmotes(parent, fragment.text || "");
      }
      return;
    }
    if (message.fragments?.length) {
      for (const fragment of message.fragments) {
        const token = fragment.text || fragment.emoticon?.token || "";
        const emote = fragment.emote || fragment.emoticon;
        // En los VODs `id` es "emoteID;desde;hasta": el ID real va antes del ";".
        const id = String(emote?.emoteID || emote?.emoteId || emote?.emoticonID || emote?.emoticonId || emote?.id || "").split(";")[0];
        if (id) {
          rememberTwitchEmote(token, id);
          parent.append(makeEmote(twitchEmoteUrl(id), token, twitchEmoteInfo(id)));
        }
        else appendTextWithEmotes(parent, token);
      }
      return;
    }
    for (const part of Core.splitTwitchEmotes(message.text, Core.twitchEmoteRanges(message.emotes))) {
      if (part.emoteId) {
        rememberTwitchEmote(part.text, part.emoteId);
        parent.append(makeEmote(twitchEmoteUrl(part.emoteId), part.text, twitchEmoteInfo(part.emoteId)));
      }
      else appendTextWithEmotes(parent, part.text);
    }
  }

  // ---------- Ficha de emote ----------

  function showEmoteTooltip(image) {
    const info = image._tcoEmote;
    if (!info) return;
    if (!state.tooltip) {
      state.tooltip = document.createElement("div");
      state.tooltip.id = "tco-emote-tooltip";
      state.tooltip.setAttribute("role", "tooltip");
    }
    const tooltip = state.tooltip;
    const preview = document.createElement("img");
    preview.src = info.large;
    preview.alt = "";
    const name = document.createElement("strong");
    name.textContent = info.name;
    const title = document.createElement("div");
    title.className = "tco-tooltip-title";
    title.append(name);
    if (info.provider) {
      const provider = document.createElement("span");
      provider.className = "tco-tooltip-provider";
      provider.textContent = info.provider;
      title.append(provider);
    }
    tooltip.classList.toggle("is-badge", Boolean(info.badge));
    const lines = [info.original && `Alias de ${info.original}`, info.owner && `por ${info.owner}`, info.scope].filter(Boolean).map((text) => {
      const line = document.createElement("span");
      line.textContent = text;
      return line;
    });
    tooltip.replaceChildren(preview, title, ...lines);
    (document.fullscreenElement || document.body).append(tooltip);
    const anchor = image.getBoundingClientRect();
    const box = tooltip.getBoundingClientRect();
    const left = Math.min(Math.max(8, anchor.left + anchor.width / 2 - box.width / 2), innerWidth - box.width - 8);
    const above = anchor.top - box.height - 8;
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${above >= 8 ? above : anchor.bottom + 8}px`;
  }

  function hideEmoteTooltip() {
    state.tooltip?.remove();
  }

  Object.assign(T, {
    resetThirdPartyEmotes, loadChannelEmotes, stopLiveEmotes, rerenderMessages, loadBadges, renderBadges,
    renderBody, showEmoteTooltip, hideEmoteTooltip, twitchEmoteUrl
  });
})();
