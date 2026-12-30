// Modal de carta compartido entre las dos apps. Requiere en el DOM:
//   <div id="cardModal"><div class="modal-box"><button id="modalClose">✕</button><div id="modalBody"></div></div></div>
// Cada página lo configura con window.cardModal.configure({ printings, actions, onChange }):
//   printings(name) -> [{scryfallId, setCode, setName?, collectorNumber, foil, qty}] copias que TIENES
//   actions(name)   -> [{label, cls, on, run}] botones de estado (CM / pedida / proxy...)
//   onChange()      -> re-render de la lista de fondo tras una acción
//   locations(name) -> {decks:[{name, qty}], binders:[{name, qty}]} dónde está cada copia (opcional)
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const cache = {}; // sid|name -> objeto Scryfall
  const prices = {}; // scryfallId -> {n, f} precio EUR de esa edición
  // El enlace de Scryfall lleva referrer/utm de afiliado; el cortafuegos de Cardmarket puede bloquearlo.
  // Igual que hace el escáner: se quitan y queda el enlace limpio al producto.
  const cleanCmUrl = (url) => {
    try { const u = new URL(url); ["referrer", "utm_campaign", "utm_medium", "utm_source"].forEach((k) => u.searchParams.delete(k)); return u.toString(); }
    catch (_) { return url; }
  };
  const isSell = (b) => !!b && b.trim().toLowerCase() === "a vender";
  const eur = (v) => v.toFixed(2).replace(".", ",") + "€";
  const copyPrice = (p) => { const pr = prices[p.scryfallId]; return pr ? (p.foil ? (pr.f || pr.n) : (pr.n || pr.f)) : null; };
  // Precio de cada edición que tienes (por Scryfall ID, no por nombre: por nombre sale una edición cualquiera).
  async function loadPrices(prints) {
    const ids = [...new Set(prints.map((p) => p.scryfallId))].filter((id) => id && !prices[id]);
    for (let i = 0; i < ids.length; i += 75) {
      try {
        const res = await fetch("https://api.scryfall.com/cards/collection", {
          method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ identifiers: ids.slice(i, i + 75).map((id) => ({ id })) }),
        });
        if (res.ok) ((await res.json()).data || []).forEach((c) => { prices[c.id] = { n: parseFloat(c.prices?.eur) || 0, f: parseFloat(c.prices?.eur_foil) || 0 }; });
      } catch (_) {}
    }
  }
  let current = null;
  let ctx = { printings: () => [], actions: () => [], onChange: null };

  let histPushed = false; // hay una entrada de historial propia del modal

  function hide() { current = null; const m = $("cardModal"); if (m) m.classList.add("hidden"); }
  // Cerrar con ✕/fondo/Esc: deshace la entrada de historial (popstate hará el hide).
  function close() { if (histPushed) history.back(); else hide(); }
  // Llamado por la página en su popstate: si el modal estaba abierto, lo cierra y consume el "atrás".
  function consumePop() { if (histPushed) { histPushed = false; hide(); return true; } return false; }

  async function open(name) {
    current = name;
    $("cardModal").classList.remove("hidden");
    if (!histPushed) { try { history.pushState({ mtgModal: 1 }, ""); histPushed = true; } catch (_) {} }
    $("modalBody").innerHTML = `<div class="empty"><div class="big">⏳</div><div>Cargando ${esc(name)}…</div></div>`;
    const prints = ctx.printings(name) || [];
    const sid = prints[0]?.scryfallId || null; // la foto de TU copia
    const key = sid || name;
    let card = cache[key];
    if (!card) {
      try {
        const url = sid
          ? `https://api.scryfall.com/cards/${encodeURIComponent(sid)}`
          : `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(name)}`;
        const res = await fetch(url);
        if (res.ok) { card = await res.json(); cache[key] = card; }
      } catch (_) {}
    }
    if (current !== name) return;
    render(name, card);
    // Precios por edición: llegan después y se repinta (sin bloquear la ficha).
    if (prints.some((p) => !prices[p.scryfallId])) {
      await loadPrices(prints);
      if (current === name && $("modalVersions")) render(name, card);
    }
  }

  function render(name, card) {
    const prints = ctx.printings(name) || [];
    const faces = card && card.card_faces ? card.card_faces : null;
    const img = card ? (card.image_uris?.normal || faces?.[0]?.image_uris?.normal || "") : "";
    const cost = card ? (card.mana_cost || (faces || []).map((f) => f.mana_cost).filter(Boolean).join("  //  ")) : "";
    const type = card ? (card.type_line || "") : "";
    const text = card ? (card.oracle_text || (faces || []).map((f) => `${f.name}\n${f.oracle_text || ""}`).join("\n\n—\n\n")) : "";
    const cmUrl = cleanCmUrl(card?.purchase_uris?.cardmarket || `https://www.cardmarket.com/en/Magic/Products/Search?searchString=${encodeURIComponent(name)}`);
    const sfUrl = card?.scryfall_uri || `https://scryfall.com/search?q=${encodeURIComponent('!"' + name + '"')}`;
    const actions = ctx.actions(name) || [];
    const loc = ctx.locations ? ctx.locations(name) : null;
    const sum = (a) => a.reduce((s, x) => s + x.qty, 0);
    const chipList = (arr, icon) => arr.map((o) => `<span class="chip${isSell(o.name) ? " chip-sell" : ""}">${isSell(o.name) ? "🏷️" : icon} ${esc(o.name)}${o.qty > 1 ? " ×" + o.qty : ""}</span>`).join("");
    const locHtml = loc ? `
        <div class="modal-loc">
          <div class="loc-row"><b>🗂️ En mazos: ${sum(loc.decks)}</b>${loc.decks.length ? `<div class="chips">${chipList(loc.decks, "🗂️")}</div>` : ""}</div>
          <div class="loc-row"><b>📦 En carpetas: ${sum(loc.binders)}</b>${loc.binders.length ? `<div class="chips">${chipList(loc.binders, "📦")}</div>` : ""}</div>
        </div>` : "";
    const edHtml = prints.length ? `
        <div class="modal-eds">${prints.map((p) => { const pr = copyPrice(p); return `
          <div class="ed-row${p.sellQty ? " sell" : ""}"><span>${p.sellQty ? "🏷️ " : ""}${esc((p.setCode || "?").toUpperCase())}${p.collectorNumber ? " #" + esc(p.collectorNumber) : ""}${p.language ? " · " + esc(p.language) : ""}${p.foil ? " ✨" : ""} ×${p.qty}${p.sellQty ? ` <span class="ed-sell-note">${p.sellQty} en a vender</span>` : ""}</span><b>${pr == null ? "…" : pr ? eur(pr) : "–"}</b></div>`; }).join("")}
        </div>` : "";

    $("modalBody").innerHTML = `
      ${img ? `<img class="modal-img" src="${img}" alt="${esc(name)}" onerror="this.style.display='none'" />`
            : `<img class="modal-img" data-name="${esc(name)}" ${prints[0] ? `data-sid="${esc(prints[0].scryfallId)}"` : ""} src="${window.mtgImg ? window.mtgImg.placeholder : ""}" alt="${esc(name)}" />`}
      <div class="modal-info">
        <div class="modal-name"><span>${esc(name)}</span>${cost ? `<span class="modal-cost">${esc(cost)}</span>` : ""}</div>
        ${type ? `<div class="modal-type">${esc(type)}</div>` : ""}
        ${text ? `<div class="modal-text">${esc(text)}</div>` : ""}
        ${locHtml}
        ${edHtml}
        ${actions.length ? `<div class="modal-actions">${actions.map((a, i) => `<button class="${a.cls}${a.on ? " on" : ""}" data-i="${i}">${a.label}</button>`).join("")}</div>` : ""}
        ${prints.length ? `<button class="btn secondary" id="modalVersions" style="margin-top:10px;">🃏 Versiones que tienes (${prints.length})</button>` : ""}
        <div class="modal-links">
          <a href="${cmUrl}" target="_blank" rel="noopener">🛒 Cardmarket ↗</a>
          <a href="${sfUrl}" target="_blank" rel="noopener">🔎 Scryfall ↗</a>
        </div>
      </div>`;
    if (window.mtgImg) window.mtgImg.load($("modalBody"));
    $("modalBody").querySelectorAll(".modal-actions button").forEach((b) => {
      b.onclick = () => { actions[+b.dataset.i].run(); if (ctx.onChange) ctx.onChange(); render(name, card); };
    });
    const vb = $("modalVersions");
    if (vb) vb.onclick = () => renderVersions(name, card);
  }

  function renderVersions(name, card) {
    const prints = ctx.printings(name) || [];
    $("modalBody").innerHTML = `
      <button class="btn secondary" id="modalBack" style="margin-bottom:12px;">‹ Volver a la carta</button>
      <div class="modal-name"><span>${esc(name)}</span></div>
      <div class="meta" style="margin-bottom:10px;">${prints.length} versión(es) en tu colección</div>
      <div class="ver-grid">
        ${prints.map((p) => `
          <div class="ver${p.sellQty ? " sell" : ""}">
            <img data-sid="${esc(p.scryfallId)}" data-name="${esc(name)}" src="${window.mtgImg ? window.mtgImg.placeholder : ""}" alt="${esc(name)}" />
            <div class="ver-info">${esc((p.setCode || "").toUpperCase())}${p.collectorNumber ? " #" + esc(p.collectorNumber) : ""}${p.language ? " · " + esc(p.language) : ""}${p.foil ? " ✨" : ""} · ×${p.qty}${copyPrice(p) ? " · " + eur(copyPrice(p)) : ""}${p.sellQty ? `<div class="ed-sell-note">🏷️ ${p.sellQty} en a vender</div>` : ""}</div>
          </div>`).join("")}
      </div>`;
    if (window.mtgImg) window.mtgImg.load($("modalBody"));
    $("modalBack").onclick = () => render(name, card);
  }

  function bind() {
    const m = $("cardModal");
    if (!m) return;
    $("modalClose").onclick = close;
    m.onclick = (e) => { if (e.target === m) close(); };
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !m.classList.contains("hidden")) close(); });
  }
  if (document.readyState !== "loading") bind();
  else document.addEventListener("DOMContentLoaded", bind);

  window.cardModal = { configure: (c) => { ctx = { ...ctx, ...c }; }, open, close, consumePop };
})();
