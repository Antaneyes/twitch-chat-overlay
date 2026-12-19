(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.TCOCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DEFAULTS = Object.freeze({
    enabled: true,
    opacity: 0,
    fontScale: 1.45,
    hideBots: false,
    hideCommands: false,
    hiddenUsers: Object.freeze([]),
    theatreRect: { x: 64, y: 14, width: 22, height: 41 },
    fullscreenRect: { x: 64, y: 14, width: 22, height: 41 }
  });

  // Rutas de primer nivel de Twitch que no son canales.
  const RESERVED_PATHS = new Set([
    "bits", "broadcast", "creatorcamp", "directory", "downloads", "drops", "friends", "following", "inventory",
    "jobs", "legal", "login", "logout", "messages", "moderator", "p", "payments", "popout", "prime", "privacy",
    "products", "search", "settings", "signup", "store", "subscriptions", "team", "turbo", "u", "user", "videos", "wallet"
  ]);

  // Bots habituales en los chats de Twitch, para el filtro «ocultar bots».
  const KNOWN_BOTS = new Set([
    "nightbot", "streamelements", "streamlabs", "moobot", "fossabot", "wizebot", "botrixoficial", "sery_bot",
    "kofistreambot", "soundalerts", "pokemoncommunitygame", "commanderroot", "streamstickers", "tangiabot", "blerp", "own3d"
  ]);

  const LOGIN_PATTERN = /^[a-z0-9_]{1,25}$/;

  const clamp = (value, min, max) => Math.min(max, Math.max(min, Number(value)));

  // Convierte una lista escrita a mano (comas, espacios o saltos de línea) en logins válidos.
  function parseUserList(source) {
    const items = Array.isArray(source) ? source : String(source || "").split(/[\s,;]+/);
    const logins = items.map((item) => String(item).trim().replace(/^@/, "").toLowerCase()).filter((item) => LOGIN_PATTERN.test(item));
    return [...new Set(logins)].slice(0, 200);
  }

  function sanitizeRect(rect, fallback) {
    const source = rect && typeof rect === "object" ? rect : fallback;
    // Cualquier tamaño dentro del reproductor; el mínimo solo evita que la caja
    // desaparezca del todo y no se pueda volver a agarrar.
    const width = clamp(source.width, 3, 100);
    const height = clamp(source.height, 3, 100);
    return {
      x: clamp(source.x, 0, 100 - width),
      y: clamp(source.y, 0, 100 - height),
      width,
      height
    };
  }

  function sanitizePrefs(input) {
    const value = input && typeof input === "object" ? input : {};
    return {
      enabled: value.enabled === undefined ? DEFAULTS.enabled : Boolean(value.enabled),
      opacity: clamp(value.opacity ?? DEFAULTS.opacity, 0, 0.8),
      fontScale: clamp(value.fontScale ?? DEFAULTS.fontScale, 0.75, 1.5),
      hideBots: Boolean(value.hideBots),
      hideCommands: Boolean(value.hideCommands),
      hiddenUsers: parseUserList(value.hiddenUsers),
      theatreRect: sanitizeRect(value.theatreRect, DEFAULTS.theatreRect),
      fullscreenRect: sanitizeRect(value.fullscreenRect, DEFAULTS.fullscreenRect)
    };
  }

  function modeFor(documentRef, theatreDetected) {
    if (documentRef && documentRef.fullscreenElement) return "fullscreen";
    return theatreDetected ? "theatre" : "normal";
  }

  function videoIdFromPath(pathname = "") {
    const match = String(pathname).match(/^\/videos\/(\d+)(?:[/?]|$)/);
    return match ? match[1] : "";
  }

  function channelFromPath(pathname = "") {
    const match = String(pathname).match(/^\/([a-zA-Z0-9_]+)\/?$/);
    if (!match || RESERVED_PATHS.has(match[1].toLowerCase())) return "";
    return match[1].toLowerCase();
  }

  function rectKey(mode) {
    return mode === "fullscreen" ? "fullscreenRect" : "theatreRect";
  }

  function pixelDeltaToPercent(delta, total) {
    return total > 0 ? (Number(delta) / total) * 100 : 0;
  }

  const TAG_ESCAPES = { ":": ";", s: " ", "\\": "\\", r: "\r", n: "\n" };

  function decodeTag(value = "") {
    return String(value).replace(/\\([:s\\rn])/g, (_, ch) => TAG_ESCAPES[ch]);
  }

  function parseTags(source = "") {
    return Object.fromEntries(source.split(";").filter(Boolean).map((part) => {
      const index = part.indexOf("=");
      return index < 0 ? [part, ""] : [part.slice(0, index), decodeTag(part.slice(index + 1))];
    }));
  }

  function parseIrcMessage(line = "") {
    const tagged = line.match(/^@([^ ]+) :([^! ]+)!.* PRIVMSG #[^ ]+ :(.*)$/);
    if (!tagged) return null;
    const tags = parseTags(tagged[1]);
    const action = tagged[3].startsWith("\u0001ACTION ");
    const reply = tags["reply-parent-msg-id"] ? {
      id: tags["reply-parent-msg-id"],
      login: tags["reply-parent-user-login"] || "",
      displayName: tags["reply-parent-display-name"] || tags["reply-parent-user-login"] || "",
      body: tags["reply-parent-msg-body"] || ""
    } : null;
    const rawText = action ? tagged[3].replace(/^\u0001ACTION |\u0001$/g, "") : tagged[3];
    const content = reply ? stripReplyMention(rawText, tags.emotes || "", reply.login) : { text: rawText, emotes: tags.emotes || "" };
    return {
      id: tags.id || `${tags["tmi-sent-ts"] || Date.now()}-${tagged[2]}`,
      userId: tags["user-id"] || "",
      login: tagged[2],
      displayName: tags["display-name"] || tagged[2],
      color: /^#[0-9a-f]{6}$/i.test(tags.color || "") ? tags.color : "#b8b8c0",
      emotes: content.emotes,
      text: content.text,
      action,
      badges: parseBadges(tags.badges),
      badgeInfo: Object.fromEntries(parseBadges(tags["badge-info"]).map((badge) => [badge.setID, badge.version])),
      reply
    };
  }

  // En las respuestas Twitch antepone «@usuario » al texto; su chat no lo
  // muestra porque ya aparece la línea «respondiendo a». Al quitarlo hay que
  // desplazar las posiciones de los emotes (en puntos de código).
  function stripReplyMention(text = "", emotes = "", login = "") {
    const match = String(text).match(/^@([a-zA-Z0-9_]+)\s+/);
    if (!match || match[1].toLowerCase() !== String(login).toLowerCase()) return { text, emotes };
    const cut = Array.from(match[0]).length;
    const shifted = String(emotes || "").split("/").filter(Boolean).map((group) => {
      const [id, positions = ""] = group.split(":");
      const ranges = positions.split(",").map((position) => position.split("-").map(Number))
        .filter(([start, end]) => Number.isInteger(start) && Number.isInteger(end) && start >= cut)
        .map(([start, end]) => `${start - cut}-${end - cut}`);
      return ranges.length ? `${id}:${ranges.join(",")}` : "";
    }).filter(Boolean).join("/");
    return { text: Array.from(text).slice(cut).join(""), emotes: shifted };
  }

  // "subscriber/12,moderator/1" → [{ setID, version }]
  function parseBadges(source = "") {
    return String(source || "").split(",").filter(Boolean).map((badge) => {
      const [setID, version = "1"] = badge.split("/");
      return { setID, version };
    }).filter((badge) => badge.setID);
  }

  // Un mensaje te menciona si contiene tu login (con o sin @) o responde a un mensaje tuyo.
  function isMention(message, login) {
    const own = String(login || "").toLowerCase();
    if (!own || !message || String(message.login || "").toLowerCase() === own) return false;
    if (String(message.reply?.login || "").toLowerCase() === own) return true;
    const escaped = own.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z0-9_])@?${escaped}($|[^a-z0-9_])`, "i").test(String(message.text || ""));
  }

  function shouldHideMessage(message, prefs) {
    const login = String(message?.login || "").toLowerCase();
    if (prefs?.hideBots && KNOWN_BOTS.has(login)) return true;
    if (prefs?.hideCommands && /^\s*!/.test(String(message?.text || ""))) return true;
    return Boolean(prefs?.hiddenUsers?.includes(login));
  }

  // Palabra que se está escribiendo justo antes del cursor.
  function wordBeforeCursor(text = "", cursor = text.length) {
    const before = String(text).slice(0, cursor);
    const match = before.match(/(\S+)$/);
    return match ? { start: cursor - match[1].length, word: match[1] } : { start: cursor, word: "" };
  }

  // Candidatos que empiezan por el prefijo, sin distinguir mayúsculas: primero
  // los que coinciden también en mayúsculas, luego los más cortos.
  function findCompletions(prefix, names, limit = 50) {
    const needle = String(prefix || "").toLowerCase();
    if (!needle) return [];
    const unique = [...new Set(names)].filter((name) => name.toLowerCase().startsWith(needle));
    return unique.sort((a, b) =>
      Number(!a.startsWith(prefix)) - Number(!b.startsWith(prefix)) || a.length - b.length || a.localeCompare(b)
    ).slice(0, limit);
  }

  // CLEARMSG borra un mensaje; CLEARCHAT sin usuario limpia el chat y con
  // usuario es un timeout (ban-duration) o un ban permanente.
  function parseModeration(line = "") {
    const match = line.match(/^@([^ ]+) :[^ ]+ (CLEARCHAT|CLEARMSG) #[^ ]+(?: :(.*))?$/);
    if (!match) return null;
    const tags = parseTags(match[1]);
    if (match[2] === "CLEARMSG") return { type: "delete", messageId: tags["target-msg-id"] || "", login: tags.login || "" };
    const login = (match[3] || "").trim().toLowerCase();
    if (!login) return { type: "clear" };
    const duration = Number(tags["ban-duration"]);
    const userId = tags["target-user-id"] || "";
    return duration > 0 ? { type: "timeout", login, userId, duration } : { type: "ban", login, userId };
  }

  function formatDuration(seconds) {
    const value = Math.max(0, Math.round(Number(seconds) || 0));
    if (value < 60) return `${value} s`;
    if (value < 3600) return `${Math.round(value / 60)} min`;
    if (value < 86400) return `${Math.round(value / 3600)} h`;
    return `${Math.round(value / 86400)} d`;
  }

  function moderationLabel(event) {
    switch (event?.type) {
      case "delete": return "borrado";
      case "ban": return "baneado";
      case "timeout": return `timeout ${formatDuration(event.duration)}`;
      case "clear": return "chat limpiado";
      default: return "";
    }
  }

  // Traduce las etiquetas de ROOMSTATE (que llegan parciales y se van
  // acumulando) a los modos activos del chat.
  function describeRoomState(tags = {}) {
    const modes = [];
    const followers = Number(tags["followers-only"]);
    if (tags["followers-only"] !== undefined && followers >= 0) modes.push(followers > 0 ? `solo seguidores (${formatDuration(followers * 60)})` : "solo seguidores");
    if (tags["subs-only"] === "1") modes.push("solo suscriptores");
    if (tags["emote-only"] === "1") modes.push("solo emotes");
    if (Number(tags.slow) > 0) modes.push(`modo lento ${formatDuration(Number(tags.slow))}`);
    if (tags.r9k === "1") modes.push("mensajes únicos");
    return modes;
  }

  function twitchEmoteRanges(source = "") {
    const ranges = [];
    for (const group of source.split("/")) {
      const [id, positions = ""] = group.split(":");
      if (!id) continue;
      for (const position of positions.split(",")) {
        const [start, end] = position.split("-").map(Number);
        if (Number.isInteger(start) && Number.isInteger(end)) ranges.push({ id, start, end });
      }
    }
    return ranges.sort((a, b) => a.start - b.start);
  }

  // Twitch indexa los emotes en puntos de código Unicode, no en unidades
  // UTF-16, así que un emoji previo desplazaría un slice() normal.
  function splitTwitchEmotes(text = "", ranges = []) {
    const chars = Array.from(text);
    const parts = [];
    let cursor = 0;
    for (const range of ranges) {
      if (range.start < cursor || range.end >= chars.length || range.end < range.start) continue;
      if (range.start > cursor) parts.push({ text: chars.slice(cursor, range.start).join("") });
      parts.push({ text: chars.slice(range.start, range.end + 1).join(""), emoteId: range.id });
      cursor = range.end + 1;
    }
    if (cursor < chars.length) parts.push({ text: chars.slice(cursor).join("") });
    return parts;
  }

  function normalizeVodComment(node, videoId = "", fallbackId = "") {
    const commenter = node?.commenter;
    const fragments = node?.message?.fragments || [];
    const text = fragments.map((fragment) => fragment.text || fragment.emoticon?.token || "").join("") || node?.message?.body || "";
    if (!node || !commenter || !text) return null;
    return {
      id: node.id || fallbackId || `${videoId}-${node.contentOffsetSeconds}-${commenter.login}-${text}`,
      userId: commenter.id || "",
      login: commenter.login || commenter.displayName || "",
      displayName: commenter.displayName || commenter.login || "",
      color: /^#[0-9a-f]{6}$/i.test(node.message?.userColor || "") ? node.message.userColor : "#b8b8c0",
      emotes: "",
      fragments,
      text,
      action: false,
      badges: (node.message?.userBadges || []).filter((badge) => badge?.setID).map((badge) => ({ setID: badge.setID, version: badge.version || "1" })),
      reply: null,
      offset: Number(node.contentOffsetSeconds) || 0
    };
  }

  // Agrupa escrituras en storage.sync: Chrome limita a 120 escrituras por
  // minuto y un slider emite decenas de eventos input por segundo.
  function createPatchWriter(write, delay = 600, timers = globalThis) {
    let pending = null;
    let timer = 0;
    function flush() {
      if (timer) timers.clearTimeout(timer);
      timer = 0;
      if (!pending) return;
      const patch = pending;
      pending = null;
      write(patch);
    }
    return {
      push(patch) {
        pending = { ...pending, ...patch };
        if (!timer) timer = timers.setTimeout(flush, delay);
      },
      flush,
      isPending: (key) => Boolean(pending && Object.prototype.hasOwnProperty.call(pending, key))
    };
  }

  // Valida que una URL sea https:// antes de usarla en CSS o atributos.
  function safeHttpsUrl(url) {
    try {
      const parsed = new URL(String(url || "").replace(/^\/\//, "https://"));
      return parsed.protocol === "https:" ? parsed.href : "";
    } catch (_) {
      return "";
    }
  }

  // Si dos proveedores usan el mismo nombre, los del canal pisan a los globales
  // y, a igualdad, 7TV > BTTV > FFZ (el mismo orden que usan las extensiones).
  const EMOTE_PRIORITY = Object.freeze({ FFZ: 1, BTTV: 2, "7TV": 3 });
  const httpsUrl = (url) => String(url || "").replace(/^\/\//, "https://");

  function sevenTvEmote(emote) {
    const host = emote?.data?.host;
    const webp = (host?.files || []).filter((item) => item.name.endsWith(".webp"));
    const file = webp.find((item) => item.name === "2x.webp") || webp[0];
    if (!emote?.name || !host?.url || !file) return null;
    const large = webp.find((item) => item.name === "4x.webp") || webp.at(-1);
    return [emote.name, {
      src: httpsUrl(`${host.url}/${file.name}`), large: httpsUrl(`${host.url}/${large.name}`),
      owner: emote.data.owner?.display_name || emote.data.owner?.username || "",
      original: emote.data.name && emote.data.name !== emote.name ? emote.data.name : ""
    }];
  }

  function bttvEmote(emote) {
    if (!emote?.code || !emote.id) return null;
    return [emote.code, {
      src: `https://cdn.betterttv.net/emote/${emote.id}/2x.webp`, large: `https://cdn.betterttv.net/emote/${emote.id}/3x.webp`,
      owner: emote.user?.displayName || ""
    }];
  }

  // Aplica un evento «emote_set.update» de 7TV a los emotes del canal.
  // Devuelve si ha cambiado algo.
  function applySevenTvUpdate(emotes, body) {
    const changes = ["pulled", "removed", "updated", "pushed", "added"]
      .flatMap((type) => body?.[type] || []).filter((change) => change?.key === "emotes");
    // Primero las bajas: un emote puede ocupar el nombre que otro deja libre.
    for (const { old_value: old } of changes) if (old?.name) emotes.delete(old.name);
    for (const { value } of changes) {
      const entry = sevenTvEmote(value);
      if (entry) emotes.set(...entry);
    }
    return changes.length > 0;
  }

  // ¿Este «user.update» de 7TV cambia el set de emotes activo de alguna conexión?
  function changesSevenTvSet(body) {
    return (body?.updated || []).some((change) => change?.key === "connections"
      && [change.value].flat().some((item) => /^emote_set(_id)?$/.test(item?.key || "")));
  }

  // Aplica un evento del socket de BTTV. Devuelve si ha cambiado algo.
  function applyBttvEvent(emotes, name, data) {
    const id = name === "emote_delete" ? data?.emoteId : data?.emote?.id;
    if (!id || !/^emote_(create|update|delete)$/.test(name)) return false;
    const old = [...emotes].find(([, info]) => info.src.includes(`/emote/${id}/`));
    if (name === "emote_create" || name === "emote_update") {
      // Las actualizaciones pueden traer solo los campos que cambian.
      const entry = bttvEmote({ code: old?.[0], ...data.emote });
      if (!entry) return false;
      if (!entry[1].owner) entry[1].owner = old?.[1].owner || "";
      if (old) emotes.delete(old[0]);
      emotes.set(...entry);
      return true;
    }
    return old ? emotes.delete(old[0]) : false;
  }

  function parseEmoteSet(provider, data, channel = false) {
    if (!data) return [];
    if (provider === "7TV") return ((channel ? data.emote_set?.emotes : data.emotes) || []).map(sevenTvEmote).filter(Boolean);
    if (provider === "BTTV") {
      const list = channel ? [...(data.channelEmotes || []), ...(data.sharedEmotes || [])] : (Array.isArray(data) ? data : []);
      return list.map(bttvEmote).filter(Boolean);
    }
    if (provider === "FFZ") {
      const setIds = channel ? Object.keys(data.sets || {}) : (data.default_sets || []).map(String);
      return setIds.flatMap((id) => data.sets?.[id]?.emoticons || []).map((emote) => {
        const urls = emote.animated || emote.urls || {};
        const src = urls["2"] || urls["1"];
        return src && emote.name ? [emote.name, { src: httpsUrl(src), large: httpsUrl(urls["4"] || src), owner: emote.owner?.display_name || "" }] : null;
      }).filter(Boolean);
    }
    return [];
  }

  function domEmoteInfo(src = "") {
    const value = String(src || "");
    const provider = /7tv\.app/.test(value) ? "7TV" : /betterttv/.test(value) ? "BTTV" : /frankerfacez/.test(value) ? "FFZ" : "Twitch";
    return { provider, scope: provider === "Twitch" ? "Emote de Twitch" : "", large: value.replace(/\/[123]x\.(webp|avif|png|gif)$/, "/4x.$1").replace(/\/[12]\.0$/, "/3.0") };
  }

  // Convierte etiquetas tipo "01:23:45" o "12:34" a segundos (o null si no aplica).
  function parseClockTime(text) {
    const match = String(text || "").trim().match(/^(\d{1,3}):(\d{2})(?::(\d{2}))?$/);
    if (!match) return null;
    if (match[3] !== undefined) {
      return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    }
    return Number(match[1]) * 60 + Number(match[2]);
  }

  // Determina si el Stream Rewind oficial de Twitch está rebobinando (con
  // histéresis para no parpadear cerca del borde del directo).
  function nativeRewindState(info, wasRewinding = false) {
    if (!info) return { rewinding: false, offset: 0 };
    const hasDuration = typeof info.duration === "number" && Number.isFinite(info.duration) && info.duration > 0;
    const hasPct = typeof info.playedPct === "number" && Number.isFinite(info.playedPct) && info.playedPct >= 0 && info.playedPct <= 100;
    let current = typeof info.current === "number" && Number.isFinite(info.current) && info.current >= 0 ? info.current : null;
    if (current === null && hasDuration && hasPct) current = info.duration * (info.playedPct / 100);

    const offset = current !== null ? Math.max(0, Math.floor(current)) : 0;
    if (current !== null && hasDuration) {
      const behind = Math.max(0, info.duration - current);
      const threshold = info.jumpToLive ? 3 : (wasRewinding ? 5 : 15);
      return { rewinding: behind >= threshold, offset };
    }
    if (hasPct) {
      const pctLimit = info.jumpToLive ? 99.5 : (wasRewinding ? 99 : 97.5);
      return { rewinding: info.playedPct < pctLimit, offset };
    }
    return { rewinding: Boolean(info.jumpToLive && current !== null), offset };
  }

  return {
    DEFAULTS, clamp, sanitizeRect, sanitizePrefs, modeFor, videoIdFromPath, channelFromPath, rectKey, pixelDeltaToPercent,
    KNOWN_BOTS, parseUserList, stripReplyMention, parseBadges, isMention, shouldHideMessage, wordBeforeCursor, findCompletions,
    parseTags, parseIrcMessage, parseModeration, formatDuration, moderationLabel, describeRoomState, twitchEmoteRanges, splitTwitchEmotes,
    normalizeVodComment, createPatchWriter, safeHttpsUrl, EMOTE_PRIORITY, parseEmoteSet, applySevenTvUpdate, changesSevenTvSet, applyBttvEvent, domEmoteInfo, parseClockTime, nativeRewindState
  };
});
