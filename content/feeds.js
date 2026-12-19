(function () {
  "use strict";

  const T = globalThis.__tco;
  if (!T) return;
  const {
    Core, CONSTANTS, state, first, trimCollection,
    currentChannel, currentVodId, extensionRewindVodId, rewindVodId, activeVodId, readNativeSeekbar
  } = T;

  // ---------- Directo (IRC) ----------

  function connect(channel) {
    if (!channel || (state.socket && state.socketChannel === channel && state.socket.readyState <= 1)) return;
    const channelChanged = state.socketChannel !== channel;
    if (state.socketChannel && channelChanged) T.resetMessages();
    disconnect(false);
    state.selfLogin = T.readSelfLogin();
    state.socketChannel = channel;
    state.roomState = {};
    T.updateComposerPlaceholder();
    // En una reconexión al mismo canal se conservan los emotes ya cargados.
    if (channelChanged || !state.emotes.size) T.resetThirdPartyEmotes();
    const socket = new WebSocket("wss://irc-ws.chat.twitch.tv:443");
    state.socket = socket;
    socket.addEventListener("open", () => {
      state.reconnectDelay = 1000;
      socket.send("CAP REQ :twitch.tv/tags twitch.tv/commands");
      socket.send("PASS SCHMOOPIIE");
      socket.send(`NICK justinfan${Math.floor(10000 + Math.random() * 89999)}`);
      socket.send(`JOIN #${channel}`);
    });
    socket.addEventListener("message", (event) => handleIrc(event.data));
    socket.addEventListener("close", () => {
      if (state.socket === socket) state.socket = null;
      scheduleReconnect(channel);
    });
    socket.addEventListener("error", () => socket.close());
  }

  function disconnect(clearChannel = true) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = 0;
    const socket = state.socket;
    state.socket = null;
    if (socket && socket.readyState <= 1) socket.close();
    if (clearChannel) {
      state.socketChannel = "";
      T.stopLiveEmotes();
    }
  }

  function scheduleReconnect(channel) {
    if (state.socket || !state.host?.isConnected || !state.prefs.enabled || activeVodId() || currentChannel() !== channel) return;
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = setTimeout(() => connect(channel), state.reconnectDelay);
    state.reconnectDelay = Math.min(state.reconnectDelay * 2, 30000);
  }

  function handleIrc(payload) {
    for (const line of String(payload).split(/\r?\n/)) {
      if (!line) continue;
      if (line.startsWith("PING")) { state.socket?.send(line.replace(/^PING/, "PONG")); continue; }
      if (line.includes(" ROOMSTATE ")) {
        const tags = Core.parseTags(line.slice(1, line.indexOf(" ")));
        if (tags["room-id"]) T.loadChannelEmotes(tags["room-id"]);
        state.roomState = { ...state.roomState, ...tags };
        T.updateComposerPlaceholder();
        continue;
      }
      if (line.includes(" RECONNECT ")) { state.socket?.close(); continue; }
      const moderation = Core.parseModeration(line);
      if (moderation) { applyModeration(moderation); continue; }
      const message = Core.parseIrcMessage(line);
      if (message) T.addMessage(message);
    }
  }

  // Los mensajes moderados no se quitan: se atenúan y se etiquetan.
  function applyModeration(event) {
    if (!state.list) return;
    const label = Core.moderationLabel(event);
    for (const row of state.list.querySelectorAll(".tco-message")) {
      const matches = event.type === "clear"
        || (event.type === "delete" && row.dataset.messageId === event.messageId)
        || ((event.type === "ban" || event.type === "timeout")
          && ((event.userId && row.dataset.userId === event.userId) || row.dataset.login === event.login));
      if (!matches) continue;
      // Una limpieza general no sustituye una etiqueta más concreta.
      if (event.type === "clear" && row.classList.contains("is-removed")) continue;
      let tag = row.querySelector(".tco-removed");
      if (!tag) {
        tag = document.createElement("span");
        tag.className = "tco-removed";
        row.prepend(tag);
      }
      tag.textContent = label;
      row.classList.add("is-removed");
    }
  }

  // ---------- Stream Rewind oficial de Twitch ----------

  function resetLiveVodCache() {
    state.liveVodChannel = "";
    state.liveVodId = "";
    state.liveVodCreatedAt = "";
    state.liveVodFetching = false;
    state.liveVodRetryAt = 0;
    state.nativeRewinding = false;
    state.nativeRewindAnchor = null;
  }

  async function ensureLiveVod(channel) {
    if (!channel || state.liveVodFetching || Date.now() < state.liveVodRetryAt) return;
    if (state.liveVodChannel === channel && state.liveVodId) return;
    state.liveVodFetching = true;
    try {
      const response = await fetch("https://gql.twitch.tv/gql", {
        method: "POST",
        headers: CONSTANTS.GQL_HEADERS,
        body: JSON.stringify({
          query: "query($login:String!){user(login:$login){videos(first:5,sort:TIME,type:ARCHIVE){edges{node{id createdAt status}}}}}",
          variables: { login: channel }
        })
      });
      if (!response.ok || currentChannel() !== channel) {
        state.liveVodRetryAt = Date.now() + CONSTANTS.VOD_RETRY_DELAY;
        return;
      }
      const data = await response.json();
      if (currentChannel() !== channel) return;
      const edges = data?.data?.user?.videos?.edges || [];
      const recording = edges.find((edge) => edge?.node?.status === "RECORDING")?.node;
      if (!recording?.id) {
        state.liveVodRetryAt = Date.now() + CONSTANTS.VOD_RETRY_DELAY;
        return;
      }
      state.liveVodChannel = channel;
      state.liveVodId = recording.id;
      state.liveVodCreatedAt = recording.createdAt || "";
      state.liveVodRetryAt = 0;
      if (state.nativeRewinding) T.reconcile();
    } catch (_) {
      state.liveVodRetryAt = Date.now() + CONSTANTS.VOD_RETRY_DELAY;
    } finally {
      state.liveVodFetching = false;
    }
  }

  function syncNativeRewind() {
    const channel = currentChannel();
    if (!channel || currentVodId() || extensionRewindVodId()) {
      if (state.nativeRewinding || state.liveVodChannel) resetLiveVodCache();
      return false;
    }
    if (state.liveVodChannel && state.liveVodChannel !== channel) resetLiveVodCache();
    const info = readNativeSeekbar();
    if (!info) {
      if (state.nativeRewinding) {
        state.nativeRewinding = false;
        state.nativeRewindAnchor = null;
        return true;
      }
      return false;
    }
    // El canal tiene Stream Rewind oficial: precarga el ID y createdAt del VOD
    // en curso para detectar y sincronizar el rewind al instante.
    ensureLiveVod(channel);
    const next = Core.nativeRewindState(info, state.nativeRewinding);
    const changed = next.rewinding !== state.nativeRewinding;
    state.nativeRewinding = next.rewinding;
    if (next.rewinding) {
      const video = first(["video:not(.tr-vod-video)", "video"]);
      if (!state.nativeRewindAnchor || state.nativeRewindAnchor.seekbarOffset !== next.offset) {
        state.nativeRewindAnchor = { seekbarOffset: next.offset, videoTime: video?.currentTime || 0 };
      }
    } else {
      state.nativeRewindAnchor = null;
    }
    return changed;
  }

  function currentPlaybackOffset() {
    if (currentVodId()) return Math.max(0, Math.floor(first(["video"])?.currentTime || 0));
    if (extensionRewindVodId()) return Math.max(0, Math.floor(first(["video.tr-vod-video", "video"])?.currentTime || 0));
    // Stream Rewind oficial de Twitch: lee la seekbar y extrapola con
    // video.currentTime por si Twitch congela aria-valuenow al ocultar controles.
    const video = first(["video:not(.tr-vod-video)", "video"]);
    const info = readNativeSeekbar();
    if (info && info.current !== null) {
      const next = Core.nativeRewindState(info, state.nativeRewinding);
      if (!next.rewinding) {
        state.nativeRewinding = false;
        state.nativeRewindAnchor = null;
        T.reconcile();
        return next.offset;
      }
      const videoTime = video?.currentTime || 0;
      const anchor = state.nativeRewindAnchor;
      if (!anchor || anchor.seekbarOffset !== next.offset) {
        state.nativeRewindAnchor = { seekbarOffset: next.offset, videoTime };
        return next.offset;
      }
      const delta = !video?.paused ? Math.max(0, videoTime - anchor.videoTime) : 0;
      return Math.max(0, Math.floor(anchor.seekbarOffset + delta));
    }
    if (state.nativeRewindAnchor) {
      const videoTime = video?.currentTime || 0;
      const delta = !video?.paused ? Math.max(0, videoTime - state.nativeRewindAnchor.videoTime) : 0;
      return Math.max(0, Math.floor(state.nativeRewindAnchor.seekbarOffset + delta));
    }
    return state.vodPlaybackOffset;
  }

  // ---------- VOD (chat replay) ----------

  function stopVod() {
    clearTimeout(state.vodTimer);
    state.vodTimer = 0;
    state.vodPolling = false;
    state.vodGeneration += 1;
    state.vodRequestController?.abort();
    state.vodRequestController = null;
    state.vodId = "";
    state.vodPlaybackOffset = 0;
    state.vodDomMessages.clear();
    state.vodOwnerLookup = false;
    state.vodCursorBlocked = false;
    resetVodFeed();
  }

  function resetVodFeed() {
    state.vodCursor = "";
    state.vodHasNext = false;
    state.vodFetchedUntil = -1;
    state.vodLastFetchAt = 0;
    state.vodRetryAt = 0;
    state.vodQueue = [];
    state.vodKnown.clear();
  }

  function startVod(videoId) {
    if (state.vodId === videoId) {
      // Reanuda el sondeo si se detuvo mientras el overlay estaba desmontado.
      if (!state.vodTimer && !state.vodPolling) pollVod(videoId);
      return;
    }
    const preserveEmotes = Boolean(rewindVodId() && state.emotes.size && state.socketChannel && state.socketChannel === currentChannel());
    stopVod();
    disconnect(!preserveEmotes);
    T.resetMessages();
    state.vodId = videoId;
    if (!preserveEmotes) T.resetThirdPartyEmotes();
    pollVod(videoId);
  }

  async function pollVod(videoId) {
    if (state.vodPolling || state.vodId !== videoId || !state.host?.isConnected || !state.prefs.enabled) return;
    clearTimeout(state.vodTimer);
    state.vodTimer = 0;
    state.vodPolling = true;
    const generation = state.vodGeneration;
    try {
      const offset = currentPlaybackOffset();
      // Si el Stream Rewind oficial volvió al directo, salir del modo VOD.
      if (!activeVodId()) return;
      // Un salto en la línea de tiempo invalida lo descargado y lo mostrado.
      if (offset + 5 < state.vodPlaybackOffset || offset > state.vodPlaybackOffset + 30) {
        resetVodFeed();
        T.resetMessages();
      }
      state.vodPlaybackOffset = offset;
      await fillVodQueue(videoId, offset, generation);
      if (state.vodGeneration !== generation) return;
      flushVodComments(offset);
      syncVodDomMessages(false);
    } finally {
      if (state.vodGeneration === generation) {
        state.vodPolling = false;
        state.vodTimer = setTimeout(() => {
          state.vodTimer = 0;
          pollVod(videoId);
        }, 1500);
      }
    }
  }

  async function fillVodQueue(videoId, offset, generation) {
    if (Date.now() < state.vodRetryAt) {
      syncVodDomMessages(true);
      return;
    }
    if (state.vodFetchedUntil < 0) {
      if (!await fetchVodComments(videoId, { contentOffsetSeconds: offset }, generation)) return;
    }
    // Una página puede cubrir solo unos segundos en chats rápidos: seguimos el
    // cursor hasta tener mensajes suficientes por delante de la reproducción.
    // Si Twitch rechaza el cursor (comprobación de integridad), se pagina por
    // segundo del vídeo: es menos preciso en chats muy rápidos, pero no se atasca.
    for (let page = 0; page < CONSTANTS.VOD_MAX_PAGES_PER_POLL; page += 1) {
      if (!state.vodHasNext || state.vodFetchedUntil >= offset + CONSTANTS.VOD_LOOKAHEAD) break;
      if (!state.vodCursorBlocked && state.vodCursor) {
        if (await fetchVodComments(videoId, { cursor: state.vodCursor }, generation)) continue;
        if (state.vodGeneration !== generation) return;
        state.vodCursorBlocked = true;
        state.vodRetryAt = 0;
      }
      if (!await fetchVodComments(videoId, { contentOffsetSeconds: state.vodFetchedUntil + 1 }, generation)) return;
    }
    // Sin más páginas (p. ej. el VOD de un directo en curso): reconsulta cada poco.
    if (!state.vodHasNext && offset + CONSTANTS.VOD_LOOKAHEAD > state.vodFetchedUntil && Date.now() - state.vodLastFetchAt > CONSTANTS.VOD_RETRY_DELAY) {
      await fetchVodComments(videoId, { contentOffsetSeconds: Math.max(offset, state.vodFetchedUntil) }, generation);
    }
  }

  async function fetchVodComments(videoId, variables, generation) {
    const controller = new AbortController();
    state.vodRequestController = controller;
    const failed = () => {
      if (state.vodGeneration !== generation) return false;
      state.vodRetryAt = Date.now() + CONSTANTS.VOD_RETRY_DELAY;
      syncVodDomMessages(true);
      return false;
    };
    try {
      const response = await fetch("https://gql.twitch.tv/gql", {
        method: "POST",
        headers: CONSTANTS.VOD_GQL_HEADERS,
        signal: controller.signal,
        body: JSON.stringify([{
          operationName: "VideoCommentsByOffsetOrCursor",
          variables: { videoID: videoId, ...variables },
          extensions: { persistedQuery: { version: 1, sha256Hash: "b70a3591ff0f4e0313d126c6a1502d79a1c02baebb288227c582044aa76adf6a" } }
        }])
      });
      if (state.vodGeneration !== generation || state.vodId !== videoId) return false;
      if (!response.ok) return failed();
      const result = await response.json();
      if (state.vodGeneration !== generation || state.vodId !== videoId) return false;
      const video = result?.[0]?.data?.video;
      const comments = video?.comments;
      if (result?.[0]?.errors?.length || !comments) return failed();
      loadVodOwnerEmotes(video, videoId);
      const edges = comments.edges || [];
      let lastOffset = variables.contentOffsetSeconds ?? -1;
      for (const edge of edges) {
        const message = Core.normalizeVodComment(edge.node, videoId, edge.cursor);
        if (!message) continue;
        lastOffset = Math.max(lastOffset, message.offset);
        if (state.vodKnown.has(message.id)) continue;
        state.vodKnown.add(message.id);
        state.vodQueue.push(message);
      }
      trimCollection(state.vodKnown, 5000);
      state.vodCursor = edges.at(-1)?.cursor || state.vodCursor;
      state.vodHasNext = Boolean(comments.pageInfo?.hasNextPage);
      state.vodFetchedUntil = Math.max(state.vodFetchedUntil, lastOffset);
      state.vodLastFetchAt = Date.now();
      state.vodRetryAt = 0;
      return true;
    } catch (_) {
      // El VOD sigue reproduciéndose aunque el endpoint de chat falle.
      return controller.signal.aborted ? false : failed();
    } finally {
      if (state.vodRequestController === controller) state.vodRequestController = null;
    }
  }

  function loadVodOwnerEmotes(video, videoId) {
    const ownerId = video?.creator?.id || video?.owner?.id;
    if (ownerId) { T.loadChannelEmotes(ownerId); return; }
    if (state.vodOwnerLookup) return;
    state.vodOwnerLookup = true;
    fetch("https://gql.twitch.tv/gql", {
      method: "POST",
      headers: CONSTANTS.GQL_HEADERS,
      body: JSON.stringify({ query: "query($id: ID!) { video(id: $id) { owner { id } } }", variables: { id: videoId } })
    })
      .then((response) => response.ok ? response.json() : null)
      .then((result) => {
        const id = result?.data?.video?.owner?.id;
        if (id && state.vodId === videoId) T.loadChannelEmotes(id);
      })
      .catch(() => { /* Sin dueño conocido solo se muestran los emotes 7TV globales. */ });
  }

  function collectDomFragments(node, fragments = []) {
    for (const child of node.childNodes || []) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (child.textContent) fragments.push({ text: child.textContent });
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        if (child.matches("img")) fragments.push({ image: child.currentSrc || child.src, text: child.alt || "emote" });
        else collectDomFragments(child, fragments);
      }
    }
    return fragments;
  }

  function domMessageFromLine(line) {
    const body = line.querySelector(".seventv-chat-message-body, [data-a-target='chat-line-message-body'], .message") || line;
    const nameNode = line.querySelector(".seventv-chat-user-username, [data-a-target='chat-message-username'], .chat-author__display-name");
    const userNode = line.querySelector(".seventv-chat-user, [data-a-target='chat-author']");
    const text = body.textContent?.trim();
    const displayName = nameNode?.textContent?.trim();
    if (!text || !displayName) return null;
    return {
      id: line.getAttribute("msg-id") || line.getAttribute("data-id") || line.dataset.id || `dom-${displayName}-${text}`,
      userId: "",
      login: displayName,
      displayName,
      color: userNode?.style.color || nameNode?.style.color || "#b8b8c0",
      emotes: "",
      domFragments: collectDomFragments(body),
      text,
      action: false,
      offset: 0
    };
  }

  function enrichVodMessage(message) {
    const domMessage = state.vodDomMessages.get(message.id);
    if (!domMessage) return;
    message.domFragments = domMessage.domFragments;
    const row = state.list?.querySelector(`[data-message-id="${CSS.escape(message.id)}"]`);
    const body = row?.querySelector(".tco-body");
    if (body) {
      body.replaceChildren();
      T.renderBody(body, message);
    }
  }

  // Lee el chat replay nativo: sirve para reutilizar los emotes que ya pinta
  // la página y, solo si la API falla, como fuente de mensajes de respaldo.
  // En modo rewind sobre un directo, el chat lateral es el del directo actual
  // (no un replay), así que se omite para no mezclar mensajes del presente.
  function syncVodDomMessages(fallback) {
    if (!currentVodId()) return;
    const lines = [...document.querySelectorAll(
      "[data-a-target='chat-line-message'], .chat-line__message, .seventv-user-message[msg-id]"
    )];
    for (const line of lines.slice(-50)) {
      const message = domMessageFromLine(line);
      if (!message) continue;
      state.vodDomMessages.set(message.id, message);
      if (state.seen.has(message.id)) enrichVodMessage(message);
      else if (fallback && !state.vodKnown.has(message.id)) {
        state.vodKnown.add(message.id);
        T.addMessage(message);
      }
    }
    trimCollection(state.vodDomMessages, 500);
  }

  function flushVodComments(offset) {
    state.vodQueue.sort((a, b) => a.offset - b.offset);
    while (state.vodQueue.length && state.vodQueue[0].offset <= offset) {
      const message = state.vodQueue.shift();
      enrichVodMessage(message);
      T.addMessage(message);
    }
  }

  Object.assign(T, { connect, disconnect, stopVod, startVod, syncNativeRewind, resetLiveVodCache });
})();
