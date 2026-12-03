(function () {
  "use strict";

  const T = globalThis.__tco;
  if (!T || globalThis.__tcoLoaded) return;
  globalThis.__tcoLoaded = true;

  const {
    Core, SELECTORS, CONSTANTS, state, syncWriter,
    first, trimCollection, isVisible,
    readLocalPrefs, persistLocalPrefs,
    currentMode, currentChannel, currentVodId, activeVodId
  } = T;

  function storageSet(patch) {
    state.prefs = Core.sanitizePrefs({ ...state.prefs, ...patch });
    syncWriter.push(patch);
    persistLocalPrefs();
    applyVisuals();
    reconcile();
  }

  function createButton() {
    const controls = first(SELECTORS.controls);
    if (!controls) return null;
    let button = controls.querySelector("#tco-player-button");
    if (button) { state.button = button; return button; }
    button = document.createElement("button");
    button.id = "tco-player-button";
    button.type = "button";
    button.setAttribute("aria-label", "Mostrar chat superpuesto");
    button.title = "Chat superpuesto";
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v12H9l-5 4V4Zm3 4v2h10V8H7Zm0 4v2h7v-2H7Z"/></svg>';
    button.addEventListener("click", () => storageSet({ enabled: !state.prefs.enabled }));
    controls.prepend(button);
    state.button = button;
    return button;
  }

  function makeToolbar() {
    const toolbar = document.createElement("div");
    toolbar.className = "tco-toolbar";
    toolbar.innerHTML = `
      <label title="Fondo">◐ <input data-tco="opacity" type="range" min="0" max="80" step="5"></label>
      <label title="Texto">Aa <input data-tco="fontScale" type="range" min="75" max="150" step="5"></label>
      <button type="button" data-tco="reset" title="Restablecer posición y tamaño">↺</button>
      <button type="button" data-tco="close" title="Cerrar">×</button>
      <span class="tco-confirm" hidden>¿Restablecer posición y tamaño?
        <button type="button" data-tco="confirm-reset">Sí</button><button type="button" data-tco="cancel-reset">No</button></span>`;
    for (const input of toolbar.querySelectorAll("input")) input.addEventListener("change", syncWriter.flush);
    toolbar.querySelector("[data-tco='opacity']").addEventListener("input", (e) => storageSet({ opacity: Number(e.target.value) / 100 }));
    toolbar.querySelector("[data-tco='fontScale']").addEventListener("input", (e) => storageSet({ fontScale: Number(e.target.value) / 100 }));
    // Restablecer pide confirmación en la propia barra (un confirm() nativo
    // sacaría al reproductor de pantalla completa).
    const confirm = toolbar.querySelector(".tco-confirm");
    let confirmTimer = 0;
    const askReset = (asking) => {
      clearTimeout(confirmTimer);
      toolbar.classList.toggle("is-confirming", asking);
      confirm.hidden = !asking;
      if (asking) confirmTimer = setTimeout(() => askReset(false), 6000);
    };
    toolbar.querySelector("[data-tco='reset']").addEventListener("click", () => askReset(true));
    toolbar.querySelector("[data-tco='cancel-reset']").addEventListener("click", () => askReset(false));
    toolbar.querySelector("[data-tco='confirm-reset']").addEventListener("click", () => {
      askReset(false);
      const key = Core.rectKey(state.mode);
      storageSet({ [key]: { ...Core.DEFAULTS[key] } });
    });
    toolbar.querySelector("[data-tco='close']").addEventListener("click", () => storageSet({ enabled: false }));
    return toolbar;
  }

  function mount(composerOnly = false) {
    const player = first(SELECTORS.player);
    if (!player) return false;
    if (!state.host?.isConnected) {
      const host = document.createElement("section");
      host.id = "tco-overlay";
      host.setAttribute("aria-label", "Mensajes del chat de Twitch");
      host.addEventListener("pointerdown", (event) => {
        // La barra se arrastra como el resto de la caja, salvo sus controles.
        if (event.target.closest(".tco-toolbar label, .tco-toolbar button, .tco-resize, .tco-jump, .tco-name, .tco-reply")) return;
        // La barra de scroll de la lista no debe iniciar un arrastre de la caja.
        if (event.target === state.list && event.offsetX >= state.list.clientWidth) return;
        startPointer(event, "drag");
      });
      host.append(makeToolbar());
      state.composer = T.makeComposer();
      state.composer.hidden = true;
      host.append(state.composer);
      const list = document.createElement("div");
      list.className = "tco-messages";
      list.setAttribute("role", "log");
      list.setAttribute("aria-live", "polite");
      list.addEventListener("scroll", onListScroll, { passive: true });
      // Solo estos gestos cuentan como scroll del usuario (ver onListScroll).
      const markUserScroll = () => { state.userScrollAt = performance.now(); };
      list.addEventListener("wheel", markUserScroll, { passive: true });
      list.addEventListener("touchmove", markUserScroll, { passive: true });
      list.addEventListener("pointerdown", (event) => {
        if (event.offsetX < list.clientWidth) return;
        // Arrastre de la barra de scroll: dura hasta soltar o cancelar el puntero.
        state.scrollbarHeld = true;
        const releaseScrollbar = () => {
          state.scrollbarHeld = false;
          markUserScroll();
          document.removeEventListener("pointerup", releaseScrollbar);
          document.removeEventListener("pointercancel", releaseScrollbar);
        };
        document.addEventListener("pointerup", releaseScrollbar);
        document.addEventListener("pointercancel", releaseScrollbar);
      });
      list.addEventListener("mouseover", (event) => {
        const image = event.target.closest?.(".tco-emote, .tco-badge");
        if (image) T.showEmoteTooltip(image);
      });
      list.addEventListener("mouseout", (event) => {
        const selector = ".tco-emote, .tco-badge";
        if (event.target.closest?.(selector) && event.relatedTarget?.closest?.(selector) !== event.target.closest(selector)) T.hideEmoteTooltip();
      });
      list.addEventListener("click", (event) => {
        const name = event.target.closest?.(".tco-name");
        if (name) T.openUserCard(name);
        const reply = event.target.closest?.(".tco-reply[data-parent-id]");
        if (reply) jumpToMessage(reply.dataset.parentId);
      });
      // Si la caja cambia de alto (p. ej. al aparecer los controles) o un emote
      // termina de cargar y alarga su mensaje, sigue pegada abajo.
      const stickToBottom = () => { if (state.followChat) list.scrollTop = list.scrollHeight; };
      state.listObserver?.disconnect();
      state.listObserver = new ResizeObserver(stickToBottom);
      state.listObserver.observe(list);
      list.addEventListener("load", stickToBottom, true);
      host.append(list);
      const jump = document.createElement("button");
      jump.type = "button";
      jump.className = "tco-jump";
      jump.hidden = true;
      jump.addEventListener("click", () => scrollChatToBottom());
      host.append(jump);
      state.jumpButton = jump;
      const resize = document.createElement("div");
      resize.className = "tco-resize";
      resize.addEventListener("pointerdown", (e) => startPointer(e, "resize"));
      host.append(resize);
      (document.fullscreenElement || document.body).append(host);
      state.host = host;
      state.list = list;
    } else {
      const target = document.fullscreenElement || document.body;
      if (state.host.parentElement !== target) target.append(state.host);
    }
    state.host.classList.toggle("is-composer-only", composerOnly);
    if (composerOnly) {
      T.disconnect();
      T.stopVod();
      resetMessages();
      applyVisuals();
      return true;
    }
    const vodId = activeVodId();
    if (vodId) T.startVod(vodId);
    else {
      if (state.vodId) { T.stopVod(); resetMessages(); }
      T.connect(currentChannel());
    }
    applyVisuals();
    return true;
  }

  function unmount() {
    endPointer();
    T.hideEmoteTooltip();
    T.closeUserCard();
    state.listObserver?.disconnect();
    state.listObserver = null;
    state.host?.remove();
    state.host = state.list = state.composer = null;
    state.composerOpen = false;
    T.disconnect();
    T.stopVod();
    resetMessages();
  }

  function resetMessages() {
    state.followChat = true;
    state.unseenCount = 0;
    if (state.jumpButton) state.jumpButton.hidden = true;
    T.hideEmoteTooltip();
    state.seen.clear();
    state.vodQueue = [];
    state.userHistory.clear();
    T.closeUserCard();
    state.list?.replaceChildren();
  }

  // ---------- Posicionamiento y visibilidad ----------

  function applyVisuals() {
    if (state.button) {
      const active = state.prefs.enabled;
      state.button.classList.toggle("is-active", active);
      state.button.setAttribute("aria-pressed", String(active));
      state.button.setAttribute("aria-label", active ? "Ocultar chat superpuesto" : "Mostrar chat superpuesto");
    }
    if (!state.host) return;
    const rect = state.prefs[Core.rectKey(state.mode)];
    const playerRect = first(SELECTORS.player)?.getBoundingClientRect();
    if (!playerRect || playerRect.width <= 0 || playerRect.height <= 0) return;
    const top = playerRect.top + playerRect.height * rect.y / 100;
    let height = playerRect.height * rect.height / 100;
    // Con los controles de Twitch visibles, la caja se recorta para quedar por
    // encima de la barra inferior y no bloquear sus botones.
    const barTop = state.dragging ? null : visibleControlBarTop();
    if (barTop !== null) height = Math.max(0, Math.min(height, barTop - 6 - top));
    const left = playerRect.left + playerRect.width * rect.x / 100;
    const width = playerRect.width * rect.width / 100;
    // Algunas extensiones (7TV, FFZ…) dejan en modo teatro la cabecera y la
    // ficha del canal por encima del reproductor: se recorta hasta lo visible.
    if (!state.dragging) {
      const bottom = visiblePlayerBottom(left + width / 2, top, top + height);
      height = Math.max(0, Math.min(height, bottom - 6 - top));
    }
    state.host.classList.toggle("is-dragging", Boolean(state.dragging));
    // Si un menú del reproductor (ajustes, calidad…) se cruza con la caja, la
    // caja se oculta y deja pasar los clics hasta que el menú se cierre.
    const box = { left, top, right: left + width, bottom: top + height };
    const yielding = !state.dragging && openPopups().some((popup) => intersects(box, popup));
    state.host.classList.toggle("is-yielding", yielding);
    if (yielding) T.hideEmoteTooltip();
    Object.assign(state.host.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    state.host.style.setProperty("--tco-background", String(state.prefs.opacity));
    state.host.style.setProperty("--tco-font-scale", String(state.prefs.fontScale));
    state.host.querySelector("[data-tco='opacity']").value = String(state.prefs.opacity * 100);
    state.host.querySelector("[data-tco='fontScale']").value = String(state.prefs.fontScale * 100);
  }

  function isShown(element, boundary) {
    // Twitch marca la visibilidad de los controles con data-a-visible; si no
    // existe, se comprueba la opacidad de la cadena de ancestros.
    const flagged = element.closest("[data-a-visible]");
    if (flagged && boundary.contains(flagged)) return flagged.getAttribute("data-a-visible") === "true";
    for (let node = element; node && node !== boundary.parentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) < 0.1) return false;
    }
    return true;
  }

  function visibleControlBarTop() {
    const player = first(SELECTORS.player);
    if (!player) return null;
    const tops = SELECTORS.controlBar
      .map((selector) => player.querySelector(selector))
      .filter((element) => element && isShown(element, player))
      .map((element) => element.getBoundingClientRect())
      .filter((box) => box.height > 0)
      .map((box) => box.top);
    return tops.length ? Math.min(...tops) : null;
  }

  // ¿Lo que se ve en (x, y) es el reproductor? Se ignora el propio overlay.
  function playerVisibleAt(player, x, y) {
    const hit = document.elementsFromPoint(x, y).find((element) => !state.host?.contains(element));
    return Boolean(hit && (player.contains(hit) || hit.contains(player)));
  }

  // Límite inferior real del reproductor en la columna x: lo que otra pieza de
  // la página tapa por abajo (o lo que queda fuera de la ventana) no cuenta.
  function visiblePlayerBottom(x, top, bottom) {
    const player = first(SELECTORS.player);
    bottom = Math.min(bottom, innerHeight);
    if (!player || bottom <= top || x < 0 || x >= innerWidth) return bottom;
    if (playerVisibleAt(player, x, bottom - 1)) return bottom;
    // Búsqueda binaria: la zona tapada es una franja continua desde abajo.
    let low = top;
    let high = bottom - 1;
    if (!playerVisibleAt(player, x, Math.max(0, low))) return bottom;
    while (high - low > 2) {
      const middle = (low + high) / 2;
      if (playerVisibleAt(player, x, middle)) low = middle;
      else high = middle;
    }
    return Math.floor(low) + 1;
  }

  function openPopups() {
    const root = document.fullscreenElement || document;
    return [...root.querySelectorAll(SELECTORS.popups.join(","))]
      .filter((element) => !state.host?.contains(element) && element !== state.userCard && isVisible(element, true))
      .map((element) => element.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0);
  }

  const intersects = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

  // Detecta cuándo Twitch muestra u oculta sus controles para recolocar la caja.
  let playerTransitionTimer = 0;
  function watchPlayer() {
    const player = first(SELECTORS.player);
    if (player === state.watchedPlayer) return;
    state.playerObserver?.disconnect();
    clearTimeout(playerTransitionTimer);
    playerTransitionTimer = 0;
    state.watchedPlayer = player;
    if (!player) return;
    state.playerObserver = new MutationObserver(() => {
      schedulePosition();
      // Repite tras la transición de opacidad de los controles.
      clearTimeout(playerTransitionTimer);
      playerTransitionTimer = setTimeout(() => {
        playerTransitionTimer = 0;
        schedulePosition();
      }, 350);
    });
    state.playerObserver.observe(player, { attributes: true, subtree: true, attributeFilter: ["data-a-visible", "class"] });
  }

  // Recoloca la caja en cada fotograma durante un instante tras abrirse o
  // cerrarse un menú, hasta que termina su animación.
  function followPopupAnimation(duration = 400) {
    const running = state.popupWatchUntil > performance.now();
    state.popupWatchUntil = performance.now() + duration;
    if (running) return;
    const step = () => {
      applyVisuals();
      if (performance.now() < state.popupWatchUntil) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // El overlay es position: fixed, así que hay que seguir al reproductor cuando
  // la página se desplaza (sobre todo en modo normal).
  function schedulePosition() {
    if (state.shutdown || state.positionFrame || !state.host) return;
    state.positionFrame = requestAnimationFrame(() => {
      state.positionFrame = 0;
      applyVisuals();
    });
  }

  // ---------- Desplazamiento y mensajes ----------

  const isAtBottom = (list) => list.scrollHeight - list.scrollTop - list.clientHeight < 24;

  function onListScroll() {
    T.hideEmoteTooltip();
    const following = isAtBottom(state.list);
    if (following === state.followChat) return;
    // Al cambiar el tamaño de la caja (modo teatro, pantalla completa…) o al
    // moverla de sitio, el navegador también desplaza la lista. Eso no debe
    // dejar de seguir el chat: solo lo hace un scroll del usuario.
    const byUser = state.scrollbarHeld || performance.now() - state.userScrollAt < CONSTANTS.USER_SCROLL_WINDOW;
    if (!following && !byUser) {
      state.list.scrollTop = state.list.scrollHeight;
      return;
    }
    state.followChat = following;
    if (following) {
      state.unseenCount = 0;
      state.jumpButton.hidden = true;
    }
  }

  // Lleva al mensaje al que responde otro (o a uno del historial de la ficha)
  // y lo resalta un momento, para leer el chat de ese instante.
  function jumpToMessage(id) {
    const row = id && [...(state.list?.children || [])].find((element) => element.dataset.messageId === id);
    if (!row || row.hidden) {
      T.showToast("Ese mensaje ya no está en el chat");
      return;
    }
    // Deja de seguir el chat al momento (si no, el siguiente mensaje devolvería
    // la lista abajo) y muestra el botón para volver al final.
    state.followChat = false;
    state.userScrollAt = performance.now();
    if (state.jumpButton) {
      state.jumpButton.textContent = state.unseenCount ? state.jumpButton.textContent : "↓ Volver al final";
      state.jumpButton.hidden = false;
    }
    const list = state.list;
    list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - (list.clientHeight - row.offsetHeight) / 2;
    row.classList.remove("is-highlighted");
    void row.offsetWidth;
    row.classList.add("is-highlighted");
    setTimeout(() => row.classList.remove("is-highlighted"), 2200);
  }

  function scrollChatToBottom() {
    state.followChat = true;
    state.unseenCount = 0;
    if (state.jumpButton) state.jumpButton.hidden = true;
    if (state.list) state.list.scrollTop = state.list.scrollHeight;
  }

  function addMessage(message) {
    if (!state.list || state.seen.has(message.id)) return;
    state.seen.add(message.id);
    const row = document.createElement("div");
    row.className = "tco-message";
    row.classList.toggle("is-action", Boolean(message.action));
    row.classList.toggle("is-mention", Core.isMention(message, state.selfLogin));
    row.dataset.messageId = message.id;
    row.dataset.userId = message.userId || "";
    row.dataset.login = (message.login || "").toLowerCase();
    row._tcoMessage = message;
    // Los mensajes filtrados se guardan ocultos para poder mostrarlos si se quita el filtro.
    row.hidden = Core.shouldHideMessage(message, state.prefs);
    if (message.reply) {
      const reply = document.createElement("div");
      reply.className = "tco-reply";
      reply.textContent = `↪ Respondiendo a @${message.reply.displayName}: ${message.reply.body}`;
      if (message.reply.id) {
        reply.dataset.parentId = message.reply.id;
        reply.title = "Ir al mensaje original";
      }
      row.append(reply);
    }
    const name = document.createElement("span");
    name.className = "tco-name";
    name.style.color = message.color;
    name.textContent = `${message.displayName}:`;
    const body = document.createElement("span");
    body.className = "tco-body";
    T.renderBody(body, message);
    row.append(name, document.createTextNode(" "), body);
    T.renderBadges(row, message);
    rememberChatter(message.displayName);
    T.rememberUserMessage(message);
    state.list.append(row);
    const limit = state.followChat ? CONSTANTS.MAX_MESSAGES : CONSTANTS.MAX_BACKLOG;
    while (state.list.children.length > limit) {
      const old = state.list.firstElementChild;
      // Al quitar mensajes de arriba mientras se lee, se compensa el scroll para que no salte.
      const height = state.followChat ? 0 : old.offsetHeight;
      state.seen.delete(old?.dataset.messageId);
      old?.remove();
      if (height) state.list.scrollTop -= height;
    }
    if (state.followChat) {
      state.list.scrollTop = state.list.scrollHeight;
    } else if (!row.hidden) {
      state.unseenCount += 1;
      state.jumpButton.textContent = `↓ ${state.unseenCount} ${state.unseenCount === 1 ? "mensaje nuevo" : "mensajes nuevos"}`;
      state.jumpButton.hidden = false;
    }
  }

  // Vuelve a aplicar los filtros a los mensajes ya mostrados cuando cambian los ajustes.
  function applyFilters() {
    state.list?.querySelectorAll(".tco-message").forEach((row) => {
      if (row._tcoMessage) row.hidden = Core.shouldHideMessage(row._tcoMessage, state.prefs);
    });
    if (state.followChat && state.list) state.list.scrollTop = state.list.scrollHeight;
  }

  function rememberChatter(displayName) {
    if (!displayName) return;
    state.chatters.delete(displayName);
    state.chatters.add(displayName);
    trimCollection(state.chatters, 500);
  }

  // ---------- Arrastre y redimensión ----------

  function startPointer(event, kind) {
    if (!state.host) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const key = Core.rectKey(state.mode);
    const player = first(SELECTORS.player);
    if (!player) return;
    state.dragging = { kind, key, startX: event.clientX, startY: event.clientY, rect: { ...state.prefs[key] }, player: player.getBoundingClientRect() };
    document.addEventListener("pointermove", onPointerMove);
    document.addEventListener("pointerup", endPointer);
    document.addEventListener("pointercancel", endPointer);
  }

  function onPointerMove(event) {
    const d = state.dragging;
    if (!d) return;
    const dx = Core.pixelDeltaToPercent(event.clientX - d.startX, d.player.width);
    const dy = Core.pixelDeltaToPercent(event.clientY - d.startY, d.player.height);
    const next = d.kind === "drag"
      ? Core.sanitizeRect({ ...d.rect, x: d.rect.x + dx, y: d.rect.y + dy }, d.rect)
      : Core.sanitizeRect({ ...d.rect, width: d.rect.width + dx, height: d.rect.height + dy }, d.rect);
    state.prefs = Core.sanitizePrefs({ ...state.prefs, [d.key]: next });
    applyVisuals();
  }

  function endPointer() {
    if (!state.dragging) return;
    const key = state.dragging.key;
    syncWriter.push({ [key]: state.prefs[key] });
    syncWriter.flush();
    persistLocalPrefs();
    state.dragging = null;
    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointerup", endPointer);
    document.removeEventListener("pointercancel", endPointer);
    applyVisuals();
  }

  // Twitch muta el DOM constantemente; en vez de reiniciar el temporizador con
  // cada cambio (lo que podría aplazarlo indefinidamente), se agrupan en una
  // ejecución como mucho cada 80 ms.
  function reconcile() {
    if (state.shutdown || state.reconcileTimer) return;
    state.reconcileTimer = setTimeout(() => {
      state.reconcileTimer = 0;
      state.mode = currentMode();
      T.syncNativeRewind();
      const available = Boolean(currentChannel() || currentVodId());
      const button = createButton();
      if (button) button.hidden = !available;
      if (state.prefs.enabled && available) mount();
      // Con el overlay desactivado solo se mantiene la caja de escritura si está abierta.
      else if (state.composerOpen && currentChannel()) mount(true);
      else unmount();
      watchPlayer();
      applyVisuals();
    }, 80);
  }

  Object.assign(T, { storageSet, mount, unmount, resetMessages, applyVisuals, jumpToMessage, addMessage, reconcile });

  // ---------- Ciclo de vida e inicialización ----------

  // Al recargar o actualizar la extensión, la instancia anterior puede seguir
  // en la página (o dejar su overlay huérfano) y verse dos chats superpuestos.
  // La nueva instancia pide a las anteriores que se apaguen y borra sus restos.
  const INSTANCE_EVENT = "tco-instance-started";
  const instanceId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  function shutdown() {
    if (state.shutdown) return;
    state.shutdown = true;
    clearTimeout(state.reconcileTimer);
    clearTimeout(playerTransitionTimer);
    playerTransitionTimer = 0;
    cancelAnimationFrame(state.positionFrame);
    state.positionFrame = 0;
    state.popupWatchUntil = 0;
    state.abortController.abort();
    if (state.storageListener) chrome.storage.onChanged.removeListener(state.storageListener);
    state.observer?.disconnect();
    state.playerObserver?.disconnect();
    unmount();
    state.button?.remove();
  }

  const { signal } = state.abortController;
  document.dispatchEvent(new CustomEvent(INSTANCE_EVENT, { detail: instanceId }));
  document.addEventListener(INSTANCE_EVENT, (event) => { if (event.detail !== instanceId) shutdown(); }, { signal });
  document.querySelectorAll("#tco-overlay, #tco-player-button, #tco-emote-tooltip, #tco-user-card").forEach((element) => element.remove());

  chrome.storage.sync.get(null, (stored) => {
    if (state.shutdown) return;
    const localPrefs = readLocalPrefs();
    const hasLocalPrefs = Object.keys(localPrefs).length > 0;
    const needsTransparentMigration = stored.transparentOverlayVersion !== 1;
    const needsAutoMigration = stored.autoOverlayVersion !== 2;
    state.prefs = Core.sanitizePrefs({
      ...Core.DEFAULTS,
      ...localPrefs,
      ...stored,
      ...(needsTransparentMigration && !hasLocalPrefs ? { opacity: 0 } : {}),
      ...(needsAutoMigration && !hasLocalPrefs ? { enabled: true } : {})
    });
    persistLocalPrefs();
    if (needsTransparentMigration || needsAutoMigration) {
      chrome.storage.sync.set({
        ...(needsTransparentMigration ? { opacity: 0, transparentOverlayVersion: 1 } : {}),
        ...(needsAutoMigration ? { enabled: true, autoOverlayVersion: 2 } : {})
      }, () => void chrome.runtime.lastError);
    }
    const popupSelector = SELECTORS.popups.join(",");
    const isPopupNode = (node) => node.nodeType === Node.ELEMENT_NODE && (node.matches(popupSelector) || node.querySelector(popupSelector));
    state.observer = new MutationObserver((mutations) => {
      const external = mutations.filter((mutation) => !mutation.target.closest?.("#tco-overlay"));
      if (!external.length) return;
      // Los menús que se abren fuera del reproductor se atienden ya, antes del
      // siguiente pintado, y se siguen vigilando mientras dura su animación de
      // entrada (pueden insertarse con opacidad 0 y aparecer después).
      if (external.some((mutation) => mutation.target.closest?.(popupSelector)
        || [...mutation.addedNodes, ...mutation.removedNodes].some(isPopupNode))) {
        applyVisuals();
        followPopupAnimation();
      }
      reconcile();
    });
    state.observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("fullscreenchange", reconcile, { signal });
    document.addEventListener("twitch-rewind-state", reconcile, { signal });
    document.addEventListener("click", (event) => {
      if (event.target.closest(SELECTORS.theatreButton)) {
        setTimeout(reconcile, 100);
        setTimeout(reconcile, 400);
        setTimeout(reconcile, 1000);
      }
      if (event.target.closest("[data-a-target='player-seekbar'], [data-a-target='player-controls']")) {
        setTimeout(() => { if (T.syncNativeRewind()) reconcile(); }, 250);
      }
    }, { capture: true, signal });
    document.addEventListener("pointerup", (event) => {
      if (event.target.closest?.("[data-a-target='player-seekbar']")) {
        setTimeout(() => { if (T.syncNativeRewind()) reconcile(); }, 250);
      }
    }, { capture: true, signal });
    document.addEventListener("keydown", (event) => {
      if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !event.target?.closest?.("input, textarea, [contenteditable='true']")) {
        setTimeout(() => { if (T.syncNativeRewind()) reconcile(); }, 250);
      }
    }, { capture: true, signal });
    document.addEventListener("keydown", T.handleComposerShortcut, { capture: true, signal });
    // Intro pulsado dentro de una extensión de Twitch (iframe sobre el vídeo).
    addEventListener("message", (event) => {
      if (state.shutdown || !/^https:\/\/[a-z0-9-]+\.ext-twitch\.tv$/.test(event.origin)) return;
      if (event.data?.source !== "tco-frame" || event.data?.type !== "open-composer") return;
      if (!state.composerOpen && currentChannel()) T.openComposer();
    }, { signal });
    addEventListener("scroll", schedulePosition, { capture: true, passive: true, signal });
    addEventListener("resize", reconcile, { signal });
    addEventListener("popstate", reconcile, { signal });
    addEventListener("pagehide", syncWriter.flush, { signal });
    state.storageListener = (changes, area) => {
      if (area !== "sync" || state.shutdown) return;
      // Ignora ecos de escrituras propias más antiguas que el valor local actual.
      const patch = Object.fromEntries(Object.entries(changes)
        .filter(([key]) => !syncWriter.isPending(key) && key !== state.dragging?.key)
        .map(([key, value]) => [key, value.newValue]));
      if (!Object.keys(patch).length) return;
      state.prefs = Core.sanitizePrefs({ ...state.prefs, ...patch });
      persistLocalPrefs();
      if (["hideBots", "hideCommands", "hiddenUsers"].some((key) => key in patch)) applyFilters();
      reconcile();
    };
    chrome.storage.onChanged.addListener(state.storageListener);
    reconcile();
  });
})();
