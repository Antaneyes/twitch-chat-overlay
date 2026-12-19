const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../shared/core.js");

test("aplica preferencias predeterminadas", () => {
  assert.deepEqual(Core.sanitizePrefs(), Core.DEFAULTS);
});

test("limita opacidad, texto y geometría", () => {
  const prefs = Core.sanitizePrefs({ opacity: 4, fontScale: 0.1, theatreRect: { x: 99, y: -4, width: 90, height: 10 } });
  assert.equal(prefs.opacity, 0.8);
  assert.equal(prefs.fontScale, 0.75);
  assert.deepEqual(prefs.theatreRect, { x: 10, y: 0, width: 90, height: 10 });
  const tiny = Core.sanitizePrefs({ theatreRect: { x: 50, y: 50, width: 0, height: 200 } }).theatreRect;
  assert.deepEqual(tiny, { x: 50, y: 0, width: 3, height: 100 });
});

test("detecta modo y elige su geometría", () => {
  assert.equal(Core.modeFor({ fullscreenElement: {} }, true), "fullscreen");
  assert.equal(Core.modeFor({ fullscreenElement: null }, true), "theatre");
  assert.equal(Core.modeFor({ fullscreenElement: null }, false), "normal");
  assert.equal(Core.rectKey("fullscreen"), "fullscreenRect");
  assert.equal(Core.rectKey("theatre"), "theatreRect");
});

test("extrae el identificador de un VOD", () => {
  assert.equal(Core.videoIdFromPath("/videos/123456789"), "123456789");
  assert.equal(Core.videoIdFromPath("/videos/123456789?filter=archives"), "123456789");
  assert.equal(Core.videoIdFromPath("/canal"), "");
});

test("convierte desplazamientos de píxeles a porcentajes", () => {
  assert.equal(Core.pixelDeltaToPercent(50, 200), 25);
  assert.equal(Core.pixelDeltaToPercent(50, 0), 0);
});

test("analiza mensajes IRC con nombre, color y emotes", () => {
  const line = "@color=#9147FF;display-name=Josh;emotes=25:5-9;id=abc;user-id=42 :josh!josh@josh.tmi.twitch.tv PRIVMSG #canal :hola Kappa";
  assert.deepEqual(Core.parseIrcMessage(line), {
    id: "abc", userId: "42", login: "josh", displayName: "Josh", color: "#9147FF",
    emotes: "25:5-9", text: "hola Kappa", action: false, badges: [], badgeInfo: {}, reply: null
  });
  const sub = Core.parseIrcMessage("@badge-info=subscriber/14;badges=subscriber/12;id=s :ana!ana@ana.tmi.twitch.tv PRIVMSG #canal :hola");
  assert.deepEqual(sub.badgeInfo, { subscriber: "14" });
  assert.deepEqual(Core.twitchEmoteRanges("25:5-9/1902:11-15"), [
    { id: "25", start: 5, end: 9 }, { id: "1902", start: 11, end: 15 }
  ]);
});

test("quita el envoltorio de /me en mensajes de acción", () => {
  const line = "@display-name=Josh;id=x :josh!josh@josh.tmi.twitch.tv PRIVMSG #canal :\u0001ACTION saluda\u0001";
  const message = Core.parseIrcMessage(line);
  assert.equal(message.action, true);
  assert.equal(message.text, "saluda");
});

test("separa emotes por puntos de código aunque haya emoji delante", () => {
  const text = "😀😀 Kappa hola";
  assert.deepEqual(Core.splitTwitchEmotes(text, Core.twitchEmoteRanges("25:3-7")), [
    { text: "😀😀 " }, { text: "Kappa", emoteId: "25" }, { text: " hola" }
  ]);
  assert.deepEqual(Core.splitTwitchEmotes("hola", [{ id: "1", start: 2, end: 9 }]), [{ text: "hola" }]);
});

test("interpreta eventos de moderación", () => {
  assert.deepEqual(Core.parseModeration("@login=josh;room-id=1;target-msg-id=abc;tmi-sent-ts=1 :tmi.twitch.tv CLEARMSG #canal :hola"), {
    type: "delete", messageId: "abc", login: "josh"
  });
  assert.deepEqual(Core.parseModeration("@ban-duration=600;room-id=1;target-user-id=42;tmi-sent-ts=1 :tmi.twitch.tv CLEARCHAT #canal :Josh"), {
    type: "timeout", login: "josh", userId: "42", duration: 600
  });
  assert.deepEqual(Core.parseModeration("@room-id=1;target-user-id=42;tmi-sent-ts=1 :tmi.twitch.tv CLEARCHAT #canal :josh"), {
    type: "ban", login: "josh", userId: "42"
  });
  assert.deepEqual(Core.parseModeration("@room-id=1;tmi-sent-ts=1 :tmi.twitch.tv CLEARCHAT #canal"), { type: "clear" });
  assert.equal(Core.parseModeration("@id=1 :josh!josh@josh.tmi.twitch.tv PRIVMSG #canal :CLEARCHAT"), null);
});

test("etiqueta los mensajes moderados", () => {
  assert.equal(Core.moderationLabel({ type: "delete" }), "borrado");
  assert.equal(Core.moderationLabel({ type: "ban" }), "baneado");
  assert.equal(Core.moderationLabel({ type: "timeout", duration: 600 }), "timeout 10 min");
  assert.equal(Core.moderationLabel({ type: "timeout", duration: 30 }), "timeout 30 s");
  assert.equal(Core.moderationLabel({ type: "timeout", duration: 86400 * 2 }), "timeout 2 d");
  assert.equal(Core.moderationLabel({ type: "clear" }), "chat limpiado");
});

test("distingue canales de rutas reservadas de Twitch", () => {
  assert.equal(Core.channelFromPath("/Josh_123"), "josh_123");
  assert.equal(Core.channelFromPath("/search"), "");
  assert.equal(Core.channelFromPath("/videos"), "");
  assert.equal(Core.channelFromPath("/josh/clips"), "");
});

test("agrupa escrituras de preferencias", () => {
  const timers = { queue: [], setTimeout(fn) { this.queue.push(fn); return this.queue.length; }, clearTimeout() {} };
  const writes = [];
  const writer = Core.createPatchWriter((patch) => writes.push(patch), 600, timers);
  writer.push({ opacity: 0.1 });
  writer.push({ opacity: 0.2, fontScale: 1 });
  assert.equal(timers.queue.length, 1);
  assert.equal(writer.isPending("opacity"), true);
  timers.queue[0]();
  assert.deepEqual(writes, [{ opacity: 0.2, fontScale: 1 }]);
  assert.equal(writer.isPending("opacity"), false);
  writer.flush();
  assert.equal(writes.length, 1);
});

test("decodifica escapes de etiquetas IRC", () => {
  assert.deepEqual(Core.parseTags("display-name=Hola\\sMundo;custom=uno\\:dos;escaped=\\\\s\\\\:\\\\\\\\"), {
    "display-name": "Hola Mundo", custom: "uno;dos", escaped: "\\s\\:\\\\"
  });
});

test("normaliza comentarios reales de un VOD", () => {
  assert.deepEqual(Core.normalizeVodComment({
    id: "vod-message-1",
    contentOffsetSeconds: 6734,
    commenter: { id: "42", login: "josh", displayName: "Josh" },
    message: { userColor: "#00FF7F", fragments: [{ emote: null, text: "KEK" }], userBadges: [{ setID: "moderator", version: "1" }] }
  }, "2849603695"), {
    id: "vod-message-1", userId: "42", login: "josh", displayName: "Josh", color: "#00FF7F",
    emotes: "", fragments: [{ emote: null, text: "KEK" }], text: "KEK", action: false,
    badges: [{ setID: "moderator", version: "1" }], reply: null, offset: 6734
  });
});

test("describe los modos del chat a partir de ROOMSTATE", () => {
  assert.deepEqual(Core.describeRoomState({ "followers-only": "-1", "subs-only": "0", slow: "0" }), []);
  assert.deepEqual(Core.describeRoomState({ "followers-only": "0" }), ["solo seguidores"]);
  assert.deepEqual(Core.describeRoomState({ "followers-only": "10", "subs-only": "1", "emote-only": "1", slow: "30", r9k: "1" }), [
    "solo seguidores (10 min)", "solo suscriptores", "solo emotes", "modo lento 30 s", "mensajes únicos"
  ]);
});

test("lee insignias y respuestas de los mensajes IRC", () => {
  const line = "@badges=subscriber/12,moderator/1;display-name=Ana;id=r1;reply-parent-display-name=Josh;reply-parent-msg-body=hola\\sa\\stodos;reply-parent-msg-id=p1;reply-parent-user-login=josh;user-id=7 :ana!ana@ana.tmi.twitch.tv PRIVMSG #canal :@Josh qué tal";
  const message = Core.parseIrcMessage(line);
  assert.deepEqual(message.badges, [{ setID: "subscriber", version: "12" }, { setID: "moderator", version: "1" }]);
  assert.deepEqual(message.reply, { id: "p1", login: "josh", displayName: "Josh", body: "hola a todos" });
  assert.equal(message.text, "qué tal");
});

test("quita la mención inicial de las respuestas y desplaza los emotes", () => {
  assert.deepEqual(Core.stripReplyMention("@josh 😀 Kappa", "25:8-12", "josh"), { text: "😀 Kappa", emotes: "25:2-6" });
  assert.deepEqual(Core.stripReplyMention("@otro hola", "", "josh"), { text: "@otro hola", emotes: "" });
});

test("detecta menciones al usuario", () => {
  assert.equal(Core.isMention({ login: "ana", text: "hola @Josh qué tal" }, "josh"), true);
  assert.equal(Core.isMention({ login: "ana", text: "josh, mira esto" }, "josh"), true);
  assert.equal(Core.isMention({ login: "ana", text: "joshua no" }, "josh"), false);
  assert.equal(Core.isMention({ login: "ana", text: "nada", reply: { login: "josh" } }, "josh"), true);
  assert.equal(Core.isMention({ login: "josh", text: "soy josh" }, "josh"), false);
  assert.equal(Core.isMention({ login: "ana", text: "hola josh" }, ""), false);
});

test("filtra bots, comandos y usuarios ocultos", () => {
  const prefs = Core.sanitizePrefs({ hideBots: true, hideCommands: true, hiddenUsers: "@Pesado, otro" });
  assert.deepEqual(prefs.hiddenUsers, ["pesado", "otro"]);
  assert.equal(Core.shouldHideMessage({ login: "nightbot", text: "hola" }, prefs), true);
  assert.equal(Core.shouldHideMessage({ login: "ana", text: "!discord" }, prefs), true);
  assert.equal(Core.shouldHideMessage({ login: "pesado", text: "hola" }, prefs), true);
  assert.equal(Core.shouldHideMessage({ login: "ana", text: "hola" }, prefs), false);
  assert.equal(Core.shouldHideMessage({ login: "nightbot", text: "!hola" }, Core.sanitizePrefs()), false);
  assert.deepEqual(Core.parseUserList("a b\nc,a; ¡mal!"), ["a", "b", "c"]);
});

test("autocompleta palabras", () => {
  assert.deepEqual(Core.wordBeforeCursor("hola KE", 7), { start: 5, word: "KE" });
  assert.deepEqual(Core.wordBeforeCursor("hola ", 5), { start: 5, word: "" });
  assert.deepEqual(Core.findCompletions("ke", ["KEKW", "kekw", "KEK", "Kappa", "keK"]), ["keK", "kekw", "KEK", "KEKW"]);
  assert.deepEqual(Core.findCompletions("", ["a"]), []);
});

test("valida URLs seguras https", () => {
  assert.equal(Core.safeHttpsUrl("https://static-cdn.jtvnw.net/banner.png"), "https://static-cdn.jtvnw.net/banner.png");
  assert.equal(Core.safeHttpsUrl("//cdn.7tv.app/emote/1/2x.webp"), "https://cdn.7tv.app/emote/1/2x.webp");
  assert.equal(Core.safeHttpsUrl("http://example.com/a.png"), "");
  assert.equal(Core.safeHttpsUrl("javascript:alert(1)"), "");
  assert.equal(Core.safeHttpsUrl(""), "");
});

test("analiza emotes de 7TV, BTTV y FFZ", () => {
  const sevenTv = Core.parseEmoteSet("7TV", {
    emote_set: {
      emotes: [
        {
          name: "CAT",
          data: {
            name: "catJAM",
            owner: { display_name: "Ana" },
            host: { url: "//cdn.7tv.app/emote/1", files: [{ name: "1x.webp" }, { name: "2x.webp" }, { name: "4x.webp" }] }
          }
        },
        { name: "broken", data: {} }
      ]
    }
  }, true);
  assert.deepEqual(sevenTv, [[
    "CAT",
    { src: "https://cdn.7tv.app/emote/1/2x.webp", large: "https://cdn.7tv.app/emote/1/4x.webp", owner: "Ana", original: "catJAM" }
  ]]);

  const bttv = Core.parseEmoteSet("BTTV", {
    channelEmotes: [{ id: "abc", code: "PepeD", user: { displayName: "Josh" } }],
    sharedEmotes: [{ id: "def", code: "KEKW" }]
  }, true);
  assert.deepEqual(bttv, [
    ["PepeD", { src: "https://cdn.betterttv.net/emote/abc/2x.webp", large: "https://cdn.betterttv.net/emote/abc/3x.webp", owner: "Josh" }],
    ["KEKW", { src: "https://cdn.betterttv.net/emote/def/2x.webp", large: "https://cdn.betterttv.net/emote/def/3x.webp", owner: "" }]
  ]);

  const ffz = Core.parseEmoteSet("FFZ", {
    default_sets: [3],
    sets: {
      3: {
        emoticons: [{ name: "OMEGALUL", urls: { 1: "//cdn.frankerfacez.com/1", 2: "//cdn.frankerfacez.com/2", 4: "//cdn.frankerfacez.com/4" }, owner: { display_name: "Mod" } }]
      }
    }
  }, false);
  assert.deepEqual(ffz, [[
    "OMEGALUL",
    { src: "https://cdn.frankerfacez.com/2", large: "https://cdn.frankerfacez.com/4", owner: "Mod" }
  ]]);
});

test("detecta proveedor y URL grande de emotes del DOM", () => {
  assert.deepEqual(Core.domEmoteInfo("https://cdn.7tv.app/emote/1/2x.webp"), {
    provider: "7TV", scope: "", large: "https://cdn.7tv.app/emote/1/4x.webp"
  });
  assert.deepEqual(Core.domEmoteInfo("https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0"), {
    provider: "Twitch", scope: "Emote de Twitch", large: "https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/3.0"
  });
});

test("convierte marcas de tiempo de seekbar a segundos", () => {
  assert.equal(Core.parseClockTime("00:00:00"), 0);
  assert.equal(Core.parseClockTime("11:59"), 719);
  assert.equal(Core.parseClockTime("01:59:11"), 7151);
  assert.equal(Core.parseClockTime("LIVE"), null);
  assert.equal(Core.parseClockTime(""), null);
});

test("detecta estado del Stream Rewind oficial con histéresis", () => {
  assert.deepEqual(Core.nativeRewindState({ current: 3595, duration: 3600, jumpToLive: false }, false), {
    rewinding: false, offset: 3595
  });
  assert.deepEqual(Core.nativeRewindState({ current: 3580, duration: 3600, jumpToLive: false }, false), {
    rewinding: true, offset: 3580
  });
  assert.deepEqual(Core.nativeRewindState({ current: 3592, duration: 3600, jumpToLive: false }, true), {
    rewinding: true, offset: 3592
  });
  assert.deepEqual(Core.nativeRewindState({ current: 3597, duration: 3600, jumpToLive: false }, true), {
    rewinding: false, offset: 3597
  });
  assert.deepEqual(Core.nativeRewindState({ current: 3590, duration: 3600, jumpToLive: true }, false), {
    rewinding: true, offset: 3590
  });
  assert.deepEqual(Core.nativeRewindState({ current: 1200, duration: null, jumpToLive: true }, false), {
    rewinding: true, offset: 1200
  });
  assert.deepEqual(Core.nativeRewindState({ current: 0, duration: null, playedPct: 45, jumpToLive: false }, false), {
    rewinding: true, offset: 0
  });
  assert.deepEqual(Core.nativeRewindState({ current: 1200, duration: null, playedPct: 100, jumpToLive: false }, false), {
    rewinding: false, offset: 1200
  });
  // Caso real del Stream Rewind oficial: sin reloj visible aún, pero con barra al 77.56% y botón "Ir al directo"
  assert.deepEqual(Core.nativeRewindState({ current: null, duration: 8000, playedPct: 77.5614, jumpToLive: true }, false), {
    rewinding: true, offset: 6204
  });
});

const sevenTvEmote = (name, id, original = name) => ({
  id, name, data: { name: original, owner: { display_name: "Autor" }, host: { url: `//cdn.7tv.app/emote/${id}`, files: [{ name: "1x.webp" }, { name: "2x.webp" }, { name: "4x.webp" }, { name: "2x.avif" }] } }
});

test("aplica altas, bajas y cambios de nombre de 7TV en directo", () => {
  const emotes = new Map(Core.parseEmoteSet("7TV", { emote_set: { emotes: [sevenTvEmote("Viejo", "A"), sevenTvEmote("Otro", "B")] } }, true));
  assert.equal(Core.applySevenTvUpdate(emotes, { pushed: [{ key: "emotes", index: 2, type: "object", old_value: null, value: sevenTvEmote("Nuevo", "C") }] }), true);
  assert.deepEqual(emotes.get("Nuevo"), {
    src: "https://cdn.7tv.app/emote/C/2x.webp", large: "https://cdn.7tv.app/emote/C/4x.webp", owner: "Autor", original: ""
  });
  Core.applySevenTvUpdate(emotes, { updated: [{ key: "emotes", old_value: sevenTvEmote("Otro", "B"), value: sevenTvEmote("Alias", "B", "Otro") }] });
  assert.equal(emotes.has("Otro"), false);
  assert.equal(emotes.get("Alias").original, "Otro");
  // Sustitución en un mismo evento: el nombre queda para el emote nuevo.
  Core.applySevenTvUpdate(emotes, {
    pushed: [{ key: "emotes", value: sevenTvEmote("Viejo", "D") }], pulled: [{ key: "emotes", old_value: sevenTvEmote("Viejo", "A") }]
  });
  assert.equal(emotes.get("Viejo").src, "https://cdn.7tv.app/emote/D/2x.webp");
  assert.equal(Core.applySevenTvUpdate(emotes, { updated: [{ key: "name", old_value: "a", value: "b" }] }), false);
  assert.equal(Core.applySevenTvUpdate(emotes, undefined), false);
  assert.deepEqual([...emotes.keys()].sort(), ["Alias", "Nuevo", "Viejo"]);
});

test("detecta el cambio de set activo de 7TV", () => {
  assert.equal(Core.changesSevenTvSet({ updated: [{ key: "connections", index: 0, nested: true, value: [{ key: "emote_set", value: { id: "X" } }] }] }), true);
  assert.equal(Core.changesSevenTvSet({ updated: [{ key: "style", value: [{ key: "paint_id", value: "X" }] }] }), false);
  assert.equal(Core.changesSevenTvSet(undefined), false);
});

test("aplica los eventos de emotes de BTTV en directo", () => {
  const emotes = new Map();
  assert.equal(Core.applyBttvEvent(emotes, "emote_create", { emote: { id: "1", code: "Hola", user: { displayName: "Ana" } } }), true);
  assert.equal(emotes.get("Hola").src, "https://cdn.betterttv.net/emote/1/2x.webp");
  Core.applyBttvEvent(emotes, "emote_update", { emote: { id: "1", code: "Adios" } });
  assert.deepEqual([...emotes.keys()], ["Adios"]);
  assert.equal(emotes.get("Adios").owner, "Ana");
  assert.equal(Core.applyBttvEvent(emotes, "lookup_user", { emote: { id: "1" } }), false);
  assert.equal(Core.applyBttvEvent(emotes, "emote_delete", { emoteId: "9" }), false);
  assert.equal(Core.applyBttvEvent(emotes, "emote_delete", { emoteId: "1" }), true);
  assert.equal(emotes.size, 0);
});
