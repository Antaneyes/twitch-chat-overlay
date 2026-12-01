(function () {
  "use strict";

  const T = globalThis.__tco;
  if (!T) return;
  const { Core, CONSTANTS, state, trimCollection } = T;

  // ---------- Ficha de usuario ----------

  // Como la tarjeta de Twitch al pulsar un nombre: banner, avatar, insignias,
  // antigüedad de la cuenta, seguidores y su historial (el nombre abre el perfil).
  function openUserCard(nameElement) {
    const message = nameElement.closest(".tco-message")?._tcoMessage;
    const login = (message?.login || "").toLowerCase();
    if (!/^[a-z0-9_]{1,25}$/.test(login)) return;
    if (state.userCard?.dataset.login === login) { closeUserCard(); return; }
    closeUserCard();
    T.hideEmoteTooltip();
    const card = document.createElement("div");
    card.id = "tco-user-card";
    card.dataset.login = login;
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", `Perfil de ${message.displayName}`);
    card.innerHTML = `
      <div class="tco-card-banner"></div>
      <button type="button" class="tco-card-close" title="Cerrar">×</button>
      <div class="tco-card-head"><img class="tco-card-avatar" alt=""><div>
        <a class="tco-card-name" target="_blank" rel="noopener noreferrer"></a>
        <div class="tco-card-badges"></div></div></div>
      <div class="tco-card-info"></div>
      <div class="tco-card-divider"></div>
      <div class="tco-card-history"><span class="tco-history-empty">Todavía no hay mensajes suyos.</span></div>`;
    card.querySelector(".tco-card-divider").textContent = state.vodId ? "Mensajes en este vídeo" : "Mensajes en este chat";
    const name = card.querySelector(".tco-card-name");
    name.textContent = message.displayName;
    name.href = `https://www.twitch.tv/${login}`;
    name.title = "Abrir perfil";
    const badges = nameElement.closest(".tco-message").querySelector(".tco-badges");
    if (badges) card.querySelector(".tco-card-badges").append(...[...badges.children].map((badge) => {
      const copy = badge.cloneNode();
      copy._tcoEmote = badge._tcoEmote;
      return copy;
    }));
    card.querySelector(".tco-card-close").addEventListener("click", closeUserCard);
    const imageSelector = ".tco-badge, .tco-emote";
    card.addEventListener("mouseover", (event) => { const image = event.target.closest?.(imageSelector); if (image) T.showEmoteTooltip(image); });
    card.addEventListener("mouseout", (event) => { if (event.target.closest?.(imageSelector)) T.hideEmoteTooltip(); });
    card.querySelector(".tco-card-history").addEventListener("click", (event) => {
      const row = event.target.closest(".tco-history-row");
      if (row) T.jumpToMessage(row.dataset.messageId);
    });
    state.userCard = card;
    (document.fullscreenElement || document.body).append(card);
    for (const entry of state.userHistory.get(login) || []) appendHistoryRow(card, entry);
    card._tcoAnchor = nameElement.getBoundingClientRect();
    placeUserCard();
    document.addEventListener("pointerdown", closeUserCardOutside, true);
    loadUserCard(card, login);
  }

  // Se recoloca al llegar los datos, porque la ficha crece.
  function placeUserCard() {
    const card = state.userCard;
    if (!card) return;
    const anchor = card._tcoAnchor;
    const box = card.getBoundingClientRect();
    const left = Math.min(Math.max(8, anchor.left), innerWidth - box.width - 8);
    const below = anchor.bottom + 6;
    card.style.left = `${left}px`;
    const top = below + box.height <= innerHeight - 8 ? below : anchor.top - box.height - 6;
    card.style.top = `${Math.max(8, Math.min(top, innerHeight - box.height - 8))}px`;
  }

  async function loadUserCard(card, login) {
    const info = card.querySelector(".tco-card-info");
    info.textContent = "Cargando…";
    try {
      const response = await fetch("https://gql.twitch.tv/gql", {
        method: "POST",
        headers: CONSTANTS.GQL_HEADERS,
        body: JSON.stringify({
          query: "query($login: String!) { user(login: $login) { profileImageURL(width: 70) bannerImageURL createdAt description followers { totalCount } } }",
          variables: { login }
        })
      });
      const user = (await response.json())?.data?.user;
      if (state.userCard !== card) return;
      if (!user) { info.textContent = "No se ha encontrado la cuenta."; return; }
      const avatarUrl = Core.safeHttpsUrl(user.profileImageURL);
      if (avatarUrl) card.querySelector(".tco-card-avatar").src = avatarUrl;
      const bannerUrl = Core.safeHttpsUrl(user.bannerImageURL);
      if (bannerUrl) card.querySelector(".tco-card-banner").style.backgroundImage = `url("${bannerUrl}")`;
      const lines = [];
      if (user.createdAt) {
        const created = new Date(user.createdAt).toLocaleDateString(navigator.language || "es-ES", { day: "numeric", month: "long", year: "numeric" });
        lines.push(`Cuenta creada el ${created}`);
      }
      const followers = user.followers?.totalCount;
      if (Number.isFinite(followers)) lines.push(`${followers.toLocaleString(navigator.language || "es-ES")} ${followers === 1 ? "seguidor" : "seguidores"}`);
      info.replaceChildren(...lines.map((text) => {
        const line = document.createElement("span");
        line.textContent = text;
        return line;
      }));
      if (user.description) {
        const description = document.createElement("p");
        description.textContent = user.description;
        info.append(description);
      }
      placeUserCard();
    } catch (_) {
      if (state.userCard === card) info.textContent = "No se ha podido cargar el perfil.";
    }
  }

  function closeUserCardOutside(event) {
    if (!state.userCard || state.userCard.contains(event.target) || event.target.closest?.(".tco-name")) return;
    closeUserCard();
  }

  function closeUserCard() {
    state.userCard?.remove();
    state.userCard = null;
    document.removeEventListener("pointerdown", closeUserCardOutside, true);
  }

  // ---------- Historial por usuario y avisos ----------

  function showToast(text) {
    if (!state.host) return;
    state.host.querySelector(".tco-toast")?.remove();
    const toast = document.createElement("div");
    toast.className = "tco-toast";
    toast.setAttribute("role", "status");
    toast.textContent = text;
    state.host.append(toast);
    setTimeout(() => toast.remove(), 2500);
  }

  // Guarda los mensajes de cada usuario vistos en esta sesión para la ficha.
  function rememberUserMessage(message) {
    const login = (message.login || "").toLowerCase();
    if (!login) return;
    const entry = { message, at: state.vodId ? null : Date.now() };
    const history = state.userHistory.get(login) || [];
    state.userHistory.delete(login);
    history.push(entry);
    if (history.length > CONSTANTS.MAX_USER_HISTORY) history.shift();
    state.userHistory.set(login, history);
    trimCollection(state.userHistory, 500);
    if (state.userCard?.dataset.login === login) appendHistoryRow(state.userCard, entry, true);
  }

  function formatHistoryTime(entry) {
    if (entry.at) return new Date(entry.at).toLocaleTimeString(navigator.language || "es-ES", { hour: "2-digit", minute: "2-digit" });
    const total = Math.max(0, Math.floor(entry.message.offset || 0));
    const [h, m, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
    return `${h ? `${h}:` : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(s).padStart(2, "0")}`;
  }

  function appendHistoryRow(card, entry, live = false) {
    const list = card.querySelector(".tco-card-history");
    if (!list) return;
    const stuck = list.scrollHeight - list.scrollTop - list.clientHeight < 24;
    const { message } = entry;
    const row = document.createElement("div");
    row.className = "tco-history-row";
    row.dataset.messageId = message.id;
    row.title = "Ver en el chat";
    const time = document.createElement("span");
    time.className = "tco-history-time";
    time.textContent = formatHistoryTime(entry);
    const name = document.createElement("span");
    name.className = "tco-name";
    name.style.color = message.color;
    name.textContent = `${message.displayName}:`;
    const body = document.createElement("span");
    T.renderBody(body, message);
    row.append(time, name, document.createTextNode(" "), body);
    T.renderBadges(row, message);
    list.querySelector(".tco-history-empty")?.remove();
    list.append(row);
    if (list.children.length > CONSTANTS.MAX_USER_HISTORY) list.firstElementChild.remove();
    if (!live || stuck) list.scrollTop = list.scrollHeight;
  }

  Object.assign(T, { openUserCard, closeUserCard, rememberUserMessage, showToast });
})();
