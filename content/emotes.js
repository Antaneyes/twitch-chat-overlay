(function () {
  "use strict";

  const T = globalThis.__tco;
  if (!T) return;
  const { Core, CONSTANTS, state, trimCollection } = T;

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
    state.emotesGeneration += 1;
    state.emotes.clear();
    state.emotesLoadedFor = "";
    state.badges.clear();
    for (const [provider, url] of Object.entries(EMOTE_SOURCES.global)) loadEmoteSet(provider, url, false);
    loadBadges("");
  }

  function loadChannelEmotes(roomId) {
    if (state.emotesLoadedFor === roomId) return;
    state.emotesLoadedFor = roomId;
    for (const [provider, url] of Object.entries(EMOTE_SOURCES.channel)) loadEmoteSet(provider, url(roomId), true);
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

  async function loadEmoteSet(provider, url, channel) {
    const generation = state.emotesGeneration;
    try {
      const response = await fetch(url);
      if (!response.ok) return;
      const data = await response.json();
      // Ignora respuestas que llegan después de cambiar de canal o de VOD.
      if (generation !== state.emotesGeneration) return;
      const priority = Core.EMOTE_PRIORITY[provider] + (channel ? 10 : 0);
      for (const [name, info] of Core.parseEmoteSet(provider, data, channel)) {
        if ((state.emotes.get(name)?.priority || 0) > priority) continue;
        state.emotes.set(name, { ...info, provider, scope: scopeLabel(channel), priority });
      }
      rerenderMessages();
    } catch (_) { /* Si un proveedor no responde, el resto de emotes y el texto siguen funcionando. */ }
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
    resetThirdPartyEmotes, loadChannelEmotes, rerenderMessages, loadBadges, renderBadges,
    renderBody, showEmoteTooltip, hideEmoteTooltip, twitchEmoteUrl
  });
})();
