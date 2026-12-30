// ── Estado ────────────────────────────────────────────────────────────────
const BASICS = new Set(["Plains", "Island", "Swamp", "Mountain", "Forest", "Wastes",
  "Snow-Covered Plains", "Snow-Covered Island", "Snow-Covered Swamp", "Snow-Covered Mountain", "Snow-Covered Forest"]);
const COLLECTION_KEY = "mtg-collection-v1";   // {name: totalQty} (compat)
const COLLECTION_DATA_KEY = "mtg-collection-data-v1"; // {byName, deckFolders, pool, printings}
const ORDERS_KEY = "mtg-orders-v1";           // {cardName: true} cartas pedidas
const CARDMARKET_KEY = "mtg-cardmarket-v1";   // {cardName: qty} lista para comprar en Cardmarket
const PROXIES_KEY = "mtg-proxies-v1";         // {deckName: {cardName: true}} proxies por mazo
const DECK_ORDER_KEY = "mtg-deck-order-v1";   // [deckName] orden manual de la lista de mazos

let decksData = null;       // { generatedAt, decks: [{name, manaboxFolder, commander, cards:[{name, quantity, type}]}] }
let collection = {};        // cardName -> copias poseídas (total, todos los binders no-list)
let deckFolders = {};       // folderName -> { cardName: qty }  (Binder Type = deck)
let binders = {};           // binderName -> { cardName: qty } (Binder Type != deck y != list)
let pool = {};              // cardName -> qty en binders NO-deck (agregado; deriva de binders)
let printings = [];         // [{scryfallId, name, foil, qty, setCode, collectorNumber, purchasePrice}]
let orders = {};            // cardName -> true (marcada como pedida)
let cardmarket = {};        // cardName -> qty (en la lista de compra de Cardmarket)
let proxies = {};           // deckName -> { cardName: true } (proxy en ese mazo)
let selected = new Set();   // selección actual en la vista "Faltan"
let selectionMode = false;  // true tras mantener pulsado: los taps seleccionan
let activeFilters = new Set(); // filtros de estado activos (botones-contador)
let currentDeck = null;
let deckOrder = [];         // [deckName] orden elegido por el usuario (los que más juega arriba)
let reorderMode = false;    // true: la lista muestra ⤒ ▲ ▼ en vez de abrir el mazo

// ── Utilidades ──────────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const norm = (s) => s.trim().toLowerCase();
const hasCollection = () => Object.keys(collection).length > 0;

function loadCollection() {
  try { collection = JSON.parse(localStorage.getItem(COLLECTION_KEY)) || {}; }
  catch { collection = {}; }
  try {
    const d = JSON.parse(localStorage.getItem(COLLECTION_DATA_KEY)) || {};
    deckFolders = d.deckFolders || {};
    binders = d.binders || {};
    pool = d.pool || {};
    printings = d.printings || [];
  } catch { deckFolders = {}; binders = {}; pool = {}; printings = []; }
  try { orders = JSON.parse(localStorage.getItem(ORDERS_KEY)) || {}; } catch { orders = {}; }
  try { cardmarket = JSON.parse(localStorage.getItem(CARDMARKET_KEY)) || {}; } catch { cardmarket = {}; }
  try { proxies = JSON.parse(localStorage.getItem(PROXIES_KEY)) || {}; } catch { proxies = {}; }
  try { deckOrder = JSON.parse(localStorage.getItem(DECK_ORDER_KEY)) || []; } catch { deckOrder = []; }
  if (!Array.isArray(deckOrder)) deckOrder = [];
  buildPrintingsIndex();
}

// Índice nombre -> printings que TIENES (agrupados por scryfallId+foil, qty sumada).
let printingsByName = {};
// Carpeta de ManaBox con lo que ya tienes apartado para vender.
const SELL_BINDER = "a vender";
const isSellBinder = (b) => !!b && b.trim().toLowerCase() === SELL_BINDER;
// Copias de una carta en "a vender" (por carta; funciona aunque las ediciones no sepan su carpeta).
function sellBinderQty(name) {
  const alt = name.split(" // ")[0];
  let q = 0;
  for (const [b, cards] of Object.entries(binders)) if (isSellBinder(b)) q += cards[name] || (alt !== name ? cards[alt] || 0 : 0);
  return q;
}
function buildPrintingsIndex() {
  printingsByName = {};
  for (const p of printings) {
    if (!p.scryfallId) continue;
    const arr = (printingsByName[p.name] = printingsByName[p.name] || []);
    const ex = arr.find((x) => x.scryfallId === p.scryfallId && x.foil === p.foil && (x.language || "") === (p.language || ""));
    const sq = isSellBinder(p.binder) ? p.qty : 0; // copias de esta edición en la carpeta "a vender"
    if (ex) { ex.qty += p.qty; ex.sellQty = (ex.sellQty || 0) + sq; } else arr.push({ ...p, sellQty: sq });
  }
}
function ownedPrintings(name) {
  return printingsByName[name] || printingsByName[name.split(" // ")[0]] || [];
}
const ownedSid = (name) => ownedPrintings(name)[0]?.scryfallId || null;
function saveOrders() {
  localStorage.setItem(ORDERS_KEY, JSON.stringify(orders));
  if (window.mtgSync) window.mtgSync.afterImport();
}
function saveCardmarket() {
  localStorage.setItem(CARDMARKET_KEY, JSON.stringify(cardmarket));
  if (window.mtgSync) window.mtgSync.afterImport();
}
function saveProxies() {
  localStorage.setItem(PROXIES_KEY, JSON.stringify(proxies));
  if (window.mtgSync) window.mtgSync.afterImport();
}
function saveDeckOrder() {
  localStorage.setItem(DECK_ORDER_KEY, JSON.stringify(deckOrder));
  if (window.mtgSync) window.mtgSync.afterImport();
}
// Todos los mazos en el orden manual. Los que aún no tienen sitio (mazos nuevos,
// o si nunca se ha ordenado) van al final con el criterio de antes: más faltantes primero.
function orderedDecks() {
  const pos = new Map(deckOrder.map((n, i) => [n, i]));
  const rest = (a, b) => (deckMissingCount(b) || 0) - (deckMissingCount(a) || 0) || a.name.localeCompare(b.name);
  return decksData.decks.slice().sort((a, b) => {
    const pa = pos.has(a.name), pb = pos.has(b.name);
    if (pa && pb) return pos.get(a.name) - pos.get(b.name);
    if (pa !== pb) return pa ? -1 : 1;
    return rest(a, b);
  });
}
// Guarda el nuevo orden de los mazos visibles. Los que están ocultos por la búsqueda
// o las etiquetas no se mueven: los visibles se recolocan en los huecos que ya ocupaban.
function applyVisibleOrder(newVisible) {
  const all = orderedDecks().map((d) => d.name);
  const vis = new Set(newVisible);
  let k = 0;
  deckOrder = all.map((n) => (vis.has(n) ? newVisible[k++] : n));
  saveDeckOrder();
}

// Arrastrar un mazo por su asa ☰ (ratón y dedo, con Pointer Events).
// El mazo se despega y flota bajo el dedo; un hueco marca dónde caerá al soltar.
// Los eventos se escuchan en window: al mover nodos el navegador suelta la captura del puntero.
function startDeckDrag(e, el, grid) {
  e.preventDefault();
  const rect = el.getBoundingClientRect();
  const offX = e.clientX - rect.left, offY = e.clientY - rect.top;
  let lastX = e.clientX, lastY = e.clientY;
  const before = [...grid.children].map((c) => c.dataset.name).join("|");

  const ph = document.createElement("div");
  ph.className = "deck-placeholder";
  ph.style.height = rect.height + "px";
  grid.insertBefore(ph, el);
  document.body.appendChild(el);
  Object.assign(el.style, { position: "fixed", left: rect.left + "px", top: rect.top + "px",
    width: rect.width + "px", zIndex: 1000, pointerEvents: "none", margin: 0 });
  el.classList.add("dragging");

  const place = () => {
    el.style.left = lastX - offX + "px";
    el.style.top = lastY - offY + "px";
    const over = document.elementFromPoint(lastX, lastY)?.closest(".deck-card, .deck-placeholder");
    if (!over || over === ph || over.parentNode !== grid) return;
    const r = over.getBoundingClientRect();
    const twoCols = getComputedStyle(grid).gridTemplateColumns.split(" ").length > 1;
    const after = twoCols ? lastX > r.left + r.width / 2 : lastY > r.top + r.height / 2;
    grid.insertBefore(ph, after ? over.nextSibling : over);
  };
  // Autodesplazamiento cerca de los bordes, para llegar arriba/abajo del todo.
  const scroller = setInterval(() => {
    const edge = 80, h = window.innerHeight;
    const dy = lastY < edge ? -14 : lastY > h - edge ? 14 : 0;
    if (dy) { window.scrollBy(0, dy); place(); }
  }, 16);

  const move = (ev) => { ev.preventDefault(); lastX = ev.clientX; lastY = ev.clientY; place(); };
  const end = () => {
    clearInterval(scroller);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    el.classList.remove("dragging");
    el.removeAttribute("style");
    grid.insertBefore(el, ph);
    ph.remove();
    const names = [...grid.children].map((c) => c.dataset.name);
    if (names.join("|") !== before) applyVisibleOrder(names);
  };
  window.addEventListener("pointermove", move, { passive: false });
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
}

const isProxy = (deckName, card) => !!(proxies[deckName] && proxies[deckName][card]);
function ownedOf(name) {
  // ManaBox a veces guarda caras dobles como "A // B"; probamos el nombre completo y la cara frontal.
  return collection[name] ?? collection[name.split(" // ")[0]] ?? 0;
}

// ── Parseo CSV (robusto: comillas, comas y saltos de línea dentro de campos) ──
function parseCSV(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ",") { row.push(field); field = ""; }
      else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
      else if (c === "\r") { /* ignore */ }
      else field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function importCSV(text) {
  const rows = parseCSV(text).filter((r) => r.length > 1);
  if (!rows.length) throw new Error("CSV vacío");
  const header = rows[0].map((h) => norm(h));
  const col = (...names) => { for (const n of names) { const i = header.indexOf(n); if (i >= 0) return i; } return -1; };
  const idxName = col("name");
  const idxQty = col("quantity");
  const idxType = col("binder type");
  const idxBinder = col("binder name");
  const idxFoil = col("foil");
  const idxSet = col("set code", "set");
  const idxCn = col("collector number");
  const idxLang = col("language");
  const idxSid = col("scryfall id");
  const idxPrice = col("purchase price", "price");
  if (idxName < 0 || idxQty < 0) throw new Error("No encuentro columnas Name/Quantity. ¿Es un export de ManaBox?");

  const byName = {};
  const folders = {};
  const binderMap = {};
  const poolMap = {};
  const prints = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const name = (r[idxName] || "").trim();
    if (!name) continue;
    const binderType = idxType >= 0 ? norm(r[idxType] || "") : "";
    if (binderType === "list") continue; // wishlists, no son cartas físicas
    const qty = parseInt(r[idxQty], 10) || 0;
    if (qty <= 0) continue;
    const binderName = idxBinder >= 0 ? (r[idxBinder] || "").trim() : "";

    byName[name] = (byName[name] || 0) + qty;
    if (binderType === "deck") {
      (folders[binderName] = folders[binderName] || {});
      folders[binderName][name] = (folders[binderName][name] || 0) + qty;
    } else {
      poolMap[name] = (poolMap[name] || 0) + qty;
      const bn = binderName || "Sin carpeta";
      (binderMap[bn] = binderMap[bn] || {});
      binderMap[bn][name] = (binderMap[bn][name] || 0) + qty;
    }

    const sid = idxSid >= 0 ? (r[idxSid] || "").trim() : "";
    if (sid) {
      prints.push({
        scryfallId: sid,
        name,
        foil: idxFoil >= 0 ? norm(r[idxFoil] || "") === "foil" : false,
        qty,
        setCode: idxSet >= 0 ? (r[idxSet] || "").trim() : "",
        collectorNumber: idxCn >= 0 ? (r[idxCn] || "").trim() : "",
        language: idxLang >= 0 ? (r[idxLang] || "").trim().toUpperCase() : "",
        purchasePrice: idxPrice >= 0 ? parseFloat(r[idxPrice]) || 0 : 0,
        binder: binderName || "Sin carpeta",
        binderType,
      });
    }
  }
  collection = byName;
  deckFolders = folders;
  binders = binderMap;
  pool = poolMap;
  printings = prints;
  buildPrintingsIndex();
  localStorage.setItem(COLLECTION_KEY, JSON.stringify(byName));
  localStorage.setItem(COLLECTION_DATA_KEY, JSON.stringify({ deckFolders: folders, binders: binderMap, pool: poolMap, printings: prints }));
}

// ── Cambios por mazo: Archidekt vs carpeta física del mazo en ManaBox ─────────
//   toAdd:    cartas que pide Archidekt y no están (o faltan) en la carpeta del mazo.
//   toRemove: cartas que están en la carpeta del mazo pero no las pide Archidekt (o sobran).
function changesForDeck(deck) {
  const folder = deckFolders[deck.manaboxFolder || deck.name] || {};
  const target = {};
  deck.cards.forEach((c) => { target[c.name] = c.quantity; });

  const myFolderName = deck.manaboxFolder || deck.name;
  const toAdd = [], toRemove = [];
  for (const c of deck.cards) {
    const have = folder[c.name] || 0;
    if (have < c.quantity) {
      const n = c.quantity - have;
      const inPool = pool[c.name] || 0; // ¿lo tienes suelto en archivador/bundles?
      // Si no hay copia libre, ¿está en otro mazo? Se puede mover de mazo a mazo.
      const inDecks = [];
      for (const [folderName, cards] of Object.entries(deckFolders)) {
        if (folderName === myFolderName) continue;
        const q = cards[c.name] || 0;
        if (q > 0) inDecks.push({ name: folderLabel(folderName), qty: q });
      }
      toAdd.push({ name: c.name, qty: n, type: c.type || "", basic: BASICS.has(c.name), inPool, inDecks });
    }
  }
  for (const [name, have] of Object.entries(folder)) {
    const want = target[name] || 0;
    if (have > want) toRemove.push({ name, qty: have - want, basic: BASICS.has(name) });
  }
  const bySeverity = (a, b) => Number(a.basic) - Number(b.basic) || a.name.localeCompare(b.name);
  toAdd.sort(bySeverity);
  toRemove.sort(bySeverity);
  return { toAdd, toRemove, folderKnown: Object.keys(folder).length > 0 };
}

// Mapa carpeta física de ManaBox -> nombre(s) de mazo(s) que la usan.
let folderToDeckNames = {};
function computeFolderMap() {
  folderToDeckNames = {};
  for (const deck of decksData.decks) {
    const f = deck.manaboxFolder || deck.name;
    (folderToDeckNames[f] = folderToDeckNames[f] || []).push(deck.name);
  }
}
const folderLabel = (folderName) => (folderToDeckNames[folderName] || []).join(" / ") || folderName;
const myFolderOf = (deck) => deckFolders[deck.manaboxFolder || deck.name] || {};

// Para un mazo: cartas que le FALTAN físicamente (las pide Archidekt pero no están
// en su carpeta de ManaBox) y DÓNDE están físicamente:
//   - deckLocs:   en la carpeta de otro(s) mazo(s)
//   - binderLocs: en otra(s) carpeta(s) que no son de mazo (archivador, etc.)
//   - category:   'deck' | 'binder' | 'buy'  (prioridad mazo > carpeta > comprar)
function missingForDeck(deck, includeBasics) {
  const myFolderName = deck.manaboxFolder || deck.name;
  const myFolder = deckFolders[myFolderName] || {};
  const out = [];
  for (const card of deck.cards) {
    if (!includeBasics && BASICS.has(card.name)) continue;
    const have = myFolder[card.name] || 0;
    if (have >= card.quantity) continue;          // está físicamente en este mazo -> no falta
    const needed = card.quantity - have;

    const deckLocs = [];
    for (const [folderName, cards] of Object.entries(deckFolders)) {
      if (folderName === myFolderName) continue;
      const q = cards[card.name] || 0;
      if (q > 0) deckLocs.push({ name: folderLabel(folderName), qty: q });
    }
    const binderLocs = [];
    for (const [binderName, cards] of Object.entries(binders)) {
      const q = cards[card.name] || 0;
      if (q > 0) binderLocs.push({ name: binderName, qty: q });
    }
    const category = deckLocs.length ? "deck" : (binderLocs.length ? "binder" : "buy");
    out.push({ name: card.name, type: card.type || "", needed, deckLocs, binderLocs, category });
  }
  const rank = { deck: 0, binder: 1, buy: 2 };
  out.sort((a, b) => (rank[a.category] - rank[b.category]) || a.name.localeCompare(b.name));
  return out;
}

// Un mazo sin carpeta en ManaBox está EN PROCESO de montaje, no es un mazo que
// no se pueda comparar: simplemente no tiene nada colocado y le falta todo.
const sinCarpeta = (deck) => Object.keys(myFolderOf(deck)).length === 0;

// Nº de cartas que le faltan al mazo.
function deckMissingCount(deck) {
  return missingForDeck(deck, false).length;
}

// Dos cifras por mazo: faltan pero están en otro mazo/carpeta (avail) vs no las tienes (buy).
// Los proxies no cuentan (están resueltos).
function deckCounts(deck) {
  let inDecks = 0, inBinders = 0, buy = 0, missing = 0, proxied = 0, ordered = 0;
  for (const c of missingForDeck(deck, false)) {
    missing++;
    if (isProxy(deck.name, c.name)) proxied++;
    if (orders[c.name] != null) ordered++;
    // El proxy es solo una etiqueta de organización: no descuenta de ningún contador.
    if (c.category === "deck") inDecks++;
    else if (c.category === "binder") inBinders++;
    else buy++;
  }
  return { inDecks, inBinders, buy, missing, proxied, ordered, nuevo: sinCarpeta(deck) };
}

// ── Render ────────────────────────────────────────────────────────────────────
const IMG_PLACEHOLDER = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
function imgUrl(name) {
  return `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(name)}&format=image&version=small`;
}
// <img> que carga vía el cargador robusto (img.js). Si tienes la carta, usa el
// printing de TU colección (data-sid) para que la foto coincida con tu copia física.
function cardImgTag(name, cls) {
  const sid = ownedSid(name);
  return `<img loading="lazy" class="${cls || ""}" data-name="${escapeHtml(name)}"${sid ? ` data-sid="${escapeHtml(sid)}"` : ""} src="${IMG_PLACEHOLDER}" alt="${escapeHtml(name)}" />`;
}

function renderCollectionStatus() {
  const names = Object.keys(collection).length;
  if (!names) {
    $("collectionStatus").textContent = "Sin colección importada todavía. Sin ella, todas las cartas compartidas salen como faltantes.";
    return;
  }
  const total = Object.values(collection).reduce((a, b) => a + b, 0);
  $("collectionStatus").innerHTML = `Colección cargada: <b>${names}</b> cartas distintas (${total} copias). <a href="#" id="reimport">Reimportar</a>`;
  $("reimport").onclick = (e) => { e.preventDefault(); $("csvInput").click(); };
}

let activeTagFilters = new Set();

function renderTagFilters() {
  const wrap = $("tagFilters");
  const allTags = [...new Set(decksData.decks.flatMap((d) => d.tags || []))].sort();
  if (!allTags.length) { wrap.innerHTML = ""; return; }
  wrap.innerHTML = allTags.map((t) =>
    `<span class="chip${activeTagFilters.has(t) ? " active" : ""}" data-tag="${escapeHtml(t)}">🏷️ ${escapeHtml(t)}</span>`).join("");
  wrap.querySelectorAll(".chip").forEach((c) => {
    c.onclick = () => {
      const t = c.dataset.tag;
      activeTagFilters.has(t) ? activeTagFilters.delete(t) : activeTagFilters.add(t);
      renderDecks($("deckSearch").value);
    };
  });
}

function renderDecks(filter = "") {
  try { renderDecksInner(filter); }
  catch (err) {
    // Si algo peta, mejor decirlo que dejar la lista en blanco.
    $("deckGrid").innerHTML = `<div class="empty"><div class="big">⚠️</div>
      <div>Error al listar los mazos:<br>${escapeHtml(err.message)}</div></div>`;
    if (window.mtgSync) window.mtgSync.log(`💥 renderDecks: ${err.message}`, "err");
  }
}

function renderDecksInner(filter = "") {
  renderTagFilters();
  const grid = $("deckGrid");
  grid.innerHTML = "";
  if (!decksData || !Array.isArray(decksData.decks) || !decksData.decks.length) {
    grid.innerHTML = `<div class="empty"><div class="big">📭</div><div>No hay mazos en los datos publicados.</div></div>`;
    if (window.mtgSync) window.mtgSync.log("💥 renderDecks: decksData vacío", "err");
    return;
  }
  const f = norm(filter);
  const decks = orderedDecks()
    .filter((d) => !f || norm(d.name).includes(f))
    .filter((d) => !activeTagFilters.size || (d.tags || []).some((t) => activeTagFilters.has(t)));
  grid.classList.toggle("reordering", reorderMode);

  for (const deck of decks) {
    const cnt = hasCollection() ? deckCounts(deck) : null; // null = sin colección importada
    let badge;
    if (cnt == null) badge = `<div class="badge">–</div>`;
    else if (!cnt.missing) badge = `<div class="badge zero" title="Completo con cartas reales">✓</div>`;
    else {
      const nuevo = cnt.nuevo
        ? `<span class="bp nuevo" title="Sin montar: todavía no tiene carpeta en ManaBox">🧱 sin montar</span>` : "";
      // Jugable con proxies: la marca se AÑADE a los contadores, no los sustituye.
      const proxyOk = cnt.proxied === cnt.missing
        ? `<span class="bp proxyok" title="Jugable ya: lo que falta está cubierto con proxies">🎭✓</span>` : "";
      const orderedPill = cnt.ordered
        ? `<span class="bp ordered" title="Pedidas: en camino">🚚 ${cnt.ordered}</span>` : "";
      badge = `<div class="badge-pair">${nuevo}${proxyOk}${orderedPill}
        <span class="bp avail" title="Faltan: están en otro mazo">🗂️ ${cnt.inDecks}</span>
        <span class="bp binder" title="Faltan: están en otra carpeta (no mazo)">📦 ${cnt.inBinders}</span>
        <span class="bp buy" title="No las tienes: por comprar">🛒 ${cnt.buy}</span>
      </div>`;
    }
    const el = document.createElement("div");
    el.className = "deck-card";
    const dtags = (deck.tags || []).length
      ? `<div class="dtags">${deck.tags.map((t) => `<span class="dtag">🏷️ ${escapeHtml(t)}</span>`).join("")}</div>` : "";
    el.innerHTML = `
      <div class="info">
        <div class="name">${escapeHtml(deck.name)}</div>
        <div class="sub">${deck.commander ? "👑 " + escapeHtml(deck.commander) : deck.cards.length + " cartas"}</div>
        ${dtags}
      </div>
      ${badge}`;
    el.dataset.name = deck.name;
    if (reorderMode) {
      const h = document.createElement("div");
      h.className = "drag-handle";
      h.title = "Arrastra para colocar el mazo";
      h.textContent = "☰";
      h.onpointerdown = (e) => startDeckDrag(e, el, grid);
      el.prepend(h);
    } else {
      el.onclick = () => openDeck(deck);
    }
    grid.appendChild(el);
  }
}

let lastMissingList = []; // faltantes visibles actuales (para Cardmarket / pedidas)

// Predicado de cada filtro de estado para una carta del mazo actual.
function matchFilter(key, c, dn) {
  if (key === "deck") return c.category === "deck";
  if (key === "binder") return c.binderLocs.length > 0; // en alguna carpeta, aunque también esté en otro mazo
  if (key === "buy") return c.category === "buy"; // proxy es solo una etiqueta: no excluye de comprar
  if (key === "nospare") return c.deckLocs.length > 0 && c.binderLocs.length === 0; // en otro mazo y sin suelta
  if (key === "proxy") return isProxy(dn, c.name);
  if (key === "pedida") return orders[c.name] != null;
  if (key === "cardmarket") return cardmarket[c.name] != null;
  return true;
}

function renderConflicts() {
  const includeBasics = $("basicsToggle").checked;
  const filter = norm($("cardSearch").value);
  const dn = currentDeck.name;
  let scoped = missingForDeck(currentDeck, includeBasics);
  if (filter) scoped = scoped.filter((c) => norm(c.name).includes(filter));
  // Filtros activos (unión): si hay alguno, muestra las que cumplan alguno.
  let list = activeFilters.size
    ? scoped.filter((c) => [...activeFilters].some((k) => matchFilter(k, c, dn)))
    : scoped;
  lastMissingList = list;

  const wrap = $("conflictList");
  $("selectionBar").classList.add("hidden");
  if (!hasCollection()) {
    wrap.innerHTML = `<div class="empty"><div class="big">📦</div>
      <div>Importa tu colección de ManaBox para ver qué cartas le faltan a este mazo y en cuáles están.</div>
      <button class="btn" style="margin-top:16px;max-width:280px" onclick="document.getElementById('csvInput').click()">Importar colección (CSV)</button></div>`;
    return;
  }
  if (!scoped.length) {
    wrap.innerHTML = `<div class="empty"><div class="big">✅</div>
      <div>No le falta ninguna carta a este mazo: todo está en su carpeta física.</div></div>`;
    return;
  }

  // Contadores (sobre el conjunto buscado, antes de aplicar filtros de estado) = botones-filtro.
  const FILTERS = [
    { key: "deck", label: "🗂️ En otros mazos" },
    { key: "nospare", label: "🔒 Sin copia libre" },
    { key: "binder", label: "📦 En otra carpeta" },
    { key: "buy", label: "🛒 Por comprar" },
    { key: "proxy", label: "🎭 Con proxy" },
    { key: "pedida", label: "🛒 Pedidas" },
    { key: "cardmarket", label: "📋 Cardmarket" },
  ];
  const summary = `<div class="summary">` + FILTERS.map((f) => {
    const n = scoped.filter((c) => matchFilter(f.key, c, dn)).length;
    const active = activeFilters.has(f.key) ? " active" : "";
    return `<button type="button" class="s-item${active}" data-f="${f.key}">${f.label} <b>${n}</b></button>`;
  }).join("") + `</div>`;

  // Cartas de ESTE mazo marcadas para Cardmarket (para copiarlas solas).
  const cmInDeck = missingForDeck(currentDeck, true).filter((c) => cardmarket[c.name] != null);
  const cmBtn = cmInDeck.length
    ? `<button type="button" class="btn secondary" id="copyDeckCM" style="margin-bottom:12px;">📋 Copiar lista Cardmarket de este mazo (${cmInDeck.length})</button>`
    : "";

  // Sin carpeta en ManaBox el mazo está sin montar: se avisa y se sigue, que lo
  // que importa es justo esto — qué hay que comprar y qué está en otra carpeta.
  const aviso = sinCarpeta(currentDeck)
    ? `<div class="aviso-nuevo">🧱 <b>Sin montar.</b> Todavía no tiene carpeta
        “${escapeHtml(currentDeck.manaboxFolder || currentDeck.name)}” en ManaBox, así que
        le faltan las ${scoped.length} cartas. Abajo tienes cuáles puedes mover desde otra
        carpeta, cuáles están metidas en otros mazos y cuáles hay que comprar.</div>`
    : "";

  const hint = selectionMode
    ? `<div class="hint">Modo selección: toca para marcar · ✕ para salir</div>`
    : `<div class="hint">Toca una carta para verla · mantén pulsado para seleccionar</div>`;

  const rowsHtml = list.length
    ? list.map((c) => {
    const proxy = isProxy(dn, c.name);
    const icon = c.category === "deck" ? "🗂️" : c.category === "binder" ? "📦" : "🛒";
    let locHtml = "";
    if (c.deckLocs.length) locHtml += `<div class="loc-sec"><span class="loc-h">🗂️ mazo:</span>${chipsHtml(c.deckLocs)}</div>`;
    if (c.binderLocs.length) locHtml += `<div class="loc-sec"><span class="loc-h">📦 carpetas:</span>${chipsHtml(c.binderLocs)}</div>`;
    if (c.category === "buy" && !c.deckLocs.length && !c.binderLocs.length) locHtml = `<div class="c-counts"><span class="loc bad">🛒 No la tienes — por comprar</span></div>`;

    const isOrdered = orders[c.name] != null;
    const inCM = cardmarket[c.name] != null;
    // Proxy diferenciado: ¿tienes la carta real en algún sitio de la colección?
    const proxyBadge = proxy
      ? (ownedOf(c.name) > 0
          ? ' <span class="prx-badge has">🎭 proxy · tienes la real</span>'
          : ' <span class="prx-badge none">🎭 proxy · sin real</span>')
      : "";
    const badges = proxyBadge +
      (isOrdered ? ' <span class="ord-badge">🛒 pedida</span>' : "") +
      (inCM ? ' <span class="cm-badge">📋 Cardmarket</span>' : "");
    return `
    <div class="conflict${isOrdered ? " ordered" : ""}${proxy ? " proxied" : ""}${selected.has(c.name) ? " selected" : ""}" data-card="${escapeHtml(c.name)}">
      <span class="sel-check">✓</span>
      ${cardImgTag(c.name)}
      <div class="c-info">
        <div class="c-name">${icon} ${escapeHtml(c.name)}${c.needed > 1 ? ` ×${c.needed}` : ""}${badges}${c.type ? ` <span class="meta">· ${escapeHtml(c.type)}</span>` : ""}</div>
        ${locHtml}
      </div>
    </div>`;
      }).join("")
    : `<div class="empty"><div class="muted">Sin cartas con los filtros activos.</div></div>`;

  wrap.innerHTML = aviso + summary + cmBtn + hint + rowsHtml;
  if (window.mtgImg) window.mtgImg.load(wrap);

  const cmb = $("copyDeckCM");
  if (cmb) cmb.onclick = async (e) => {
    e.stopPropagation();
    const text = cmInDeck
      .map((c) => `${cardmarket[c.name] || c.needed || 1} ${c.name}`)
      .sort((a, b) => a.localeCompare(b))
      .join("\n");
    try { await navigator.clipboard.writeText(text); alert(`📋 Copiadas ${cmInDeck.length} cartas de “${currentDeck.name}”. Pégalas en Cardmarket → Want List.`); }
    catch { prompt("Copia esta lista para Cardmarket:", text); }
  };

  wrap.querySelectorAll(".s-item").forEach((b) => {
    b.onclick = () => {
      const k = b.dataset.f;
      activeFilters.has(k) ? activeFilters.delete(k) : activeFilters.add(k);
      renderConflicts();
    };
  });
  // Tap = abrir carta; mantener pulsado = seleccionar (y entrar en modo selección).
  wrap.querySelectorAll(".conflict").forEach((row) => {
    const name = row.dataset.card;
    let timer = null, longPressed = false, sx = 0, sy = 0;
    const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
    row.addEventListener("pointerdown", (e) => {
      longPressed = false; sx = e.clientX; sy = e.clientY;
      timer = setTimeout(() => { longPressed = true; selectionMode = true; toggleSelectRow(row, name); if (navigator.vibrate) navigator.vibrate(25); }, 420);
    });
    row.addEventListener("pointerup", cancel);
    row.addEventListener("pointerleave", cancel);
    row.addEventListener("pointercancel", cancel);
    // Solo cancela si hay movimiento REAL (scroll); el temblor del dedo no cuenta.
    row.addEventListener("pointermove", (e) => { if (Math.hypot(e.clientX - sx, e.clientY - sy) > 12) cancel(); });
    row.addEventListener("contextmenu", (e) => e.preventDefault()); // que el menú nativo no robe la pulsación larga
    row.addEventListener("click", () => {
      if (longPressed) { longPressed = false; return; }
      if (selectionMode) toggleSelectRow(row, name);
      else openCardModal(name);
    });
  });
  // "+N más": al pulsar, muestra el resto de chips ocultos (sin activar la fila).
  wrap.querySelectorAll(".chip.more").forEach((m) => {
    m.onclick = (e) => { e.stopPropagation(); const hidden = m.nextElementSibling; if (hidden) hidden.classList.remove("hidden"); m.remove(); };
  });
  updateSelectionBar();
}

function toggleSelectRow(row, name) {
  if (selected.has(name)) { selected.delete(name); row.classList.remove("selected"); }
  else { selected.add(name); row.classList.add("selected"); }
  if (selected.size === 0) selectionMode = false;
  updateSelectionBar();
}

function clearSelection() {
  selected.clear();
  selectionMode = false;
  renderConflicts();
}

// Chips con corte a 5 + "+N más" desplegable.
function chipsHtml(items) {
  const chip = (o) => `<span class="chip">${escapeHtml(o.name)}${o.qty > 1 ? " ×" + o.qty : ""}</span>`;
  if (items.length <= 5) return `<div class="chips">${items.map(chip).join("")}</div>`;
  const shown = items.slice(0, 5).map(chip).join("");
  const hidden = items.slice(5).map(chip).join("");
  return `<div class="chips">${shown}<span class="chip more" role="button">+${items.length - 5} más</span><span class="chips-more hidden">${hidden}</span></div>`;
}

// ── Modal de carta (compartido: card-modal.js) ────────────────────────────────
const neededOf = (name) => (lastMissingList.find((c) => c.name === name)?.needed) || 1;
const openCardModal = (name) => window.cardModal && window.cardModal.open(name);

function configureCardModal() {
  window.cardModal.configure({
    printings: (name) => ownedPrintings(name),
    locations: (name) => {
      const folderToDecks = {};
      (decksData?.decks || []).forEach((dk) => { const f = dk.manaboxFolder || dk.name; (folderToDecks[f] = folderToDecks[f] || []).push(dk.name); });
      const alt = name.split(" // ")[0];
      const qtyIn = (m) => m[name] || (alt !== name ? m[alt] || 0 : 0);
      const decks = [], bins = [];
      for (const [f, cards] of Object.entries(deckFolders)) { const q = qtyIn(cards); if (q > 0) decks.push({ name: (folderToDecks[f] || [f]).join(" / "), qty: q }); }
      for (const [b, cards] of Object.entries(binders)) { const q = qtyIn(cards); if (q > 0) bins.push({ name: b, qty: q }); }
      const byQ = (x, y) => y.qty - x.qty || x.name.localeCompare(y.name);
      return { decks: decks.sort(byQ), binders: bins.sort(byQ) };
    },
    actions: (name) => {
      const acts = [
        { label: "📋 Cardmarket", cls: "cm", on: cardmarket[name] != null, run: () => {
            if (cardmarket[name] != null) delete cardmarket[name];
            else cardmarket[name] = Math.max(cardmarket[name] || 0, neededOf(name));
            saveCardmarket();
          } },
        { label: "🛒 Pedida", cls: "ord", on: orders[name] != null, run: () => {
            if (orders[name] != null) { delete orders[name]; saveOrders(); }
            else { orders[name] = neededOf(name); if (cardmarket[name] != null) { delete cardmarket[name]; saveCardmarket(); } saveOrders(); }
          } },
      ];
      if (currentDeck) {
        const dn = currentDeck.name;
        acts.push({ label: "🎭 Proxy", cls: "prx", on: isProxy(dn, name), run: () => {
          proxies[dn] = proxies[dn] || {};
          if (proxies[dn][name]) delete proxies[dn][name]; else proxies[dn][name] = true;
          if (!Object.keys(proxies[dn]).length) delete proxies[dn];
          saveProxies();
        } });
      }
      return acts;
    },
    onChange: () => { if (currentDeck) renderDeckTab(); },
  });
}

function updateSelectionBar() {
  // Solo cuentan las seleccionadas que siguen visibles.
  const visible = new Set(lastMissingList.map((c) => c.name));
  selected = new Set([...selected].filter((n) => visible.has(n)));
  const bar = $("selectionBar");
  if (selected.size === 0 || currentTab !== "missing") { bar.classList.add("hidden"); return; }
  $("selCount").textContent = selected.size;
  bar.classList.remove("hidden");
}

function selectedNeeded() {
  // Cantidad a pedir de cada seleccionada (según lo que falta en la lista actual).
  const byName = {};
  lastMissingList.forEach((c) => { if (selected.has(c.name)) byName[c.name] = c.needed; });
  return byName;
}

// Añade las seleccionadas a la lista de Cardmarket (qty = lo que más pide un mazo).
function addSelectedToCardmarket() {
  const need = selectedNeeded();
  const names = Object.keys(need);
  if (!names.length) return;
  names.forEach((n) => { cardmarket[n] = Math.max(cardmarket[n] || 0, need[n] || 1); });
  saveCardmarket();
  selected.clear();
  selectionMode = false;
  renderConflicts();
  alert(`📋 ${names.length} carta(s) añadidas a la lista de Cardmarket.\nVe a Deck Builder → “Lista Cardmarket” para copiarla entera.`);
}

function markSelectedOrdered() {
  const need = selectedNeeded();
  const names = Object.keys(need);
  if (!names.length) return;
  let removedFromCM = false;
  names.forEach((n) => { orders[n] = need[n] || 1; if (cardmarket[n] != null) { delete cardmarket[n]; removedFromCM = true; } });
  saveOrders();
  if (removedFromCM) saveCardmarket(); // al pedirla, sale de la lista de "por comprar"
  selected.clear();
  selectionMode = false;
  renderConflicts();
  alert(`🛒 ${names.length} carta(s) marcadas como pedidas.`);
}

// Marca/desmarca proxy en el mazo actual las seleccionadas (toggle según estén todas o no).
function markSelectedProxy() {
  const names = [...selected];
  if (!names.length) return;
  const dn = currentDeck.name;
  proxies[dn] = proxies[dn] || {};
  const allProxy = names.every((n) => proxies[dn][n]);
  names.forEach((n) => { if (allProxy) delete proxies[dn][n]; else proxies[dn][n] = true; });
  if (!Object.keys(proxies[dn]).length) delete proxies[dn];
  saveProxies();
  selected.clear();
  selectionMode = false;
  renderConflicts();
  alert(allProxy ? `🎭 Quitado el proxy de ${names.length} carta(s).` : `🎭 ${names.length} carta(s) marcadas como proxy en “${dn}”.`);
}

// ── Compartir las fotos de las cartas seleccionadas (WhatsApp) ─────────────────
async function fetchCardFile(name, i) {
  const sid = ownedSid(name);
  const url = sid
    ? `https://api.scryfall.com/cards/${encodeURIComponent(sid)}?format=image&version=normal`
    : `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(name)}&format=image&version=normal`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(name);
  const blob = await res.blob();
  const safe = name.replace(/[^a-z0-9]+/gi, "_").slice(0, 40);
  return new File([blob], `${String(i + 1).padStart(2, "0")}-${safe}.jpg`, { type: blob.type || "image/jpeg" });
}

let pendingShareFiles = null; // fotos ya descargadas, esperando el 2º toque para compartir

async function shareSelectedPhotos() {
  const btn = $("sharePhotos");
  const isMobileShare = navigator.canShare && matchMedia("(pointer: coarse)").matches;

  // 2º toque en móvil: compartir ya descargadas (el share nativo exige un clic "fresco").
  if (pendingShareFiles) {
    const files = pendingShareFiles;
    pendingShareFiles = null;
    btn.textContent = "📸";
    try { await navigator.share({ files }); } catch (e) { if (e.name !== "AbortError") alert("❌ No pude abrir el compartir: " + e.message); }
    return;
  }

  let names = [...selected];
  if (!names.length) return;
  if (names.length > 30) { alert("Máximo 30 fotos por envío (límite de WhatsApp): uso las 30 primeras."); names = names.slice(0, 30); }
  btn.disabled = true; const lbl = "📸";
  try {
    // Descarga en tandas de 6 (imágenes en tamaño normal, con TU printing si lo tienes).
    const files = [];
    for (let i = 0; i < names.length; i += 6) {
      const chunk = await Promise.all(names.slice(i, i + 6).map((n, j) => fetchCardFile(n, i + j).catch(() => null)));
      files.push(...chunk.filter(Boolean));
      btn.textContent = `${Math.min(i + 6, names.length)}/${names.length}`;
    }
    if (!files.length) { alert("❌ No pude descargar las imágenes."); btn.textContent = lbl; return; }

    // Móvil: dejar listo y pedir el 2º toque (así el navegador permite abrir el compartir).
    if (isMobileShare && navigator.canShare({ files })) {
      pendingShareFiles = files;
      btn.disabled = false;
      btn.textContent = `📤 ${files.length}`;
      alert(`📸 ${files.length} fotos listas. Toca 📤 para enviarlas (elige WhatsApp).`);
      return;
    }

    // PC: collage en una sola imagen -> portapapeles (pégala en WhatsApp Web).
    const bitmaps = await Promise.all(files.map((f) => createImageBitmap(f)));
    const cols = Math.ceil(Math.sqrt(bitmaps.length));
    const rows = Math.ceil(bitmaps.length / cols);
    const W = 300, H = 419, GAP = 10;
    const canvas = document.createElement("canvas");
    canvas.width = cols * W + (cols + 1) * GAP;
    canvas.height = rows * H + (rows + 1) * GAP;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#0f1115";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    bitmaps.forEach((bm, i) => {
      const c = i % cols, r = Math.floor(i / cols);
      ctx.drawImage(bm, GAP + c * (W + GAP), GAP + r * (H + GAP), W, H);
    });
    const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      alert(`📸 Collage de ${files.length} cartas copiado. Pégalo en WhatsApp con Ctrl+V.`);
    } catch {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "cartas.png";
      a.click();
      alert("📸 No pude copiar al portapapeles: te lo descargo como cartas.png.");
    }
  } finally {
    btn.disabled = false;
    if (!pendingShareFiles) btn.textContent = lbl; // en móvil se queda "📤 N" hasta el 2º toque
  }
}

function toggleSelectAll() {
  const visible = lastMissingList.map((c) => c.name);
  const allSel = visible.length && visible.every((n) => selected.has(n));
  if (allSel) { selected.clear(); selectionMode = false; }
  else { visible.forEach((n) => selected.add(n)); selectionMode = true; }
  renderConflicts();
}

let currentTab = "missing";
const NAV_KEY = "mtg-nav";
const saveNav = (s) => { try { sessionStorage.setItem(NAV_KEY, JSON.stringify(s)); } catch (_) {} };

function renderChanges() {
  const wrap = $("changesList");
  if (!hasCollection()) {
    wrap.innerHTML = `<div class="empty"><div class="big">📦</div>
      <div>Importa tu colección de ManaBox para comparar el mazo físico con Archidekt.</div></div>`;
    return;
  }
  const { toAdd, toRemove, folderKnown } = changesForDeck(currentDeck);
  const filter = norm($("cardSearch").value);
  const showBasics = $("basicsToggle").checked;
  const flt = (arr) => arr.filter((c) => (showBasics || !c.basic) && (!filter || norm(c.name).includes(filter)));
  const add = flt(toAdd), rem = flt(toRemove);

  if (!folderKnown) {
    wrap.innerHTML = `<div class="empty"><div class="big">🗂️</div>
      <div>No encuentro una carpeta física llamada <b>“${escapeHtml(currentDeck.manaboxFolder || currentDeck.name)}”</b> en tu ManaBox (Binder Type = deck).<br>
      Crea esa carpeta en ManaBox con las cartas del mazo para poder comparar.</div></div>`;
    return;
  }
  if (!add.length && !rem.length) {
    wrap.innerHTML = `<div class="empty"><div class="big">✅</div><div>El mazo físico coincide con Archidekt.</div></div>`;
    return;
  }
  const row = (c, kind) => {
    const proxyBadge = isProxy(currentDeck.name, c.name)
      ? (ownedOf(c.name) > 0
          ? ' <span class="prx-badge has">🎭 proxy · tienes la real</span>'
          : ' <span class="prx-badge none">🎭 proxy · sin real</span>')
      : "";
    // Para las que hay que meter: de dónde sacarla. Si no hay copia libre en
    // carpetas pero sí está en otro mazo, se puede mover de mazo a mazo.
    let sub, extra = "";
    if (kind !== "add") {
      sub = "Sobra en la carpeta del mazo";
    } else if (c.basic) {
      sub = "Tierra básica";
    } else if (c.inPool) {
      sub = `📦 Tienes ${c.inPool} suelta(s) en tu pool`;
    } else if (c.inDecks && c.inDecks.length) {
      sub = `<span class="loc warn">🔁 Sin copia libre · sácala de otro mazo:</span>`;
      extra = `<div class="chips">${c.inDecks.map((o) =>
        `<span class="chip">🗂️ ${escapeHtml(o.name)}${o.qty > 1 ? " ×" + o.qty : ""}</span>`).join("")}</div>`;
    } else {
      sub = `<span class="loc bad">🛒 No la tienes en ningún sitio</span>`;
    }
    return `
    <div class="change-row" data-card="${escapeHtml(c.name)}">
      ${cardImgTag(c.name)}
      <div class="cr-info">
        <div class="cr-name">${escapeHtml(c.name)}${proxyBadge}</div>
        <div class="cr-sub">${sub}</div>
        ${extra}
      </div>
      <div class="qbadge ${kind === "add" ? "add" : "rem"}">${kind === "add" ? "+" : "−"}${c.qty}</div>
    </div>`;
  };
  // Copias totales (no líneas) y aviso de básicas ocultas por el toggle.
  const sumQty = (arr) => arr.reduce((s, c) => s + c.qty, 0);
  const hiddenNote = (arr) => {
    if (showBasics) return "";
    const basics = arr.filter((c) => c.basic && (!filter || norm(c.name).includes(filter)));
    return basics.length ? ` <span class="meta">+${sumQty(basics)} básicas ocultas</span>` : "";
  };
  wrap.innerHTML =
    (add.length || hiddenNote(toAdd) ? `<div class="change-section"><h3>➕ Meter en el mazo (${sumQty(add)} copias)${hiddenNote(toAdd)}</h3>${add.map((c) => row(c, "add")).join("")}</div>` : "") +
    (rem.length || hiddenNote(toRemove) ? `<div class="change-section"><h3>➖ Sacar del mazo (${sumQty(rem)} copias)${hiddenNote(toRemove)}</h3>${rem.map((c) => row(c, "rem")).join("")}</div>` : "");
  if (window.mtgImg) window.mtgImg.load(wrap);
  wrap.querySelectorAll(".change-row").forEach((r) => { r.onclick = () => openCardModal(r.dataset.card); });
}

function renderDeckTab() {
  const missing = currentTab === "missing";
  $("conflictList").classList.toggle("hidden", !missing);
  $("changesList").classList.toggle("hidden", missing);
  $("selectAllBtn").classList.toggle("hidden", !missing);
  document.querySelectorAll(".tab[data-tab]").forEach((t) => t.classList.toggle("active", t.dataset.tab === currentTab));
  if (missing) { renderConflicts(); } else { $("selectionBar").classList.add("hidden"); renderChanges(); }
}

function openDeck(deck, tab = "missing") {
  currentDeck = deck;
  currentTab = tab;
  selected.clear();
  selectionMode = false;
  $("homeView").classList.add("hidden");
  $("priceView").classList.add("hidden");
  $("deckView").classList.remove("hidden");
  $("backBtn").classList.remove("hidden");
  $("title").textContent = deck.name;
  $("cardSearch").value = "";
  activeFilters.clear();
  window.scrollTo(0, 0);
  saveNav({ view: "deck", deck: deck.name, tab: currentTab });
  try { history.pushState({ v: "deck" }, ""); } catch (_) {}
  renderDeckTab();
}

function openPrices() {
  currentDeck = null;
  $("homeView").classList.add("hidden");
  $("deckView").classList.add("hidden");
  $("priceView").classList.remove("hidden");
  $("backBtn").classList.remove("hidden");
  $("title").textContent = "Movimientos de precio";
  window.scrollTo(0, 0);
  saveNav({ view: "price" });
  try { history.pushState({ v: "price" }, ""); } catch (_) {}
  renderPrices();
}

function goHome() {
  currentDeck = null;
  $("deckView").classList.add("hidden");
  $("priceView").classList.add("hidden");
  $("homeView").classList.remove("hidden");
  $("backBtn").classList.add("hidden");
  $("title").textContent = "Mis Mazos MTG";
  saveNav({ view: "home" });
  renderDecks($("deckSearch").value);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ── Price movers: fotos de precio de Scryfall guardadas localmente ──────────────
const PRICE_SNAP_KEY = "mtg-price-snapshots-v1";
const WINDOW_DAYS = 14;   // comparar hoy vs ~N días atrás
const MIN_PRICE = 0.5;    // ignora cartas por debajo de esto (ruido)
const MIN_PCT = 5;        // cambio mínimo en % para mostrar
const MIN_ABS = 0.3;      // ...o cambio mínimo en € (basta uno)
const MAX_SNAPS = 30;     // fotos que conservamos

const dateStr = (dt) => { const p = (n) => String(n).padStart(2, "0"); return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`; };
function minusDays(s, days) { const [y, m, d] = s.split("-").map(Number); const t = Date.UTC(y, m - 1, d) - days * 86400000; return dateStr(new Date(t)); }
function loadSnaps() { try { return JSON.parse(localStorage.getItem(PRICE_SNAP_KEY)) || {}; } catch { return {}; } }
const keyOf = (p) => `${p.scryfallId}|${p.foil ? "f" : "n"}`;

async function takeSnapshot(onProgress) {
  const sids = [...new Set(printings.map((p) => p.scryfallId))];
  if (!sids.length) throw new Error("No hay printings con Scryfall ID. Reimporta el CSV de ManaBox (debe incluir la columna Scryfall ID).");
  const priceById = {};
  for (let i = 0; i < sids.length; i += 75) {
    const batch = sids.slice(i, i + 75);
    const res = await fetch("https://api.scryfall.com/cards/collection", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ identifiers: batch.map((id) => ({ id })) }),
    });
    if (res.ok) {
      const data = await res.json();
      (data.data || []).forEach((c) => { priceById[c.id] = { n: parseFloat(c.prices?.eur) || 0, f: parseFloat(c.prices?.eur_foil) || 0 }; });
    }
    if (onProgress) onProgress(Math.min(i + 75, sids.length), sids.length);
    if (i + 75 < sids.length) await new Promise((r) => setTimeout(r, 100));
  }
  const snap = {};
  for (const p of printings) {
    const pr = priceById[p.scryfallId];
    if (!pr) continue;
    const price = p.foil ? pr.f : pr.n;
    if (price >= MIN_PRICE) snap[keyOf(p)] = Math.round(price * 100) / 100;
  }
  const snaps = loadSnaps();
  snaps[dateStr(new Date())] = snap;
  const dates = Object.keys(snaps).sort();
  while (dates.length > MAX_SNAPS) delete snaps[dates.shift()];
  localStorage.setItem(PRICE_SNAP_KEY, JSON.stringify(snaps));
  return snap;
}

function computeMovers() {
  const snaps = loadSnaps();
  const dates = Object.keys(snaps).sort();
  if (dates.length < 2) return { rows: [], dates };
  const nowDate = dates[dates.length - 1];
  const now = snaps[nowDate];
  const refTarget = minusDays(nowDate, WINDOW_DAYS);
  let refDate = dates[0];
  for (const d of dates) { if (d < nowDate && d <= refTarget) refDate = d; }
  if (refDate === nowDate) refDate = dates[0];
  const ref = snaps[refDate];

  const qty = {}, meta = {};
  for (const p of printings) {
    const k = keyOf(p);
    qty[k] = (qty[k] || 0) + p.qty;
    if (!meta[k]) meta[k] = { name: p.name, foil: p.foil, setCode: p.setCode, scryfallId: p.scryfallId };
  }
  const rows = [];
  for (const k of Object.keys(now)) {
    const pnow = now[k], pref = ref[k];
    if (!pref || pref <= 0 || pnow < MIN_PRICE) continue;
    const abs = pnow - pref, pct = (abs / pref) * 100;
    if (Math.abs(pct) < MIN_PCT && Math.abs(abs) < MIN_ABS) continue;
    rows.push({ ...(meta[k] || {}), priceNow: pnow, priceRef: pref, abs, pct, qty: qty[k] || 1 });
  }
  return { rows, dates, nowDate, refDate };
}

function renderPrices() {
  const status = $("priceStatus");
  const snaps = loadSnaps();
  const dates = Object.keys(snaps).sort();
  if (!hasCollection()) {
    status.textContent = "Importa tu colección primero.";
    $("priceList").innerHTML = "";
    return;
  }
  if (!dates.length) {
    status.textContent = "Aún no hay fotos de precio. Pulsa “Actualizar precios ahora”.";
  } else if (dates.length === 1) {
    status.innerHTML = `1 foto (${dates[0]}). Necesitas otra en un día distinto para ver movimientos.`;
  } else {
    const { nowDate, refDate } = computeMovers();
    status.innerHTML = `${dates.length} fotos · comparando <b>${refDate}</b> → <b>${nowDate}</b>`;
  }

  const { rows } = computeMovers();
  const down = $("downToggle").checked;
  const filter = norm($("priceSearch").value);
  let list = rows.filter((r) => (down ? r.pct < 0 : r.pct > 0) && (!filter || norm(r.name).includes(filter)));
  list.sort((a, b) => (down ? (a.abs * a.qty) - (b.abs * b.qty) : (b.abs * b.qty) - (a.abs * a.qty)));

  const wrap = $("priceList");
  if (!list.length) {
    wrap.innerHTML = dates.length >= 2
      ? `<div class="empty"><div class="big">🤷</div><div>Sin ${down ? "bajadas" : "subidas"} relevantes entre las dos fotos.</div></div>`
      : "";
    return;
  }
  wrap.innerHTML = list.map((r) => {
    const cls = r.pct >= 0 ? "up" : "down";
    const sign = r.pct >= 0 ? "+" : "";
    return `<div class="price-row" data-card="${escapeHtml(r.name)}">
      <img loading="lazy" src="https://api.scryfall.com/cards/${encodeURIComponent(r.scryfallId)}?format=image&version=small" alt="${escapeHtml(r.name)}" onerror="this.style.visibility='hidden'" />
      <div class="p-info">
        <div class="p-name">${escapeHtml(r.name)}${r.foil ? " ✨" : ""}</div>
        <div class="p-sub">${escapeHtml(r.setCode.toUpperCase())} · ${r.priceRef.toFixed(2)}€ → ${r.priceNow.toFixed(2)}€ · x${r.qty}</div>
      </div>
      <div class="delta">
        <div class="pct ${cls}">${sign}${r.pct.toFixed(0)}%</div>
        <div class="abs">${sign}${r.abs.toFixed(2)}€</div>
      </div>
    </div>`;
  }).join("");
  wrap.querySelectorAll(".price-row").forEach((row) => { row.onclick = () => openCardModal(row.dataset.card); });
}

// Consume el CSV recibido vía "Compartir" de Android (Share Target).
async function consumeSharedCSV() {
  // Qué campos llegó a mandar la app que compartió (lo guarda el service worker).
  let detalle = "";
  try {
    const dbg = await caches.match("shared-csv-debug");
    if (dbg) {
      const arr = await dbg.json();
      detalle = arr.length ? " Recibido: " + JSON.stringify(arr) : " No llegó ningún campo.";
    }
  } catch (_) {}
  try {
    const res = await caches.match("shared-csv");
    if (!res) return { ok: false, reason: "El compartir no traía ningún fichero." + detalle };
    const text = await res.text();
    // Borra la entrada temporal de todas las cachés donde pueda estar.
    for (const name of await caches.keys()) {
      const c = await caches.open(name);
      await c.delete("shared-csv");
      await c.delete("shared-csv-debug");
    }
    if (!text || !text.trim()) return { ok: false, reason: "El fichero compartido estaba vacío." + detalle };
    importCSV(text);
    return { ok: true, count: Object.keys(collection).length };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

// ── Init ──────────────────────────────────────────────────────────────────────
async function init() {
  loadCollection();

  // Si venimos de "Compartir" desde ManaBox, importa el CSV recibido.
  let shared = null;
  if (new URLSearchParams(location.search).get("shared")) {
    const end = window.mtgSync ? window.mtgSync.busy("Importando desde ManaBox…") : () => {};
    shared = await consumeSharedCSV();
    end();
    history.replaceState(null, "", location.pathname);
    if (window.mtgSync) {
      window.mtgSync.log(shared.ok
        ? `📦 Importado desde ManaBox: ${shared.count} cartas`
        : `❌ Compartir de ManaBox: ${shared.reason}`, shared.ok ? "ok" : "err");
    }
  }
  try {
    const res = await fetch("data/decks-data.json", { cache: "no-cache" });
    decksData = await res.json();
  } catch (e) {
    $("deckGrid").innerHTML = `<div class="empty"><div class="big">⚠️</div><div>No pude cargar los mazos.<br>${escapeHtml(e.message)}</div></div>`;
    return;
  }
  computeFolderMap();

  const d = new Date(decksData.generatedAt);
  $("syncMeta").textContent = `Mazos de Archidekt · actualizados ${d.toLocaleDateString("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;

  renderCollectionStatus();
  renderDecks();

  // Tras importar desde ManaBox: subir YA a la nube (antes no se subía nunca).
  if (shared) {
    if (!shared.ok) {
      if (window.mtgSync) window.mtgSync.toast("❌ " + shared.reason, false);
      // Plan B: si el compartir no trajo el fichero, ofrecer elegirlo a mano.
      const bar = $("collectionStatus");
      if (bar) {
        bar.innerHTML = `<span style="color:var(--bad)">❌ El compartir de ManaBox no traía el fichero.</span>
          <div class="note" style="margin-top:4px">${escapeHtml(shared.reason)}</div>
          <button class="btn" id="pickManual" style="margin-top:8px">📂 Elegir el CSV manualmente</button>`;
        const pm = $("pickManual");
        if (pm) pm.onclick = () => $("csvInput").click();
      }
    } else if (window.mtgSync) {
      const end = window.mtgSync.busy("Subiendo la colección a la nube…");
      window.mtgSync.sync()
        .then(() => window.mtgSync.toast(`✅ ManaBox importado y sincronizado: ${shared.count} cartas`))
        .finally(end);
    }
  }

  // Restaurar la vista donde estabas antes de recargar.
  try {
    const nav = JSON.parse(sessionStorage.getItem(NAV_KEY) || "null");
    if (nav && nav.view === "deck") {
      const d = decksData.decks.find((x) => x.name === nav.deck);
      if (d) openDeck(d, nav.tab || "missing");
    } else if (nav && nav.view === "price") {
      openPrices();
    }
  } catch (_) { /* nav corrupta: se queda en inicio */ }

  $("importBtn").onclick = () => $("csvInput").click();
  $("csvInput").onchange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    // Indicador visible durante TODO el proceso: leer → procesar → subir a la nube.
    const end = window.mtgSync ? window.mtgSync.busy("Leyendo el CSV…") : () => {};
    const step = (m) => { if (window.mtgSync) window.mtgSync.setBusy(m); };
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        step("Procesando la colección…");
        await new Promise((r) => setTimeout(r, 30)); // deja pintar el indicador
        importCSV(reader.result);
        step("Recalculando mazos…");
        renderCollectionStatus();
        renderDecks($("deckSearch").value);
        if (currentDeck) renderDeckTab();
        if (window.mtgSync) {
          step("Subiendo a la nube…");
          await window.mtgSync.sync();
          window.mtgSync.toast(`✅ Colección importada y sincronizada: ${Object.keys(collection).length} cartas`);
        }
      } catch (err) {
        alert("❌ " + err.message);
      } finally { end(); }
    };
    reader.onerror = () => { end(); alert("❌ No pude leer el fichero."); };
    reader.readAsText(file);
    e.target.value = "";
  };

  configureCardModal();

  // "Atrás" del navegador/móvil: cierra el modal si está abierto; si no, vuelve a la portada.
  $("backBtn").onclick = () => history.back();
  window.addEventListener("popstate", () => {
    if (window.cardModal && window.cardModal.consumePop()) return;
    if (currentDeck || !$("priceView").classList.contains("hidden")) goHome();
  });
  $("deckSearch").oninput = (e) => renderDecks(e.target.value);
  $("reorderBtn").onclick = () => {
    reorderMode = !reorderMode;
    $("reorderBtn").textContent = reorderMode ? "✓ Hecho" : "↕️ Ordenar";
    $("reorderBtn").classList.toggle("active", reorderMode);
    renderDecks($("deckSearch").value);
  };
  $("cardSearch").oninput = () => renderDeckTab();
  $("basicsToggle").onchange = () => renderDeckTab();
  $("selectAllBtn").onclick = toggleSelectAll;
  $("cancelSelection").onclick = clearSelection;
  $("copyNames").onclick = async () => {
    const names = lastMissingList.filter((c) => selected.has(c.name)).map((c) => c.name);
    if (!names.length) return;
    const text = names.join("\n");
    try { await navigator.clipboard.writeText(text); alert(`📄 ${names.length} nombre(s) copiados.`); }
    catch { prompt("Copia los nombres:", text); }
  };
  $("sharePhotos").onclick = shareSelectedPhotos;
  $("addCardmarket").onclick = addSelectedToCardmarket;
  $("markOrdered").onclick = markSelectedOrdered;
  $("markProxy").onclick = markSelectedProxy;

  document.querySelectorAll(".tab[data-tab]").forEach((t) => {
    t.onclick = () => { currentTab = t.dataset.tab; $("cardSearch").value = ""; selected.clear(); selectionMode = false; activeFilters.clear(); saveNav({ view: "deck", deck: currentDeck.name, tab: currentTab }); renderDeckTab(); };
  });
  $("refreshDeckBtn").onclick = () => {
    if (!currentDeck) return;
    if (window.mtgSync && window.mtgSync.refreshDeck) window.mtgSync.refreshDeck(currentDeck.name);
  };

  $("pricesNav").onclick = openPrices;
  $("priceSearch").oninput = renderPrices;
  $("downToggle").onchange = renderPrices;
  $("snapshotBtn").onclick = async () => {
    const btn = $("snapshotBtn");
    btn.disabled = true;
    const label = btn.textContent;
    try {
      await takeSnapshot((done, total) => { btn.textContent = `Consultando precios… ${done}/${total}`; });
      renderPrices();
      if (window.mtgSync) window.mtgSync.afterImport();
    } catch (err) {
      alert("❌ " + err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  };
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
}

init();
