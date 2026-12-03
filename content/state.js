(function () {
  "use strict";

  const Core = globalThis.TCOCore;
  if (!Core || globalThis.__tco) return;

  const SELECTORS = {
    player: ["[data-a-target='video-player']", ".video-player", ".persistent-player"],
    controls: ["[data-a-target='player-controls'] .player-controls__right-control-group", ".player-controls__right-control-group"],
    // Piezas de la barra inferior del reproductor que el overlay no debe tapar.
    controlBar: [".player-controls__left-control-group", ".player-controls__right-control-group", "[data-a-target='player-seekbar']", "#tr-seekbar-area"],
    // Menús y ventanas ante los que el overlay se aparta. Fuera de pantalla
    // completa Twitch los pinta en una capa aparte, fuera del reproductor.
    popups: ["[data-a-target='player-settings-menu']", "[role='menu']", "[role='dialog']", "[role='listbox']", ".tw-balloon"],
    chatInput: [
      "textarea[data-test-selector='chat-input']",
      "textarea[data-a-target='chat-input']",
      "[data-a-target='chat-input'][contenteditable='true']",
      "[data-a-target='chat-input'] textarea",
      "[data-test-selector='chat-input'][contenteditable='true']"
    ],
    chatSend: ["[data-a-target='chat-send-button']", "button[data-test-selector='chat-send-button']"],
    chatScope: [".chat-room__content", ".stream-chat", "[data-test-selector='chat-room-component-layout']", ".chat-shell", ".channel-root__right-column"],
    // Avisos que Twitch muestra sobre su caja de chat (normas, modos del chat…).
    chatNotices: [
      ".chat-input-tray__open", "[class*='chat-input-tray']", "[data-a-target*='chat-rules']", "[data-test-selector*='chat-rules']",
      "[role='dialog']", "[role='alert']", "[role='alertdialog']"
    ],
    chatRulesButton: "[data-test-selector='chat-rules-ok-button']",
    // Twitch ya no marca el botón con data-a-target; su etiqueta lleva el atajo «Alt+T».
    theatreButton: "[data-a-target='player-theatre-mode-button'], button[aria-label*='alt+t' i]",
    acceptButtonText: /entendido|acept|de acuerdo|estoy de acuerdo|agree|got it|understood|accept/i
  };

  const CONSTANTS = {
    MAX_MESSAGES: 80,
    // Mientras se lee el historial (scroll hacia arriba) se conservan más mensajes.
    MAX_BACKLOG: 300,
    MAX_USER_HISTORY: 100,
    VOD_LOOKAHEAD: 10,
    VOD_MAX_PAGES_PER_POLL: 5,
    VOD_RETRY_DELAY: 10000,
    // Tiempo tras la última rueda/arrastre en que un scroll se atribuye al usuario.
    USER_SCROLL_WINDOW: 1000,
    LOCAL_PREFS_KEY: "tco-overlay-preferences-v1",
    GQL_HEADERS: { "Client-ID": "kimne78kx3ncx6brgo4mv6wki5h1ko", "Content-Type": "application/json" },
    // Twitch puede exigir Client-Integrity para paginar el chat con el Client-ID
    // web. El cliente Android permite consultar el mismo replay sin ese bloqueo.
    VOD_GQL_HEADERS: { "Client-ID": "kd1unb4b3q4t58fwlpcbzcbnm76a8fp", "Content-Type": "application/json" }
  };

  const first = (selectors, root = document) => selectors.map((s) => root.querySelector(s)).find(Boolean) || null;
  const trimCollection = (collection, max) => {
    while (collection.size > max) collection.delete(collection.keys().next().value);
  };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // En Firefox, execCommand("insertText") llega al editor de Twitch (Slate)
  // tal cual; en Chromium (Chrome, Brave…) el texto aparece en pantalla pero
  // Slate no lo registra. cloneInto solo existe en los scripts de contenido de
  // Firefox, así que la página no puede alterar esta comprobación.
  const isFirefox = typeof globalThis.cloneInto === "function";

  // checkVisibility acepta los nombres nuevos y antiguos de sus opciones según la versión del navegador.
  const isVisible = (element, opacity = false) => element.checkVisibility?.({
    visibilityProperty: true, checkVisibilityCSS: true, opacityProperty: opacity, checkOpacity: opacity
  }) ?? true;

  function readLocalPrefs() {
    try {
      const value = JSON.parse(localStorage.getItem(CONSTANTS.LOCAL_PREFS_KEY) || "null");
      return value && typeof value === "object" ? value : {};
    } catch (_) { return {}; }
  }

  function persistLocalPrefs() {
    try { localStorage.setItem(CONSTANTS.LOCAL_PREFS_KEY, JSON.stringify(Core.sanitizePrefs(state.prefs))); } catch (_) { /* storage may be blocked */ }
  }

  function readSelfLogin() {
    const cookie = document.cookie.split("; ").find((item) => item.startsWith("login="));
    try { return cookie ? decodeURIComponent(cookie.slice(6)).toLowerCase() : ""; } catch (_) { return ""; }
  }

  const syncWriter = Core.createPatchWriter((patch) => chrome.storage.sync.set(patch, () => void chrome.runtime.lastError));

  const state = {
    prefs: Core.sanitizePrefs(), mode: "normal", host: null, list: null, button: null,
    socket: null, socketChannel: "", reconnectTimer: 0, reconnectDelay: 1000,
    vodId: "", vodTimer: 0, vodPolling: false, vodRequestController: null, vodGeneration: 0,
    vodCursor: "", vodCursorBlocked: false, vodHasNext: false, vodFetchedUntil: -1, vodLastFetchAt: 0, vodRetryAt: 0,
    vodQueue: [], vodKnown: new Set(), vodPlaybackOffset: 0, vodDomMessages: new Map(), vodOwnerLookup: false,
    nativeRewinding: false, nativeRewindAnchor: null,
    liveVodChannel: "", liveVodId: "", liveVodCreatedAt: "", liveVodFetching: false, liveVodRetryAt: 0,
    observer: null, playerObserver: null, listObserver: null, watchedPlayer: null, abortController: new AbortController(), storageListener: null,
    reconcileTimer: 0, positionFrame: 0, popupWatchUntil: 0, dragging: null, seen: new Set(), composer: null, composerOpen: false,
    emotes: new Map(), emotesLoadedFor: "", emotesGeneration: 0, roomState: {}, badges: new Map(),
    // Tu usuario (cookie «login» de Twitch, solo el nombre) para resaltar menciones.
    selfLogin: readSelfLogin(),
    // Para autocompletar con Tab: emotes de Twitch vistos en el chat y nombres de quien escribe.
    seenTwitchEmotes: new Map(), chatters: new Set(), completion: null,
    followChat: true, unseenCount: 0, jumpButton: null, tooltip: null, userCard: null, userHistory: new Map(), shutdown: false,
    userScrollAt: 0, scrollbarHeld: false
  };

  function theatreDetected() {
    if (document.querySelector("[data-a-player-state='theatre'], [data-player-state='theatre'], .theatre-mode")) return true;
    const button = document.querySelector(SELECTORS.theatreButton);
    const label = `${button?.getAttribute("aria-label") || ""} ${button?.getAttribute("title") || ""}`.toLowerCase();
    if (/(exit|salir|cerrar).*(theatre|teatro)|(theatre|teatro).*(exit|salir|cerrar)/.test(label)) return true;
    const rect = first(SELECTORS.player)?.getBoundingClientRect();
    return Boolean(rect && innerWidth > 0 && rect.width / innerWidth >= 0.72 && rect.height / innerHeight >= 0.68);
  }

  const currentMode = () => Core.modeFor(document, theatreDetected());
  const currentChannel = () => Core.channelFromPath(location.pathname);
  const currentVodId = () => Core.videoIdFromPath(location.pathname);
  const extensionRewindVodId = () => (document.documentElement?.dataset.trRewinding === "true" ? (document.documentElement.dataset.trVodId || "") : "");
  const nativeRewindVodId = () => (state.nativeRewinding && state.liveVodChannel === currentChannel() ? state.liveVodId : "");
  const rewindVodId = () => extensionRewindVodId() || nativeRewindVodId();
  const activeVodId = () => currentVodId() || rewindVodId();

  function readNativeSeekbar() {
    if (currentVodId() || !currentChannel()) return null;
    const player = first(SELECTORS.player);
    const seekbar = player?.querySelector("[data-a-target='player-seekbar']");
    if (!seekbar) return null;

    const slider = seekbar.querySelector("[role='slider'], input[type='range']");
    let current = null;
    let duration = null;
    if (slider) {
      const rawNow = slider.getAttribute("aria-valuenow") ?? slider.value;
      const rawMax = slider.getAttribute("aria-valuemax") ?? slider.max;
      if (rawNow !== null && rawNow !== "" && Number.isFinite(Number(rawNow))) current = Number(rawNow);
      if (rawMax !== null && rawMax !== "" && Number.isFinite(Number(rawMax))) duration = Number(rawMax);
    }
    if (current === null) {
      const timeEl = seekbar.querySelector("[data-a-target='player-seekbar-current-time']")
        || seekbar.parentElement?.querySelector("[data-a-target='player-seekbar-current-time']");
      current = Core.parseClockTime(timeEl?.textContent);
    }
    if (duration === null) {
      const durEl = seekbar.querySelector("[data-a-target='player-seekbar-duration']")
        || seekbar.parentElement?.querySelector("[data-a-target='player-seekbar-duration']");
      duration = Core.parseClockTime(durEl?.textContent);
    }
    if (duration === null && state.liveVodCreatedAt && state.liveVodChannel === currentChannel()) {
      const elapsed = (Date.now() - new Date(state.liveVodCreatedAt).getTime()) / 1000;
      if (Number.isFinite(elapsed) && elapsed > 0) duration = elapsed;
    }

    // En el Stream Rewind oficial de Twitch, LIVE pasa a ser un botón pulsable
    // para volver al directo únicamente mientras estás rebobinando.
    const scope = seekbar.parentElement || seekbar;
    const jumpToLive = Boolean(scope.querySelector(
      "button[data-a-target*='live'], button[aria-label*='live' i], button[aria-label*='directo' i], [role='button'][aria-label*='live' i], [role='button'][aria-label*='directo' i]"
    ));
    return { current, duration, jumpToLive };
  }

  globalThis.__tco = {
    Core, SELECTORS, CONSTANTS, state, syncWriter,
    first, trimCollection, sleep, isFirefox, isVisible,
    readLocalPrefs, persistLocalPrefs, readSelfLogin,
    theatreDetected, currentMode, currentChannel, currentVodId,
    extensionRewindVodId, rewindVodId, activeVodId, readNativeSeekbar
  };
})();
