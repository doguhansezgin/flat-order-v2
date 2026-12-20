// FLAT ORDER — panel: Siparişler + Sipariş Gir
import { db, auth, ADMIN_EMAILS } from "./config.js?v=1";
import {
  collection, doc, addDoc, updateDoc, deleteDoc, getDoc, getDocs, onSnapshot, setDoc
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { onAuthStateChanged, signOut, sendPasswordResetEmail } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

// ---------- durum ----------
let currentUser = null, userProfile = null;
let products = [], allOrders = [], adminUsers = [];
let unsubP = null, unsubO = null;
let siteCategories = [];
let openUserUid = null; // üye detay aç/kapa
let payments = [];      // tahsilatlar
let showSupply = false; // tedarik listesi görünümü
let activeTab = "orders";
let editingOrderId = null;      // düzenleme modundaki sipariş
let editItems = [];             // düzenleme kopyası
// sipariş gir
let aoCart = {};                // productId -> qty
let aoPrices = {};              // productId -> özel birim fiyat
let aoManual = [];              // manuel kalemler [{name, price, qty, vat, cost?}]
let aoCat = "Tümü";

// ---------- yardımcılar ----------
const $ = id => document.getElementById(id);
const TL = `<span class="tl">₺</span>`;
const fmt = n => new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 2 }).format(n);
const vatOf = x => x?.vat ?? 0.20;
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const STATUS_LABEL = { bekliyor: "Bekliyor", hazirlaniyor: "Hazırlanıyor", "teslim-bekliyor": "Teslim onayı bekliyor", tamamlandi: "Tamamlandı", iptal: "İptal" };
const num = v => { const n = parseFloat(String(v).replace(",", ".")); return isNaN(n) ? 0 : n; };

// =====================================================
// TESLİM SÜRESİ — 15:00'e kadar gelen sipariş o gün dahil N günde,
// son günün 19:00'una kadar şube dolabında olmalı (N = kategorinin teslim günü)
// =====================================================
const DAY = 86400e3, TZ = 3 * 3600e3;               // İstanbul = UTC+3, yaz saati yok
const OPEN_ST = s => s === "bekliyor" || s === "hazirlaniyor";
const GUN = ["Paz", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt"];
const AY = ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];
const trLow = x => String(x || "").toLocaleLowerCase("tr").trim();
function deadlineOf(o) {
  const byName = {};
  siteCategories.forEach(c => { if (+c.deliveryDays > 0) byName[trLow(c.name)] = { d: +c.deliveryDays, n: c.name }; });
  const hit = [];
  for (const it of o.items || []) {
    const p = products.find(x => x.id === it.id) || products.find(x => x.code && x.code === it.code);
    const c = p && byName[trLow(p.cat)];
    if (c) hit.push({ it, c });
  }
  if (!hit.length) return null;
  const days = Math.min(...hit.map(h => h.c.d));
  const created = Date.parse(o.createdAt || "") || Date.now();
  const loc = created + TZ;
  let day1 = Math.floor(loc / DAY) * DAY;              // siparişin İstanbul'daki günü (00:00, UTC olarak)
  if (new Date(loc).getUTCHours() >= 15) day1 += DAY;  // 15:00'ten sonra → ertesi gün sayılır
  const at = day1 + (days - 1) * DAY + 19 * 3600e3 - TZ;
  return { at, days, cats: [...new Set(hit.map(h => h.c.n))], items: hit.map(h => h.it) };
}
function dlDate(at) { const d = new Date(at + TZ); return `${GUN[d.getUTCDay()]} ${d.getUTCDate()} ${AY[d.getUTCMonth()]} · 19:00`; }
function dlLeft(at) {
  const now = Date.now(), diff = at - now;
  const sameDay = Math.floor((at + TZ) / DAY) === Math.floor((now + TZ) / DAY);
  if (diff < 0) { const h = Math.floor(-diff / 3600e3); return { cls: "late", t: `Gecikti · ${h >= 24 ? Math.floor(h / 24) + " gün " + (h % 24) + " sa" : h + " sa " + Math.floor(-diff % 3600e3 / 60e3) + " dk"}` }; }
  const h = Math.floor(diff / 3600e3), m = Math.floor(diff % 3600e3 / 60e3);
  if (sameDay) return { cls: "today", t: `Bugün 19:00'a kadar · ${h} sa ${m} dk kaldı` };
  const tomorrow = Math.floor((at + TZ) / DAY) - Math.floor((now + TZ) / DAY) === 1;
  return { cls: tomorrow ? "soon" : "", t: tomorrow ? "Yarın 19:00'a kadar" : `${Math.floor(diff / DAY) + 1} gün kaldı` };
}
function deliveryBlock() {
  const list = allOrders.filter(o => OPEN_ST(o.status)).map(o => ({ o, dl: deadlineOf(o) })).filter(x => x.dl).sort((a, b) => a.dl.at - b.dl.at);
  const late = list.filter(x => x.dl.at < Date.now()).length;
  return `<div class="dlv" id="dlv-box">
    <div class="dlv-h"><span class="eyebrow">Teslim takvimi</span><span class="dlv-sub">${list.length ? `${list.length} sipariş teslim bekliyor${late ? ` · <b class="dlv-late">${late} gecikmiş</b>` : ""}` : "Süreli teslimat bekleyen sipariş yok"}</span></div>
    ${list.map(({ o, dl }) => { const L = dlLeft(dl.at); return `<div class="dlv-r ${L.cls}">
      <div class="dlv-l"><b>${esc(o.cafe)}</b> <span class="num dlv-n">${esc(o.num)}</span> <span class="status ${esc(o.status)}">${STATUS_LABEL[o.status]}</span>
        <div class="dlv-i">${dl.items.map(i => `${esc(i.name)} ×${fmt(i.qty)}`).join(" · ")}</div></div>
      <div class="dlv-t"><div class="dlv-d">${dlDate(dl.at)}</div><div class="dlv-k">${L.t}</div></div></div>`; }).join("")}
    <div class="dlv-f">Kural: 15:00'e kadar gelen sipariş o gün dahil ${[...new Set(siteCategories.filter(c => +c.deliveryDays > 0).map(c => `${c.name} ${c.deliveryDays} gün`))].join(", ")}; son gün 19:00'a kadar şube dolabında. Teslim edilince “Teslim onayı bekliyor” yapılınca listeden düşer.</div>
  </div>`;
}
// /teslim koleksiyonu: Defter'in okuduğu herkese açık teslim listesi; panel açıkken siparişlerle eşitlenir
let teslimSig = "";
async function syncTeslim() {
  if (!siteCategories.length || !products.length) return;
  const want = {};
  allOrders.filter(o => OPEN_ST(o.status)).forEach(o => { const dl = deadlineOf(o); if (dl) want[o.id] = { uid: o.uid || "", num: o.num, cafe: o.cafe, createdAt: o.createdAt || "", dl: dl.at, items: dl.items.map(i => ({ n: i.name, q: i.qty, c: (products.find(p => p.id === i.id)?.cat) || "" })) }; });
  const days = {}; siteCategories.forEach(c => { if (+c.deliveryDays > 0) days[trLow(c.name)] = +c.deliveryDays; });
  const sig = JSON.stringify([want, days]); if (sig === teslimSig) return; teslimSig = sig;
  try {
    const cur = await getDocs(collection(db, "teslim"));
    const ops = [];
    cur.docs.forEach(d => { if (d.id !== "_cfg" && !want[d.id]) ops.push(deleteDoc(doc(db, "teslim", d.id))); });
    Object.entries(want).forEach(([id, v]) => ops.push(setDoc(doc(db, "teslim", id), v)));
    ops.push(setDoc(doc(db, "teslim", "_cfg"), { days, at: new Date().toISOString() }));
    await Promise.all(ops);
  } catch (e) { teslimSig = ""; console.warn("teslim eşitlenemedi", e?.code); }
}
setInterval(() => { const b = document.getElementById("dlv-box"); if (b && activeTab === "orders") b.outerHTML = deliveryBlock(); }, 60000);

function showToast(msg) {
  const t = $("toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), 2600);
}

function itemTotals(items) {
  const total = items.reduce((s, i) => s + i.price * i.qty, 0);
  const totalVat = items.reduce((s, i) => s + i.price * i.qty * vatOf(i), 0);
  return { total, totalVat, totalWithVat: total + totalVat };
}

// ---------- giriş kontrolü ----------
window.doLogout = async () => { await signOut(auth); location.href = "index.html"; };

onAuthStateChanged(auth, async user => {
  currentUser = user;
  if (!user) { location.href = "index.html"; return; }
  const snap = await getDoc(doc(db, "users", user.uid));
  userProfile = snap.exists() ? snap.data() : null;
  const isAdmin = ADMIN_EMAILS.includes(user.email) || userProfile?.adminApproved === true;
  if (!isAdmin) { $("denied").style.display = "flex"; return; }
  $("panel").style.display = "block";
  startListeners();
  loadUsers();
});

function startListeners() {
  onSnapshot(collection(db, "payments"), snap => {
    payments = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if (activeTab === "users") renderUsers();
  });
  onSnapshot(collection(db, "categories"), snap => {
    siteCategories = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.order || 0) - (b.order || 0)); syncTeslim();
    if (activeTab === "products") renderProducts();
  });
  unsubP = onSnapshot(collection(db, "products"), snap => {
    products = snap.docs.map(d => ({ id: d.id, ...d.data() })); syncTeslim();
    products.sort((a, b) => (a.code || "").localeCompare(b.code || "", "tr", { numeric: true }));
    if (activeTab === "neworder") renderNewOrder();
    if (activeTab === "products") renderProducts();
  });
  unsubO = onSnapshot(collection(db, "orders"), snap => {
    allOrders = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    allOrders.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
    if (activeTab === "orders") renderOrders();
    syncTeslim();
  });
}

async function loadUsers() {
  const snap = await getDocs(collection(db, "users"));
  adminUsers = snap.docs.map(d => d.data()).sort((a, b) => (a.cafe || "").localeCompare(b.cafe || "", "tr"));
  if (activeTab === "neworder") renderNewOrder();
}

// ---------- sekmeler ----------
const TABS = ["orders", "neworder", "products", "users", "reports"];
window.showTab = function (t) {
  activeTab = t;
  TABS.forEach(x => {
    $("tab-" + x)?.classList.toggle("active", x === t);
    const pane = $("pane-" + x);
    if (pane) pane.style.display = x === t ? "block" : "none";
  });
  if (t === "orders") renderOrders();
  if (t === "neworder") renderNewOrder();
  if (t === "products") renderProducts();
  if (t === "users") renderUsers();
  if (t === "reports") renderReports();
};

// =====================================================
// SİPARİŞLER
// =====================================================
function renderOrders() {
  const counts = { bekliyor: 0, hazirlaniyor: 0, "teslim-bekliyor": 0, tamamlandi: 0, iptal: 0 };
  let ciro = 0, eksik = 0;
  allOrders.forEach(o => {
    if (counts[o.status] !== undefined) counts[o.status]++;
    if (o.status === "tamamlandi" || o.status === "teslim-bekliyor") ciro += o.total;
    if (o.deliveryIssue && !o.issueResolved) eksik++;
  });

  const openBal = allOrders
    .filter(o => (o.status === "tamamlandi" || o.status === "teslim-bekliyor") && o.paid !== true)
    .reduce((t, o) => t + (o.totalWithVat ?? o.total), 0);
  const filter = $("f-status")?.value || "hepsi";
  const list = allOrders.filter(o =>
    (filter === "hepsi" ||
     (filter === "eksik" ? (o.deliveryIssue && !o.issueResolved) : o.status === filter))
    && (payFilter === "hepsi" || (payFilter === "odendi" ? o.paid === true : o.paid !== true))
  );

  $("pane-orders").innerHTML = `
    ${deliveryBlock()}
    <div class="stats">
      <div class="stat"><div class="stat-num">${counts.bekliyor}</div><div class="stat-lbl">Bekleyen</div></div>
      <div class="stat"><div class="stat-num">${counts.hazirlaniyor}</div><div class="stat-lbl">Hazırlanıyor</div></div>
      <div class="stat"><div class="stat-num">${counts["teslim-bekliyor"]}</div><div class="stat-lbl">Teslim onayında</div></div>
      <div class="stat ${eksik > 0 ? "alert" : ""}"><div class="stat-num">${eksik}</div><div class="stat-lbl">Eksik bildirim</div></div>
      <div class="stat"><div class="stat-num">${counts.tamamlandi}</div><div class="stat-lbl">Tamamlandı</div></div>
      <div class="stat"><div class="stat-num">${TL}${fmt(ciro)}</div><div class="stat-lbl">Ciro</div></div>
      <div class="stat ${openBal > 0 ? "alert" : ""}"><div class="stat-num">${TL}${fmt(openBal)}</div><div class="stat-lbl">Açık bakiye</div></div>
    </div>
    <div class="toolbar">
      <button class="btn-ghost" onclick="toggleSupply()">${showSupply ? "Siparişlere dön" : "Tedarik listesi"}</button>
      <button class="btn-ghost" onclick="toggleBulk()">${bulkMode ? "Siparişlere dön" : "Toplu proforma"}</button>
      <span class="eyebrow">Filtre</span>
      <select class="sel" id="f-status" onchange="renderOrdersKeep()">
        <option value="hepsi" ${filter === "hepsi" ? "selected" : ""}>Tümü</option>
        <option value="bekliyor" ${filter === "bekliyor" ? "selected" : ""}>Bekliyor</option>
        <option value="hazirlaniyor" ${filter === "hazirlaniyor" ? "selected" : ""}>Hazırlanıyor</option>
        <option value="teslim-bekliyor" ${filter === "teslim-bekliyor" ? "selected" : ""}>Teslim onayı bekliyor</option>
        <option value="eksik" ${filter === "eksik" ? "selected" : ""}>Eksik bildirilen</option>
        <option value="tamamlandi" ${filter === "tamamlandi" ? "selected" : ""}>Tamamlandı</option>
        <option value="iptal" ${filter === "iptal" ? "selected" : ""}>İptal</option>
      </select>
      <span class="eyebrow" style="margin-left:10px">Ödeme</span>
      <select class="sel" id="f-pay" onchange="setPayFilter(this.value)">
        <option value="hepsi" ${payFilter === "hepsi" ? "selected" : ""}>Tümü</option>
        <option value="odenmedi" ${payFilter === "odenmedi" ? "selected" : ""}>Ödenmedi</option>
        <option value="odendi" ${payFilter === "odendi" ? "selected" : ""}>Ödendi</option>
      </select>
    </div>
    ${bulkMode ? bulkView() : showSupply ? supplyView() :
      (list.length === 0 ? `<div class="empty">Sipariş yok</div>` : list.map(o =>
        editingOrderId === o.id ? editCard(o) : orderCard(o)
      ).join(""))}
    <div style="height:32px"></div>`;
}

window.renderOrdersKeep = () => { const v = $("f-status")?.value; renderOrders(); if (v && $("f-status")) $("f-status").value = v; };
window.toggleSupply = () => { showSupply = !showSupply; renderOrders(); };

let bulkMode = false;       // toplu proforma seçim ekranı
let bulkSel = {};           // orderId -> true
let bulkCust = "hepsi";
let payFilter = "hepsi";    // hepsi | odendi | odenmedi
let supplyMode = "temin";   // temin | sube
let supplyCust = "hepsi";   // müşteri filtresi

window.setSupplyMode = m => { supplyMode = m; renderOrders(); };
window.setSupplyCust = c => { supplyCust = c; renderOrders(); };

function supplyView() {
  // 1) açık siparişler: tüm kalemler  2) eksik bildirilenler: sadece eksik kalan miktar
  let open = allOrders.filter(o =>
    o.status === "bekliyor" || o.status === "hazirlaniyor" ||
    (o.deliveryIssue && !o.issueResolved)
  );
  const allCafes = [...new Set(open.map(o => o.cafe))].sort((a, b) => (a || "").localeCompare(b || "", "tr"));
  if (supplyCust !== "hepsi") open = open.filter(o => o.cafe === supplyCust);
  if (open.length === 0) return `<div class="empty">Tedarik edilecek açık sipariş veya eksik teslimat yok</div>`;

  const groups = {};
  open.forEach(o => {
    const isIssue = o.deliveryIssue && !o.issueResolved;
    // eksik bildirimli siparişte sadece eksik kalemler, eksik miktarıyla
    const lines = isIssue
      ? (o.missingItems || []).map(m => {
          const orig = (o.items || []).find(x => x.code === m.code || x.name === m.name) || {};
          return { id: orig.id, code: m.code, name: m.name, qty: m.ordered - m.received, manual: !!orig.manual, eksik: true };
        }).filter(x => x.qty > 0)
      : (o.items || []).map(i => ({ ...i, eksik: false }));

    lines.forEach(i => {
      const p = i.manual ? null : products.find(x => x.id === i.id);
      const src = supplyMode === "sube"
        ? (o.cafe || "—")
        : (i.manual ? "Manuel kalemler" : (p?.temin || "Belirtilmemiş"));
      const key = (i.manual ? "m_" + i.name : (i.id || i.code)) + (i.eksik ? "_eksik" : "");
      groups[src] = groups[src] || {};
      const g = groups[src][key] = groups[src][key] || { name: i.name, code: i.code, qty: 0, detail: {}, eksik: i.eksik, temin: p?.temin || (i.manual ? "manuel" : "—") };
      g.qty += i.qty;
      const label = (supplyMode === "sube" ? o.num : (o.cafe || o.num)) + (i.eksik ? " (eksik)" : "");
      g.detail[label] = (g.detail[label] || 0) + i.qty;
    });
  });

  return `<div class="section">
    <div class="section-title">Tedarik listesi</div>

    <div class="toolbar" style="padding:10px 0 0">
      <span class="eyebrow">Grupla</span>
      <select class="sel" onchange="setSupplyMode(this.value)">
        <option value="temin" ${supplyMode === "temin" ? "selected" : ""}>Temin yerine göre</option>
        <option value="sube" ${supplyMode === "sube" ? "selected" : ""}>Şubeye göre</option>
      </select>
      <span class="eyebrow" style="margin-left:10px">Şube</span>
      <select class="sel" onchange="setSupplyCust(this.value)">
        <option value="hepsi" ${supplyCust === "hepsi" ? "selected" : ""}>Hepsi</option>
        ${allCafes.map(c => `<option value="${esc(c)}" ${supplyCust === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
      </select>
    </div>

    <div class="note-box" style="margin:12px 0 4px">
      <b>Bu listeye giren siparişler</b> — bekleyen, hazırlanan ve eksik bildirilenler:<br>
      ${open.map(o => `${esc(o.num)} · ${esc(o.cafe)} · <span class="status ${esc(o.status)}">${STATUS_LABEL[o.status]}</span>${(o.deliveryIssue && !o.issueResolved) ? ` <span class="status iptal">eksik teslimat — sadece eksik miktar</span>` : ""} · ${esc(o.date || "")}`).join("<br>")}
    </div>

    ${Object.keys(groups).sort((a, b) => a.localeCompare(b, "tr")).map(src => `
      <div style="margin-top:22px">
        <div style="font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:var(--ink);font-weight:500;border-bottom:1px solid var(--ink);padding-bottom:5px">${esc(src)}</div>
        ${Object.values(groups[src]).sort((a, b) => b.qty - a.qty).map(g => `
          <div class="sum-row">
            <span style="flex:1">
              ${g.code && g.code !== "MNL" ? `<span class="eyebrow">No ${esc(g.code)}</span> ` : ""}${esc(g.name)}
              ${g.eksik ? `<span class="tag-ozel" style="border-color:var(--danger);color:var(--danger)">EKSİK</span>` : ""}
              ${supplyMode === "sube" ? `<span class="eyebrow" style="margin-left:6px">${esc(g.temin)}</span>` : ""}
            </span>
            <span class="eyebrow">${Object.entries(g.detail).map(([n, q]) => `${esc(n)}: ${q}`).join(" · ")}</span>
            <b class="num" style="min-width:60px;text-align:right">×${g.qty}</b>
          </div>`).join("")}
      </div>`).join("")}
  </div>`;
}

function orderCard(o) {
  const hasIssue = o.deliveryIssue && !o.issueResolved;
  const editable = o.status === "bekliyor" || o.status === "hazirlaniyor";
  const invoiceable = o.status === "tamamlandi" || o.status === "teslim-bekliyor";
  return `<div class="o-card ${hasIssue ? "issue" : ""}">
    <div class="o-head">
      <span>
        <span class="num" style="font-weight:500">${esc(o.num)}</span>
        <span class="status ${esc(o.status)}" style="margin-left:10px">${STATUS_LABEL[o.status] || esc(o.status)}</span>
        ${hasIssue ? `<span class="status iptal" style="margin-left:8px">Eksik teslimat</span>` : ""}
        ${(() => { if (!OPEN_ST(o.status)) return ""; const dl = deadlineOf(o); if (!dl) return ""; const L = dlLeft(dl.at); return `<span class="dlv-badge ${L.cls}">Son teslim ${dlDate(dl.at)}</span>`; })()}
        ${o.deliveryConfirmed ? `<span class="eyebrow" style="color:var(--ok);margin-left:8px">Müşteri onayladı</span>` : ""}
        ${o.edited ? `<span class="eyebrow" style="margin-left:8px">Düzenlendi</span>` : ""}
        ${(o.status === "tamamlandi" || o.status === "teslim-bekliyor")
          ? (o.paid ? `<span class="status tamamlandi" style="margin-left:8px">Ödendi</span>`
                    : `<span class="status iptal" style="margin-left:8px">Ödenmedi</span>`) : ""}
      </span>
      <span class="eyebrow">${esc(o.date || "")}</span>
    </div>
    <div class="o-meta">${esc(o.cafe)} · ${esc(o.contact)} · ${esc(o.phone)}</div>
    ${o.note ? `<div class="o-meta">Not: ${esc(o.note)}</div>` : ""}
    <div class="o-items">${(o.items || []).map(i =>
      `${esc(i.name)} ×${i.qty} = ${TL}${fmt(i.price * i.qty)}${i.priceEdited ? `<span class="tag-ozel" title="Liste: ${i.listPrice}">ÖZEL</span>` : ""}${i.manual ? `<span class="tag-man">MANUEL</span>` : ""}`
    ).join(" &nbsp;·&nbsp; ")}</div>
    ${hasIssue ? issueBox(o) : ""}
    <div class="o-actions">
      <span class="num" style="font-size:15px;font-weight:500">${TL}${fmt(o.total)}</span>
      <span class="eyebrow num">+${TL}${fmt(o.totalVat || 0)} KDV</span>
      <span style="flex:1"></span>
      <select class="sel" onchange="updateOrderStatus('${o.id}', this.value)">
        <option value="bekliyor" ${o.status === "bekliyor" ? "selected" : ""}>Bekliyor</option>
        <option value="hazirlaniyor" ${o.status === "hazirlaniyor" ? "selected" : ""}>Hazırlanıyor</option>
        <option value="teslim-bekliyor" disabled ${o.status === "teslim-bekliyor" ? "selected" : ""}>Teslim onayı bekliyor</option>
        <option value="tamamlandi" ${o.status === "tamamlandi" ? "selected" : ""}>Tamamlandı</option>
        <option value="iptal" ${o.status === "iptal" ? "selected" : ""}>İptal</option>
      </select>
      ${(o.status === "tamamlandi" || o.status === "teslim-bekliyor")
        ? `<button class="btn-ghost" style="${o.paid ? "" : "border-color:var(--ok);color:var(--ok)"}" onclick="togglePaid('${o.id}', ${o.paid === true})">${o.paid ? "Ödemeyi geri al" : "Ödendi işaretle"}</button>` : ""}
      ${editable ? `<button class="btn-ghost" onclick="startEdit('${o.id}')">Düzenle</button>` : ""}
      <button class="btn-ghost" onclick="generateProforma('${o.id}')">Proforma</button>
      ${invoiceable ? (
        !o.invoice ? `<button class="btn-ghost" onclick="openInvoiceModal('${o.id}')">Fatura</button>` :
        o.invoice.status === "taslak" ? `<button class="btn-ghost" style="border-color:#854F0B;color:#854F0B" onclick="openInvoiceModal('${o.id}')">Fatura: Taslak</button>` :
        `<span class="eyebrow" style="color:var(--ok)">Fatura onaylandı${o.invoice.status === "kesildi" ? " · kesildi" : " · kesim bekliyor"}</span>`
      ) : ""}
      <button class="btn-ghost" style="border-color:var(--danger);color:var(--danger)" onclick="deleteOrder('${o.id}')">Sil</button>
    </div>
  </div>`;
}

function issueBox(o) {
  return `<div class="issue-box">
    <div class="eyebrow" style="color:var(--danger);margin-bottom:6px">Müşterinin bildirdiği eksikler</div>
    ${(o.missingItems || []).map(m => `<div>No ${esc(m.code || "—")} · ${esc(m.name)} — sipariş ${m.ordered}, gelen <b>${m.received}</b> (eksik ${m.ordered - m.received})</div>`).join("")}
    <div class="note-box">Stok bu siparişte zaten düşüldü. Eksiği yeni sipariş olarak girmeyin — gönderin ve "Çözüldü"ye basın; aksi halde stok ikinci kez düşer.</div>
    <button class="btn-ghost" style="margin-top:10px" onclick="resolveDeliveryIssue('${o.id}')">Çözüldü ve tamamla</button>
  </div>`;
}

window.updateOrderStatus = async function (id, status) {
  const order = allOrders.find(o => o.id === id);
  const prev = order?.status;

  if (status === "tamamlandi" && order && prev !== "tamamlandi") {
    if (prev === "teslim-bekliyor") {
      await updateDoc(doc(db, "orders", id), { status: "tamamlandi", deliveryIssue: false, issueResolved: true });
      showToast("Sipariş manuel tamamlandı");
    } else {
      await completeOrder(order);
    }
    return;
  }

  await updateDoc(doc(db, "orders", id), { status });

  if (status === "iptal" && (prev === "tamamlandi" || prev === "teslim-bekliyor") && order) {
    for (const item of order.items) {
      const p = products.find(x => x.id === item.id);
      if (p) await updateDoc(doc(db, "products", item.id), { stock: (p.stock || 0) + item.qty });
    }
    showToast("İptal edildi, stok iade edildi");
    return;
  }
  showToast("Durum güncellendi");
};

// FIFO: stok girişlerinden kalıcı düşüm yapar, toplam maliyeti döner
async function consumeFIFO(productId, qty) {
  const snap = await getDocs(collection(db, "stockEntries"));
  const entries = snap.docs.map(d => ({ id: d.id, ...d.data() }))
    .filter(e => e.productId === productId && (e.remaining ?? e.qty) > 0)
    .sort((a, b) => new Date(a.date) - new Date(b.date));
  if (entries.length === 0) return { costTotal: null, estimated: false };
  let kalan = qty, total = 0;
  for (const e of entries) {
    if (kalan <= 0) break;
    const rem = e.remaining ?? e.qty;
    const take = Math.min(kalan, rem);
    total += take * e.cost;
    await updateDoc(doc(db, "stockEntries", e.id), { remaining: rem - take });
    kalan -= take;
  }
  if (kalan > 0) total += kalan * entries[entries.length - 1].cost; // giriş yetersiz: son maliyetle tahmin
  return { costTotal: total, estimated: kalan > 0 };
}

async function completeOrder(order) {
  const itemsWithCost = [];
  for (const item of order.items) {
    const it = { ...item };
    if (it.manual) {
      if (it.cost) it.costTotal = it.cost * it.qty;
    } else {
      const p = products.find(x => x.id === it.id);
      if (p && p.unstocked) {
        // sipariş üzerine ürün: stok düşümü yok, maliyet üründeki alış fiyatından
        if (p.cost) { it.cost = p.cost; it.costTotal = p.cost * it.qty; }
      } else if (p) {
        await updateDoc(doc(db, "products", it.id), { stock: (p.stock || 0) - it.qty });
        const fifo = await consumeFIFO(it.id, it.qty);
        if (fifo.costTotal !== null) { it.costTotal = fifo.costTotal; if (fifo.estimated) it.costEstimated = true; }
        else if (p.cost) { it.costTotal = p.cost * it.qty; it.costEstimated = true; }
      }
    }
    itemsWithCost.push(it);
  }
  await updateDoc(doc(db, "orders", order.id), { status: "teslim-bekliyor", items: itemsWithCost });
  if (order.uid) {
    const uRef = doc(db, "users", order.uid);
    const uSnap = await getDoc(uRef);
    if (uSnap.exists()) {
      const ud = uSnap.data();
      await updateDoc(uRef, { orderCount: (ud.orderCount || 0) + 1, totalSpent: (ud.totalSpent || 0) + order.total });
    }
  }
  showToast("Stok düşüldü, müşteri teslim onayı bekleniyor");
}

window.resolveDeliveryIssue = async function (id) {
  if (!confirm('Eksik ürünler tamamlandı mı? Sipariş "Tamamlandı" olacak.\n\nNot: Stok tekrar düşülmez.')) return;
  await updateDoc(doc(db, "orders", id), { issueResolved: true, deliveryIssue: false, status: "tamamlandi", deliveryConfirmedAt: new Date().toISOString() });
  showToast("Çözüldü, sipariş tamamlandı");
};

window.deleteOrder = async function (id) {
  const order = allOrders.find(o => o.id === id);
  if (!order) return;
  if (!confirm(`${order.num} silinsin mi? Bu işlem geri alınamaz.`)) return;
  if (order.status === "tamamlandi" || order.status === "teslim-bekliyor") {
    for (const item of order.items) {
      if (item.manual) continue;
      const p = products.find(x => x.id === item.id);
      if (p) await updateDoc(doc(db, "products", item.id), { stock: (p.stock || 0) + item.qty });
    }
    if (order.uid) {
      const uRef = doc(db, "users", order.uid);
      const uSnap = await getDoc(uRef);
      if (uSnap.exists()) {
        const ud = uSnap.data();
        await updateDoc(uRef, { orderCount: Math.max(0, (ud.orderCount || 0) - 1), totalSpent: Math.max(0, (ud.totalSpent || 0) - order.total) });
      }
    }
  }
  await deleteDoc(doc(db, "orders", id));
  showToast("Sipariş silindi");
};

// ---------- sipariş düzenleme ----------
window.startEdit = function (id) {
  const o = allOrders.find(x => x.id === id);
  if (!o) return;
  editingOrderId = id;
  editItems = (o.items || []).map(i => ({ ...i }));
  renderOrders();
};

window.cancelEdit = function () { editingOrderId = null; editItems = []; renderOrders(); };

function editCard(o) {
  const t = itemTotals(editItems);
  const inCart = new Set(editItems.filter(i => !i.manual).map(i => i.id));
  const addable = products.filter(p => !inCart.has(p.id));
  return `<div class="o-card" style="border-top-width:2px">
    <div class="o-head">
      <span><span class="num" style="font-weight:500">${esc(o.num)}</span> <span class="eyebrow" style="margin-left:10px">Düzenleniyor</span></span>
      <span class="eyebrow">${esc(o.date || "")}</span>
    </div>
    <div class="o-meta">${esc(o.cafe)}</div>
    <div style="margin-top:10px">
      ${editItems.map((i, idx) => `
        <div class="edit-row">
          <span style="flex:1;min-width:140px">${esc(i.name)}${i.manual ? `<span class="tag-man">MANUEL</span>` : ""}${i.priceEdited ? `<span class="tag-ozel">ÖZEL</span>` : ""}</span>
          <label class="eyebrow">Adet <input type="number" min="1" value="${i.qty}" onchange="editQty(${idx}, this.value)"></label>
          <label class="eyebrow">Birim ${TL}<input type="number" step="0.01" min="0" value="${i.price}" onchange="editPrice(${idx}, this.value)"></label>
          <span class="num" style="min-width:80px;text-align:right">${TL}${fmt(i.price * i.qty)}</span>
          <button class="x-btn" onclick="editRemove(${idx})" aria-label="Kalemi sil">×</button>
        </div>`).join("")}
    </div>
    <div class="toolbar" style="padding-left:0;padding-right:0">
      <select class="sel" id="edit-add-sel">
        <option value="">Katalogdan ekle…</option>
        ${addable.map(p => `<option value="${p.id}">No ${esc(p.code || "—")} · ${esc(p.name)} — ${fmt(p.price)}</option>`).join("")}
      </select>
      <button class="btn-ghost" onclick="editAddCatalog()">Ekle</button>
      <button class="btn-ghost" onclick="editAddManualRow()">Manuel kalem</button>
    </div>
    <div id="edit-manual-form" style="display:none;margin-top:10px;border:0.5px solid var(--hair);padding:12px 14px">
      <div class="eyebrow" style="margin-bottom:4px">Manuel kalem — sadece bu siparişte geçerli, stoğa işlenmez</div>
      <label class="lbl">Ürün adı</label><input class="field" id="em-name">
      <div style="display:flex;gap:18px">
        <span style="flex:1"><label class="lbl">Birim fiyat (${TL}, KDV hariç)</label><input class="field" type="number" step="0.01" min="0" id="em-price"></span>
        <span style="flex:1"><label class="lbl">Adet</label><input class="field" type="number" min="1" value="1" id="em-qty"></span>
        <span style="flex:1"><label class="lbl">KDV %</label><input class="field" type="number" min="0" max="100" value="20" id="em-vat"></span>
      </div>
      <button class="btn-ghost" style="margin-top:12px" onclick="editAddManual()">Kalemi ekle</button>
    </div>
    <div class="o-actions" style="margin-top:14px">
      <span class="num" style="font-size:15px;font-weight:500">${TL}${fmt(t.total)}</span>
      <span class="eyebrow num">+${TL}${fmt(t.totalVat)} KDV = ${TL}${fmt(t.totalWithVat)}</span>
      <span style="flex:1"></span>
      <button class="btn-ghost" onclick="cancelEdit()">Vazgeç</button>
      <button class="btn-ghost" style="background:var(--ink);color:var(--paper)" onclick="saveEdit('${o.id}')">Kaydet</button>
    </div>
  </div>`;
}

window.editQty = (idx, v) => { const n = parseInt(v, 10); editItems[idx].qty = isNaN(n) || n < 1 ? 1 : n; renderOrders(); };
window.editPrice = (idx, v) => {
  const p = num(v);
  editItems[idx].price = p;
  if (!editItems[idx].manual) {
    const cat = products.find(x => x.id === editItems[idx].id);
    if (cat && p !== cat.price) { editItems[idx].priceEdited = true; editItems[idx].listPrice = cat.price; }
    else { delete editItems[idx].priceEdited; delete editItems[idx].listPrice; }
  }
  editItems[idx].vatAmount = editItems[idx].price * editItems[idx].qty * vatOf(editItems[idx]);
  renderOrders();
};
window.editRemove = idx => { editItems.splice(idx, 1); renderOrders(); };

window.editAddCatalog = function () {
  const id = $("edit-add-sel")?.value;
  if (!id) return;
  const p = products.find(x => x.id === id);
  if (!p) return;
  editItems.push({ id: p.id, code: p.code, name: p.name, qty: 1, price: p.price, vat: vatOf(p), vatAmount: p.price * vatOf(p) });
  renderOrders();
};

window.editAddManualRow = function () {
  const f = $("edit-manual-form");
  f.style.display = f.style.display === "none" ? "block" : "none";
};

window.editAddManual = function () {
  const name = $("em-name").value.trim();
  const price = num($("em-price").value);
  const qty = Math.max(1, parseInt($("em-qty").value, 10) || 1);
  const vat = Math.max(0, num($("em-vat").value)) / 100;
  if (!name || price <= 0) { showToast("Ad ve fiyat gerekli"); return; }
  editItems.push({ manual: true, code: "MNL", name, qty, price, vat, vatAmount: price * qty * vat });
  renderOrders();
};

window.saveEdit = async function (id) {
  if (editItems.length === 0) { showToast("Sipariş boş olamaz — silmek için Sil kullanın"); return; }
  const items = editItems.map(i => ({ ...i, vatAmount: i.price * i.qty * vatOf(i) }));
  const t = itemTotals(items);
  await updateDoc(doc(db, "orders", id), {
    items, total: t.total, totalVat: t.totalVat, totalWithVat: t.totalWithVat,
    edited: true, editedAt: new Date().toISOString()
  });
  editingOrderId = null; editItems = [];
  showToast("Sipariş güncellendi");
};

// =====================================================
// SİPARİŞ GİR
// =====================================================
function renderNewOrder() {
  const selUid = $("ao-user")?.value || "";
  const prevSearch = $("ao-search")?.value || "";
  const prevNote = $("ao-note")?.value || "";
  const prevDate = $("ao-date")?.value || new Date().toISOString().slice(0, 10);
  const selectedUser = adminUsers.find(u => u.uid === selUid);

  const cats = ["Tümü", ...new Set(products.map(p => p.cat).filter(Boolean))];
  const q = prevSearch.toLocaleLowerCase("tr");
  let list = aoCat === "Tümü" ? products : products.filter(p => p.cat === aoCat);
  if (q) list = list.filter(p => (p.name || "").toLocaleLowerCase("tr").includes(q));

  const sumIds = Object.keys(aoCart);
  const sumTotal = sumIds.reduce((s, id) => { const p = products.find(x => x.id === id); return s + (p ? aoPrice(p) * aoCart[id] : 0); }, 0)
    + aoManual.reduce((s, m) => s + m.price * m.qty, 0);

  $("pane-neworder").innerHTML = `
  <div class="ao-grid">
    <div>
      <div class="section" style="padding-bottom:0">
        <div class="section-title">Müşteri</div>
        <select class="sel" id="ao-user" style="width:100%;margin-top:8px" onchange="renderNewOrderKeep()">
          <option value="">Müşteri seçin…</option>
          ${adminUsers.map(u => `<option value="${u.uid}" ${u.uid === selUid ? "selected" : ""}>${esc(u.cafe)} — ${esc(u.name)}</option>`).join("")}
        </select>
        ${selectedUser ? `<div class="o-meta" style="margin-top:8px">${esc(selectedUser.phone || "")} · ${esc(selectedUser.email || "")}</div>` : ""}
        <label class="lbl" for="ao-date">Sipariş tarihi</label>
        <input class="field" type="date" id="ao-date" value="${prevDate}">
        <label class="lbl" for="ao-note">Not</label>
        <textarea class="field" id="ao-note">${esc(prevNote)}</textarea>
      </div>
      <div class="section">
        <div class="section-title">Ürünler</div>
        <input class="field" id="ao-search" placeholder="Ürün ara" value="${esc(prevSearch)}" oninput="renderNewOrderKeep()">
        <div class="cats" style="padding:12px 0 0">
          ${cats.map(c => `<button class="cat ${c === aoCat ? "active" : ""}" onclick="setAoCat('${esc(c)}')">${esc(c)}</button>`).join("")}
        </div>
        <div class="ao-list" style="margin-top:6px">
          ${list.map(p => {
            const qty = aoCart[p.id] || 0;
            return `<div class="ao-item">
              <div class="ao-item-info">
                <div class="eyebrow">No ${esc(p.code || "—")} · ${esc(p.cat || "")}</div>
                <div>${esc(p.name)} <span class="num" style="color:var(--soft)">— ${TL}${fmt(p.price)}</span></div>
              </div>
              <span class="qty" style="margin:0">
                <button onclick="aoDec('${p.id}')" aria-label="Azalt">−</button>
                <input type="number" min="0" value="${qty}" onchange="aoSet('${p.id}', this.value)" aria-label="Adet">
                <button onclick="aoInc('${p.id}')" aria-label="Artır">+</button>
              </span>
            </div>`;
          }).join("")}
        </div>
        <div style="margin-top:16px;border:0.5px solid var(--hair);padding:12px 14px">
          <div class="eyebrow" style="margin-bottom:4px">Manuel kalem — sadece bu siparişte, stoğa işlenmez</div>
          <label class="lbl">Ürün adı</label><input class="field" id="am-name">
          <div style="display:flex;gap:14px;flex-wrap:wrap">
            <span style="flex:1;min-width:100px"><label class="lbl">Birim ${TL} (KDV hariç)</label><input class="field" type="number" step="0.01" min="0" id="am-price"></span>
            <span style="flex:1;min-width:70px"><label class="lbl">Adet</label><input class="field" type="number" min="1" value="1" id="am-qty"></span>
            <span style="flex:1;min-width:70px"><label class="lbl">KDV %</label><input class="field" type="number" min="0" max="100" value="20" id="am-vat"></span>
            <span style="flex:1;min-width:100px"><label class="lbl">Alış ${TL} (ops.)</label><input class="field" type="number" step="0.01" min="0" id="am-cost"></span>
          </div>
          <button class="btn-ghost" style="margin-top:12px" onclick="aoAddManual()">Kalemi ekle</button>
        </div>
      </div>
    </div>

    <div>
      <div class="section">
        <div class="section-title">Sipariş özeti</div>
        ${sumIds.length === 0 && aoManual.length === 0 ? `<div class="empty" style="padding:24px 0">Henüz ürün yok</div>` : ""}
        ${sumIds.map(id => {
          const p = products.find(x => x.id === id); if (!p) return "";
          const pr = aoPrice(p);
          const edited = aoPrices[id] !== undefined;
          return `<div class="sum-row">
            <span style="flex:1;min-width:0">${esc(p.name)} ×${aoCart[id]}${edited ? `<span class="tag-ozel">ÖZEL</span>` : ""}</span>
            <span style="display:flex;align-items:center;gap:4px">${TL}<input type="number" step="0.01" min="0" value="${pr}" onchange="aoSetPrice('${p.id}', this.value)" title="Birim fiyat (liste ₺${p.price})"></span>
            <span class="num" style="min-width:76px;text-align:right;font-weight:500">${TL}${fmt(pr * aoCart[id])}</span>
          </div>`;
        }).join("")}
        ${aoManual.map((m, idx) => `<div class="sum-row">
            <span style="flex:1;min-width:0">${esc(m.name)} ×${m.qty}<span class="tag-man">MANUEL</span></span>
            <span class="num">${TL}${fmt(m.price)}</span>
            <span class="num" style="min-width:76px;text-align:right;font-weight:500">${TL}${fmt(m.price * m.qty)}</span>
            <button class="x-btn" onclick="aoRemoveManual(${idx})" aria-label="Kalemi sil">×</button>
          </div>`).join("")}
        ${(sumIds.length || aoManual.length) ? `
          <div class="total-line"><span>Toplam (KDV hariç)</span><span class="num">${TL}${fmt(sumTotal)}</span></div>
          <button class="btn-solid" onclick="submitAdminOrder()">Siparişi kaydet</button>` : ""}
      </div>
    </div>
  </div>`;
}
window.renderNewOrderKeep = function () {
  const el = $("ao-search");
  const pos = el ? el.selectionStart : null;
  renderNewOrder();
  if (pos !== null) { const n = $("ao-search"); n.focus(); n.setSelectionRange(pos, pos); }
};

function aoPrice(p) { return aoPrices[p.id] !== undefined ? aoPrices[p.id] : p.price; }
window.setAoCat = c => { aoCat = c; renderNewOrder(); };
window.aoInc = id => { aoCart[id] = (aoCart[id] || 0) + 1; renderNewOrder(); };
window.aoDec = id => { aoCart[id] = (aoCart[id] || 1) - 1; if (aoCart[id] <= 0) { delete aoCart[id]; delete aoPrices[id]; } renderNewOrder(); };
window.aoSet = (id, v) => { const n = parseInt(v, 10); if (isNaN(n) || n <= 0) { delete aoCart[id]; delete aoPrices[id]; } else aoCart[id] = n; renderNewOrder(); };
window.aoSetPrice = (id, v) => {
  const p = products.find(x => x.id === id);
  const n = num(v);
  if (n <= 0 || (p && n === p.price)) delete aoPrices[id]; else aoPrices[id] = n;
  renderNewOrder();
};
window.aoAddManual = function () {
  const name = $("am-name").value.trim();
  const price = num($("am-price").value);
  const qty = Math.max(1, parseInt($("am-qty").value, 10) || 1);
  const vat = Math.max(0, num($("am-vat").value)) / 100;
  const cost = num($("am-cost").value);
  if (!name || price <= 0) { showToast("Ad ve fiyat gerekli"); return; }
  const item = { name, price, qty, vat };
  if (cost > 0) item.cost = cost;
  aoManual.push(item);
  renderNewOrder();
};
window.aoRemoveManual = idx => { aoManual.splice(idx, 1); renderNewOrder(); };

window.submitAdminOrder = async function () {
  const uid = $("ao-user")?.value;
  if (!uid) { showToast("Müşteri seçin"); return; }
  const user = adminUsers.find(u => u.uid === uid);
  if (!user) return;
  if (Object.keys(aoCart).length === 0 && aoManual.length === 0) { showToast("Sipariş boş"); return; }

  const items = Object.keys(aoCart).map(id => {
    const p = products.find(x => x.id === id);
    const pr = aoPrice(p);
    const it = { id: p.id, code: p.code, name: p.name, qty: aoCart[id], price: pr, vat: vatOf(p), vatAmount: pr * aoCart[id] * vatOf(p) };
    if (aoPrices[id] !== undefined) { it.listPrice = p.price; it.priceEdited = true; }
    return it;
  }).concat(aoManual.map(m => {
    const it = { manual: true, code: "MNL", name: m.name, qty: m.qty, price: m.price, vat: m.vat, vatAmount: m.price * m.qty * m.vat };
    if (m.cost) it.cost = m.cost;
    return it;
  }));

  const t = itemTotals(items);
  const dVal = $("ao-date")?.value;
  const d = dVal ? new Date(dVal) : new Date();

  await addDoc(collection(db, "orders"), {
    num: "SP" + Date.now().toString().slice(-6),
    uid, cafe: user.cafe, contact: user.name, phone: user.phone || "",
    note: $("ao-note")?.value || "",
    items, total: t.total, totalVat: t.totalVat, totalWithVat: t.totalWithVat,
    status: "bekliyor",
    createdAt: d.toISOString(),
    date: d.toLocaleDateString("tr-TR"),
    addedByAdmin: true
  });
  aoCart = {}; aoPrices = {}; aoManual = [];
  showToast(`${user.cafe} için sipariş oluşturuldu`);
  renderNewOrder();
};

// =====================================================
// PROFORMA
// =====================================================
window.generateProforma = function (orderId) {
  const o = allOrders.find(x => x.id === orderId);
  if (!o) return;
  const totalVat = o.totalVat ?? o.items.reduce((s, i) => s + i.price * i.qty * vatOf(i), 0);
  const totalWithVat = o.totalWithVat ?? (o.total + totalVat);
  const f = n => new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

  const rows = o.items.map(i => {
    const lineNet = i.price * i.qty;
    const lineVat = lineNet * vatOf(i);
    return `<tr>
      <td>${esc(i.code || "—")}</td>
      <td>${esc(i.name)}</td>
      <td class="r">${i.qty}</td>
      <td class="r">₺${f(i.price)}</td>
      <td class="r">%${Math.round(vatOf(i) * 100)}</td>
      <td class="r">₺${f(lineVat)}</td>
      <td class="r b">₺${f(lineNet + lineVat)}</td>
    </tr>`;
  }).join("");

  const html = `<!DOCTYPE html><html lang="tr"><head><meta charset="UTF-8">
<title>Proforma ${esc(o.num)}</title>
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family:-apple-system,"Segoe UI",Arial,sans-serif; color:#141414; background:#fff; padding:48px; font-size:13px; }
  .top { display:flex; justify-content:space-between; align-items:baseline; padding-bottom:14px; border-bottom:2px solid #141414; }
  .mark { font-size:18px; letter-spacing:6px; font-weight:600; }
  .doc { text-align:right; }
  .doc h1 { font-size:13px; letter-spacing:3px; font-weight:600; }
  .doc .sub { font-size:11px; color:#77766F; margin-top:2px; }
  .parties { display:flex; gap:40px; margin:26px 0; }
  .party { flex:1; }
  .plbl { font-size:9px; letter-spacing:2px; text-transform:uppercase; color:#A3A29C; margin-bottom:6px; }
  .pname { font-size:15px; font-weight:600; }
  .pdet { font-size:12px; color:#77766F; margin-top:2px; }
  table { width:100%; border-collapse:collapse; margin-top:6px; }
  th { font-size:9px; letter-spacing:1.5px; text-transform:uppercase; color:#A3A29C; text-align:left; padding:8px 8px; border-bottom:1px solid #141414; font-weight:600; }
  td { padding:9px 8px; border-bottom:0.5px solid #E3E1DA; font-variant-numeric:tabular-nums; }
  .r { text-align:right; } th.r { text-align:right; }
  .b { font-weight:600; }
  .totals { margin-left:auto; width:300px; margin-top:16px; }
  .trow { display:flex; justify-content:space-between; padding:6px 0; border-bottom:0.5px solid #E3E1DA; font-variant-numeric:tabular-nums; }
  .trow.grand { border-bottom:0; border-top:2px solid #141414; margin-top:4px; padding-top:10px; font-size:16px; font-weight:600; }
  .note { margin-top:28px; font-size:12px; color:#77766F; border:0.5px solid #E3E1DA; padding:10px 14px; }
  .foot { margin-top:44px; padding-top:14px; border-top:0.5px solid #E3E1DA; font-size:10px; color:#A3A29C; text-align:center; letter-spacing:0.5px; }
  .print-btn { position:fixed; top:16px; right:16px; background:#141414; color:#fff; border:0; padding:10px 20px; font-size:11px; letter-spacing:2px; cursor:pointer; }
  @media print { .print-btn { display:none; } body { padding:24px; } }
</style></head><body>
<button class="print-btn" onclick="window.print()">YAZDIR</button>
<div class="top">
  <span class="mark">FLAT</span>
  <div class="doc"><h1>PROFORMA</h1><div class="sub">${esc(o.num)} · ${esc(o.date || "")}</div></div>
</div>
<div class="parties">
  <div class="party"><div class="plbl">Satıcı</div><div class="pname">Flat Coffee &amp; Cake</div><div class="pdet">Merkez Üretim</div></div>
  <div class="party"><div class="plbl">Alıcı</div><div class="pname">${esc(o.cafe)}</div><div class="pdet">${esc(o.contact)}${o.phone ? " · " + esc(o.phone) : ""}</div></div>
</div>
<table>
  <thead><tr><th>No</th><th>Ürün</th><th class="r">Adet</th><th class="r">Birim</th><th class="r">KDV</th><th class="r">KDV Tutarı</th><th class="r">Toplam</th></tr></thead>
  <tbody>${rows}</tbody>
</table>
<div class="totals">
  <div class="trow"><span>Ara toplam</span><span>₺${f(o.total)}</span></div>
  <div class="trow"><span>Toplam KDV</span><span>₺${f(totalVat)}</span></div>
  <div class="trow grand"><span>Genel toplam</span><span>₺${f(totalWithVat)}</span></div>
</div>
${o.note ? `<div class="note">Not: ${esc(o.note)}</div>` : ""}
<div class="foot">Bu belge proforma niteliğinde olup resmi fatura değildir · Flat Coffee &amp; Cake · ${new Date().toLocaleDateString("tr-TR")}</div>
</body></html>`;

  const w = window.open("", "_blank");
  if (!w) { showToast("Açılır pencere engellendi — tarayıcı izni verin"); return; }
  w.document.write(html);
  w.document.close();
};

// =====================================================
// ÜRÜNLER
// =====================================================
let prodFilter = "Tümü";
let prodOpenId = null; // stok girişi açık ürün
let prodEditId = null; // detay düzenleme açık ürün

function stockBadge(p) {
  if (p.unstocked) return `<span class="eyebrow">Sipariş üzerine</span>`;
  const s = p.stock ?? 0;
  const min = p.minStock ?? 5;
  if (s < 0) return `<span class="stock-note low">Eksik · ${s} — en az ${-s} alınmalı</span>`;
  if (s === 0) return `<span class="stock-note out">Tükendi</span>`;
  if (s <= min) return `<span class="stock-note low">Kritik · ${s}</span>`;
  return `<span class="eyebrow num">Stok ${s}</span>`;
}

function renderProducts() {
  const search = $("pr-search")?.value || "";
  const q = search.toLocaleLowerCase("tr");
  let list = prodFilter === "Tümü" ? products : products.filter(p => p.cat === prodFilter);
  if (q) list = list.filter(p => (p.name || "").toLocaleLowerCase("tr").includes(q) || String(p.code || "").includes(q));
  const kritik = products.filter(p => !p.unstocked && (p.stock ?? 0) <= (p.minStock ?? 5));
  const cats = ["Tümü", ...siteCategories.map(c => c.name)];

  $("pane-products").innerHTML = `
    <div class="stats">
      <div class="stat"><div class="stat-num">${products.length}</div><div class="stat-lbl">Ürün</div></div>
      <div class="stat ${kritik.length ? "alert" : ""}"><div class="stat-num">${kritik.length}</div><div class="stat-lbl">Kritik stok</div></div>
      <div class="stat"><div class="stat-num">${siteCategories.length}</div><div class="stat-lbl">Kategori</div></div>
    </div>

    <div class="section" style="padding-bottom:0">
      <div class="section-title">Yeni ürün</div>
      <div style="display:flex;gap:16px;flex-wrap:wrap">
        <span style="flex:1;min-width:110px"><label class="lbl">Kod * <button class="link" style="font-size:10px" onclick="suggestCode()">sıradaki</button></label><input class="field" id="np-code"></span>
        <span style="flex:2;min-width:170px"><label class="lbl">Ürün adı *</label><input class="field" id="np-name"></span>
        <span style="flex:1;min-width:110px"><label class="lbl">Fiyat ${TL} (KDV hariç) *</label><input class="field" type="number" step="0.01" min="0" id="np-price"></span>
        <span style="flex:1;min-width:130px"><label class="lbl">Kategori *</label>
          <select class="sel" id="np-cat" style="width:100%;margin-top:6px">
            <option value="">Seçin…</option>
            ${siteCategories.map(c => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join("")}
          </select></span>
      </div>
      <div style="display:flex;gap:16px;flex-wrap:wrap">
        <span style="flex:1;min-width:110px"><label class="lbl">KDV</label>
          <select class="sel" id="np-vat" style="width:100%;margin-top:6px">
            <option value="0.20">%20</option><option value="0.10">%10</option><option value="0.01">%1</option><option value="0">Yok</option>
          </select></span>
        <span style="flex:1;min-width:110px"><label class="lbl">Başlangıç stok</label><input class="field" type="number" min="0" id="np-stock" placeholder="0"></span>
        <span style="flex:1;min-width:110px"><label class="lbl">Kritik eşik</label><input class="field" type="number" min="0" id="np-min" placeholder="5"></span>
        <span style="flex:1;min-width:90px"><label class="lbl">Emoji</label><input class="field" id="np-emoji" placeholder="☕"></span>
        <span style="flex:2;min-width:180px"><label class="lbl">Fotoğraf URL</label><input class="field" id="np-img" placeholder="https://…"></span>
        <span style="flex:1;min-width:130px"><label class="lbl">Temin yeri</label><input class="field" id="np-temin" placeholder="Merkez üretim"></span>
        <span style="flex:1;min-width:110px"><label class="lbl">Alış fiyatı ${TL}</label><input class="field" type="number" step="0.01" min="0" id="np-cost" placeholder="—"></span>
      </div>
      <label style="display:flex;align-items:center;gap:8px;margin-top:14px;font-size:13px;cursor:pointer">
        <input type="checkbox" id="np-unstocked" style="width:15px;height:15px;accent-color:var(--ink)">
        Sipariş üzerine <span class="eyebrow">— stok takibi yapılmaz, tedarik listesinde çıkar</span>
      </label>
      <button class="btn-ghost" style="margin-top:14px" onclick="addProduct()">Ürünü ekle</button>
    </div>

    <div class="section" style="padding-bottom:0">
      <div class="section-title">Kategoriler</div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:10px">
        ${siteCategories.map(c => `<span style="border:0.5px solid var(--hair);padding:4px 10px;font-size:12px;display:inline-flex;gap:8px;align-items:center">${esc(c.name)}<button class="x-btn" style="font-size:13px" onclick="deleteCategory('${c.id}', '${esc(c.name)}')" aria-label="Kategoriyi sil">×</button></span>`).join("")}
        <input class="field" id="new-cat" placeholder="Yeni kategori" style="width:140px;padding:4px 0">
        <button class="btn-ghost" onclick="addCategory()">Ekle</button>
      </div>
    </div>

    <div class="section">
      <div class="section-title">Katalog</div>
      <input class="field" id="pr-search" placeholder="Ürün ara" value="${esc(search)}" oninput="renderProductsKeep()">
      <div class="cats" style="padding:12px 0 0">
        ${cats.map(c => `<button class="cat ${c === prodFilter ? "active" : ""}" onclick="setProdFilter('${esc(c)}')">${esc(c)}</button>`).join("")}
      </div>
      <div style="margin-top:6px">
        ${list.map(p => prodRow(p)).join("") || `<div class="empty">Ürün yok</div>`}
      </div>
    </div>`;
}
window.renderProductsKeep = function () {
  const el = $("pr-search");
  const pos = el ? el.selectionStart : null;
  renderProducts();
  if (pos !== null) { const n = $("pr-search"); n.focus(); n.setSelectionRange(pos, pos); }
};
window.setProdFilter = c => { prodFilter = c; renderProducts(); };

function prodRow(p) {
  const open = prodOpenId === p.id;
  const editing = prodEditId === p.id;
  return `<div class="edit-row" style="align-items:flex-start;padding:12px 0">
    <div style="flex:2;min-width:160px">
      <div class="eyebrow">No ${esc(p.code || "—")} · ${esc(p.cat || "—")}</div>
      <div>${p.emoji || ""} ${esc(p.name)}</div>
      <div style="margin-top:3px">${stockBadge(p)}${p.img ? ` <span class="eyebrow">foto ✓</span>` : ""}${p.cost ? ` <span class="eyebrow num">alış ${TL}${fmt(p.cost)}</span>` : ""}</div>
    </div>
    <label class="eyebrow">Fiyat ${TL}<input type="number" step="0.01" min="0" value="${p.price}" id="pp-${p.id}"></label>
    <label class="eyebrow">Stok <input type="number" value="${p.unstocked ? "" : (p.stock ?? 0)}" placeholder="${p.unstocked ? "—" : "0"}" id="ps-${p.id}" ${p.unstocked ? 'disabled style="opacity:.35"' : ""}></label>
    <label class="eyebrow">Eşik <input type="number" min="0" value="${p.minStock ?? 5}" id="pm-${p.id}" style="width:52px"></label>
    <label class="eyebrow">Temin <input type="text" value="${esc(p.temin || "")}" id="pt-${p.id}" style="width:110px;border:0;border-bottom:0.5px solid var(--hair);background:transparent;font-family:inherit;font-size:13px;padding:4px 0"></label>
    <label class="eyebrow">KDV <select class="sel" id="pv-${p.id}">
      <option value="0.20" ${vatOf(p) === 0.20 ? "selected" : ""}>%20</option>
      <option value="0.10" ${vatOf(p) === 0.10 ? "selected" : ""}>%10</option>
      <option value="0.01" ${vatOf(p) === 0.01 ? "selected" : ""}>%1</option>
      <option value="0" ${vatOf(p) === 0 ? "selected" : ""}>Yok</option>
    </select></label>
    <span style="display:flex;gap:8px;align-items:center;padding-top:12px">
      <button class="btn-ghost" onclick="saveProduct('${p.id}')">Kaydet</button>
      <button class="btn-ghost" onclick="toggleProdEdit('${p.id}')">${editing ? "Kapat" : "Detay"}</button>
      ${p.unstocked ? "" : `<button class="btn-ghost" onclick="toggleStockEntry('${p.id}')">Stok girişi</button>`}
      <button class="x-btn" onclick="deleteProduct('${p.id}', '${esc(p.name)}')" aria-label="Ürünü sil">×</button>
    </span>

    ${editing ? `<div style="flex-basis:100%;border:0.5px solid var(--hair);padding:14px;margin-top:8px">
      <div class="eyebrow" style="margin-bottom:6px">Ürün detayları</div>
      <div style="display:flex;gap:16px;flex-wrap:wrap">
        <span style="flex:1;min-width:100px"><label class="lbl">Kod</label><input class="field" id="ec-${p.id}" value="${esc(p.code || "")}"></span>
        <span style="flex:2;min-width:180px"><label class="lbl">Ürün adı</label><input class="field" id="en-${p.id}" value="${esc(p.name || "")}"></span>
        <span style="flex:1;min-width:130px"><label class="lbl">Kategori</label>
          <select class="sel" id="ek-${p.id}" style="width:100%;margin-top:6px">
            ${siteCategories.map(c => `<option value="${esc(c.name)}" ${c.name === p.cat ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
            ${siteCategories.some(c => c.name === p.cat) ? "" : `<option value="${esc(p.cat || "")}" selected>${esc(p.cat || "—")}</option>`}
          </select></span>
      </div>
      <div style="display:flex;gap:16px;flex-wrap:wrap">
        <span style="flex:1;min-width:110px"><label class="lbl">Alış fiyatı ${TL}</label><input class="field" type="number" step="0.01" min="0" id="eb-${p.id}" value="${p.cost ?? ""}" placeholder="—"></span>
        <span style="flex:1;min-width:90px"><label class="lbl">Emoji</label><input class="field" id="ee-${p.id}" value="${esc(p.emoji || "")}"></span>
        <span style="flex:2;min-width:180px"><label class="lbl">Fotoğraf URL</label><input class="field" id="ei-${p.id}" value="${esc(p.img || "")}" placeholder="https://…"></span>
      </div>
      <label style="display:flex;align-items:center;gap:8px;margin-top:14px;font-size:13px;cursor:pointer">
        <input type="checkbox" id="eu-${p.id}" ${p.unstocked ? "checked" : ""} style="width:15px;height:15px;accent-color:var(--ink)">
        Sipariş üzerine <span class="eyebrow">— stok takibi yapılmaz, tedarik listesinde çıkar</span>
      </label>
      <div class="eyebrow" style="margin-top:8px">Sipariş üzerine ürünlerde maliyet, buradaki alış fiyatından hesaplanır.</div>
      <button class="btn-ghost" style="margin-top:12px" onclick="saveProductDetail('${p.id}')">Detayları kaydet</button>
    </div>` : ""}

    ${open ? `<div style="flex-basis:100%;border:0.5px solid var(--hair);padding:12px 14px;margin-top:8px">
      <div class="eyebrow" style="margin-bottom:4px">Stok girişi — ${esc(p.name)}</div>
      <div style="display:flex;gap:14px;flex-wrap:wrap;align-items:flex-end">
        <span><label class="lbl">Miktar</label><input class="field" type="number" min="1" id="se-qty" style="width:100px"></span>
        <span><label class="lbl">Birim alış ${TL}</label><input class="field" type="number" step="0.01" min="0" id="se-cost" style="width:120px"></span>
        <button class="btn-ghost" onclick="addStockEntry('${p.id}')">Kaydet</button>
      </div>
      <div class="eyebrow" style="margin-top:8px">Giriş, stok adedini artırır; maliyet FIFO ile sipariş tamamlanırken düşülür.</div>
    </div>` : ""}
  </div>`;
}

window.toggleStockEntry = id => { prodOpenId = prodOpenId === id ? null : id; renderProducts(); };

window.suggestCode = function () {
  const nums = products.map(p => parseInt(p.code, 10)).filter(n => !isNaN(n));
  const next = (nums.length ? Math.max(...nums) : 0) + 1;
  $("np-code").value = String(next).padStart(3, "0");
};

window.addProduct = async function () {
  const code = $("np-code").value.trim();
  const name = $("np-name").value.trim();
  const price = num($("np-price").value);
  const cat = $("np-cat").value;
  if (!code || !name || price <= 0 || !cat) { showToast("Kod, ad, fiyat ve kategori zorunlu"); return; }
  if (products.some(p => p.code === code)) { showToast("Bu kod zaten kullanımda"); return; }
  const data = {
    code, name, price, cat,
    vat: Number($("np-vat").value),
    stock: parseInt($("np-stock").value, 10) || 0,
    minStock: parseInt($("np-min").value, 10) || 5,
    emoji: $("np-emoji").value.trim(),
    unstocked: $("np-unstocked").checked
  };
  const img = $("np-img").value.trim();
  if (img) data.img = img;
  const temin = $("np-temin").value.trim();
  if (temin) data.temin = temin;
  const cost = num($("np-cost").value);
  if (cost > 0) data.cost = cost;
  await addDoc(collection(db, "products"), data);
  showToast("Ürün eklendi");
};

window.saveProduct = async function (id) {
  const price = num($("pp-" + id).value);
  if (price <= 0) { showToast("Geçerli fiyat girin"); return; }
  const upd = {
    price,
    minStock: parseInt($("pm-" + id).value, 10) || 5,
    vat: Number($("pv-" + id).value),
    temin: $("pt-" + id)?.value.trim() || ""
  };
  const stockEl = $("ps-" + id);
  if (stockEl && !stockEl.disabled) upd.stock = parseInt(stockEl.value, 10) || 0;
  await updateDoc(doc(db, "products", id), upd);
  showToast("Kaydedildi");
};

window.deleteProduct = async function (id, name) {
  if (!confirm(`"${name}" silinsin mi? Geçmiş siparişlerdeki kayıtları etkilenmez.`)) return;
  await deleteDoc(doc(db, "products", id));
  showToast("Silindi");
};

window.addStockEntry = async function (productId) {
  const qty = parseInt($("se-qty").value, 10);
  const cost = num($("se-cost").value);
  if (!qty || qty < 1 || cost <= 0) { showToast("Miktar ve alış fiyatı gerekli"); return; }
  await addDoc(collection(db, "stockEntries"), {
    productId, qty, remaining: qty, cost,
    date: new Date().toISOString(),
    dateStr: new Date().toLocaleDateString("tr-TR")
  });
  const p = products.find(x => x.id === productId);
  await updateDoc(doc(db, "products", productId), { stock: (p?.stock || 0) + qty });
  prodOpenId = null;
  showToast("Stok girişi kaydedildi");
};

window.addCategory = async function () {
  const name = $("new-cat").value.trim();
  if (!name) return;
  if (siteCategories.some(c => c.name.toLocaleLowerCase("tr") === name.toLocaleLowerCase("tr"))) { showToast("Bu kategori zaten var"); return; }
  await addDoc(collection(db, "categories"), { name, order: siteCategories.length + 1 });
  showToast("Kategori eklendi");
};

window.deleteCategory = async function (id, name) {
  const used = products.filter(p => p.cat === name).length;
  if (used > 0) { showToast(`Silinemez — ${used} ürün bu kategoride`); return; }
  if (!confirm(`"${name}" kategorisi silinsin mi?`)) return;
  await deleteDoc(doc(db, "categories", id));
  showToast("Kategori silindi");
};

// =====================================================
// ÜYELER
// =====================================================
async function renderUsers() {
  await loadUsersQuiet();
  const bekleyen = adminUsers.filter(u => u.approved === false);
  $("pane-users").innerHTML = `
    <div class="stats">
      <div class="stat"><div class="stat-num">${adminUsers.length}</div><div class="stat-lbl">Üye</div></div>
      <div class="stat ${bekleyen.length ? "alert" : ""}"><div class="stat-num">${bekleyen.length}</div><div class="stat-lbl">Onay bekleyen</div></div>
    </div>
    ${adminUsers.map(u => userRow(u)).join("") || `<div class="empty">Üye yok</div>`}
    <div style="height:32px"></div>`;
}
async function loadUsersQuiet() {
  const snap = await getDocs(collection(db, "users"));
  adminUsers = snap.docs.map(d => d.data()).sort((a, b) => (a.cafe || "").localeCompare(b.cafe || "", "tr"));
}

function userRow(u) {
  const open = openUserUid === u.uid;
  const orders = open ? allOrders.filter(o => o.uid === u.uid) : [];
  return `<div class="o-card">
    <div class="o-head">
      <span>
        <span style="font-weight:500">${esc(u.cafe || "—")}</span>
        <span class="o-meta" style="display:inline;margin-left:8px">${esc(u.name || "")}</span>
        ${u.approved === false ? `<span class="status bekliyor" style="margin-left:8px">Onay bekliyor</span>` : ""}
        ${u.adminApproved ? `<span class="eyebrow" style="margin-left:8px">Panel yetkili</span>` : ""}
      </span>
      <span class="eyebrow num">${u.orderCount || 0} sipariş · ${(() => {
        const b = userBalance(u.uid);
        return `<b style="color:${b > 0 ? "var(--danger)" : "var(--ok)"}">bakiye ${TL}${fmt(b)}</b>`;
      })()}</span>
    </div>
    <div class="o-meta">${esc(u.phone || "—")} · ${esc(u.email || "—")}</div>
    <div class="o-actions">
      ${u.approved === false ? `<button class="btn-ghost" style="border-color:var(--ok);color:var(--ok)" onclick="approveUser('${u.uid}')">Onayla</button>` : ""}
      <button class="btn-ghost" onclick="toggleAdminAccess('${u.uid}', ${u.adminApproved === true})">${u.adminApproved ? "Panel yetkisini al" : "Panel yetkisi ver"}</button>
      <button class="btn-ghost" onclick="adminSendReset('${esc(u.email || "")}')">Şifre sıfırla</button>
      <button class="btn-ghost" onclick="toggleUserDetail('${u.uid}')">${open ? "Geçmişi kapat" : "Sipariş geçmişi"}</button>
    </div>
    ${open ? `<div style="margin-top:10px;border-top:0.5px solid var(--hair);padding-top:8px">
      ${statement(u.uid)}
      <div class="eyebrow" style="margin-top:16px;color:var(--ink)">Sipariş geçmişi</div>
      ${orders.length === 0 ? `<div class="empty" style="padding:16px 0">Sipariş yok</div>` :
        orders.map(o => `<div class="sum-row">
          <span><span class="num">${esc(o.num)}</span> <span class="status ${esc(o.status)}" style="margin-left:8px">${STATUS_LABEL[o.status] || esc(o.status)}</span></span>
          <span class="eyebrow">${esc(o.date || "")}</span>
          <span class="num" style="min-width:80px;text-align:right">${TL}${fmt(o.total)}</span>
        </div>`).join("")}
    </div>` : ""}
  </div>`;
}

window.toggleUserDetail = uid => { openUserUid = openUserUid === uid ? null : uid; renderUsers(); };

// borç = kesinleşen siparişler (KDV dahil), alacak = tahsilatlar
function userDebits(uid) {
  return allOrders
    .filter(o => o.uid === uid && (o.status === "tamamlandi" || o.status === "teslim-bekliyor"))
    .map(o => ({ date: o.createdAt || "", label: `Sipariş ${o.num}${o.paid ? " · ödendi" : ""}`, debit: o.totalWithVat ?? o.total, credit: 0, paid: o.paid === true }));
}
// açık bakiye = ödenmemiş siparişler − serbest tahsilatlar (avans/iade)
function userBalance(uid) {
  const acik = userDebits(uid).filter(r => !r.paid).reduce((s, r) => s + r.debit, 0);
  const tahsil = payments.filter(p => p.uid === uid).reduce((s, p) => s + p.amount, 0);
  return acik - tahsil;
}

let stStart = "", stEnd = "";
window.setStRange = (s1, s2) => { if (s1 !== null) stStart = s1; if (s2 !== null) stEnd = s2; renderUsers(); };

function statement(uid) {
  const rows = userDebits(uid)
    .concat(payments.filter(p => p.uid === uid).map(p => ({ date: p.date || "", label: "Tahsilat" + (p.note ? " — " + p.note : ""), debit: 0, credit: p.amount, pid: p.id })))
    .sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  const filtered = rows.filter(r => {
    const d = new Date(r.date || 0);
    if (stStart && d < new Date(stStart)) return false;
    if (stEnd && d > new Date(stEnd + "T23:59:59")) return false;
    return true;
  });
  const donemBorc = filtered.reduce((s, r) => s + r.debit, 0);
  const donemTahsil = filtered.reduce((s, r) => s + r.credit, 0);
  return `
    <div class="toolbar" style="padding-left:0;padding-right:0">
      <span class="eyebrow">Dönem</span>
      <input class="field" type="date" value="${stStart}" onchange="setStRange(this.value, null)" style="width:145px;padding:4px 0">
      <span class="eyebrow">—</span>
      <input class="field" type="date" value="${stEnd}" onchange="setStRange(null, this.value)" style="width:145px;padding:4px 0">
      <span style="flex:1"></span>
      <span class="eyebrow num">Dönem: borç ${TL}${fmt(donemBorc)} · ödenmemiş <b style="color:var(--danger)">${TL}${fmt(filtered.filter(r => r.debit && !r.paid).reduce((t, r) => t + r.debit, 0))}</b> · serbest tahsilat ${TL}${fmt(donemTahsil)}</span>
    </div>
    ${filtered.length === 0 ? `<div class="empty" style="padding:14px 0">Bu dönemde hareket yok</div>` :
      filtered.map(r => `<div class="sum-row">
        <span class="eyebrow" style="min-width:86px">${r.date ? new Date(r.date).toLocaleDateString("tr-TR") : "—"}</span>
        <span style="flex:1">${esc(r.label)}</span>
        <span class="num" style="min-width:96px;text-align:right;color:${r.debit ? (r.paid ? "var(--faint)" : "var(--danger)") : "var(--ok)"}">${r.debit ? TL + fmt(r.debit) : "−" + TL + fmt(r.credit)}</span>
        ${r.pid ? `<button class="x-btn" onclick="deletePayment('${r.pid}')" aria-label="Tahsilatı sil">×</button>` : `<span style="width:23px"></span>`}
      </div>`).join("")}
    <div style="display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap;margin-top:14px;border-top:0.5px solid var(--hair);padding-top:10px">
      <span><label class="lbl">Serbest tahsilat ${TL}</label><input class="field" type="number" step="0.01" min="0" id="pay-amount" style="width:120px"></span>
      <span><label class="lbl">Tarih</label><input class="field" type="date" id="pay-date" value="${new Date().toISOString().slice(0,10)}" style="width:145px"></span>
      <span style="flex:1;min-width:140px"><label class="lbl">Not</label><input class="field" id="pay-note" placeholder="Havale, elden…"></span>
      <button class="btn-ghost" onclick="addPayment('${uid}')">Tahsilat kaydet</button>
      <div class="eyebrow" style="flex-basis:100%;margin-top:6px">Sipariş bazlı ödemeler Siparişler sekmesinde "Ödendi işaretle" ile kapatılır. Buradaki serbest tahsilat avans/iade gibi durumlar için — bakiyeden ayrıca düşülür.</div>
    </div>`;
}

window.addPayment = async function (uid) {
  const amount = num($("pay-amount").value);
  if (amount <= 0) { showToast("Geçerli tutar girin"); return; }
  const dateVal = $("pay-date").value;
  await addDoc(collection(db, "payments"), {
    uid, amount,
    date: dateVal ? new Date(dateVal).toISOString() : new Date().toISOString(),
    note: $("pay-note").value.trim(),
    createdAt: new Date().toISOString()
  });
  showToast("Tahsilat kaydedildi");
};

window.deletePayment = async function (id) {
  if (!confirm("Bu tahsilat kaydı silinsin mi?")) return;
  await deleteDoc(doc(db, "payments", id));
  showToast("Tahsilat silindi");
};

window.approveUser = async function (uid) {
  await updateDoc(doc(db, "users", uid), { approved: true });
  showToast("Üye onaylandı");
  renderUsers();
};

window.toggleAdminAccess = async function (uid, has) {
  if (!has && !confirm("Bu üyeye panel yetkisi verilsin mi? Siparişleri, ürünleri ve raporları yönetebilecek.")) return;
  await updateDoc(doc(db, "users", uid), { adminApproved: !has });
  showToast(has ? "Panel yetkisi alındı" : "Panel yetkisi verildi");
  renderUsers();
};

window.adminSendReset = async function (email) {
  if (!email) { showToast("E-posta kayıtlı değil"); return; }
  if (!confirm(`${email} adresine şifre sıfırlama maili gönderilsin mi?`)) return;
  try {
    await sendPasswordResetEmail(auth, email);
    showToast("Sıfırlama maili gönderildi");
  } catch (e) { showToast("Gönderilemedi"); }
};

// =====================================================
// RAPORLAR
// =====================================================
let reportPeriod = "all";

let reportStart = "", reportEnd = "";

function inPeriod(o) {
  const d = new Date(o.createdAt || 0);
  if (reportPeriod === "custom") {
    if (reportStart && d < new Date(reportStart)) return false;
    if (reportEnd && d > new Date(reportEnd + "T23:59:59")) return false;
    return true;
  }
  if (reportPeriod === "all") return true;
  const now = new Date();
  if (reportPeriod === "month") return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
  if (reportPeriod === "prev") {
    const pm = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    return d.getFullYear() === pm.getFullYear() && d.getMonth() === pm.getMonth();
  }
  return true;
}

function renderReports() {
  const done = allOrders.filter(o => (o.status === "tamamlandi" || o.status === "teslim-bekliyor") && inPeriod(o));
  let revenue = 0, cost = 0, unknown = 0;
  const rows = done.map(o => {
    const oCost = (o.items || []).reduce((s, i) => {
      if (i.costTotal !== undefined) return s + i.costTotal;
      if (i.cost !== undefined) return s + i.cost * i.qty;
      unknown++;
      return s;
    }, 0);
    revenue += o.total; cost += oCost;
    const profit = o.total - oCost;
    return { o, oCost, profit, margin: o.total > 0 ? (profit / o.total * 100) : 0 };
  });
  const profit = revenue - cost;

  $("pane-reports").innerHTML = `
    <div class="toolbar">
      <span class="eyebrow">Dönem</span>
      <select class="sel" onchange="setReportPeriod(this.value)">
        <option value="all" ${reportPeriod === "all" ? "selected" : ""}>Tümü</option>
        <option value="month" ${reportPeriod === "month" ? "selected" : ""}>Bu ay</option>
        <option value="prev" ${reportPeriod === "prev" ? "selected" : ""}>Geçen ay</option>
        <option value="custom" ${reportPeriod === "custom" ? "selected" : ""}>Tarih aralığı</option>
      </select>
      ${reportPeriod === "custom" ? `
        <input class="field" type="date" value="${reportStart}" onchange="setReportRange(this.value, null)" style="width:150px;padding:4px 0">
        <span class="eyebrow">—</span>
        <input class="field" type="date" value="${reportEnd}" onchange="setReportRange(null, this.value)" style="width:150px;padding:4px 0">` : ""}
    </div>
    <div class="stats">
      <div class="stat"><div class="stat-num">${TL}${fmt(revenue)}</div><div class="stat-lbl">Ciro (KDV hariç)</div></div>
      <div class="stat"><div class="stat-num">${TL}${fmt(cost)}</div><div class="stat-lbl">Maliyet</div></div>
      <div class="stat"><div class="stat-num">${TL}${fmt(profit)}</div><div class="stat-lbl">Kâr</div></div>
      <div class="stat"><div class="stat-num">${revenue > 0 ? (profit / revenue * 100).toFixed(1) : "0"}%</div><div class="stat-lbl">Marj</div></div>
    </div>
    ${unknown > 0 ? `<div class="note-box" style="margin:14px 20px 0">Bazı kalemlerde maliyet kaydı yok (eski siparişler veya alış fiyatı girilmemiş ürünler) — bu kalemler maliyete 0 olarak yansıdı, kâr olduğundan yüksek görünebilir.</div>` : ""}
    <div class="section">
      <div class="section-title">Ürün bazında satış</div>
      ${(() => {
        const agg = {};
        done.forEach(o => (o.items || []).forEach(i => {
          const key = i.manual ? "m_" + i.name : (i.id || i.code);
          const a = agg[key] = agg[key] || { code: i.code, name: i.name, manual: !!i.manual, qty: 0, net: 0 };
          a.qty += i.qty; a.net += i.price * i.qty;
        }));
        const rowsA = Object.values(agg).sort((a, b) => b.qty - a.qty);
        return rowsA.length === 0 ? `<div class="empty">Bu dönemde satış yok</div>` :
          rowsA.map(a => `<div class="sum-row">
            <span style="flex:1">${a.code && a.code !== "MNL" ? `<span class="eyebrow">No ${esc(a.code)}</span> ` : ""}${esc(a.name)}${a.manual ? `<span class="tag-man">MANUEL</span>` : ""}</span>
            <b class="num" style="min-width:64px;text-align:right">×${a.qty}</b>
            <span class="num" style="min-width:100px;text-align:right">${TL}${fmt(a.net)}</span>
          </div>`).join("");
      })()}
    </div>
    <div class="section">
      <div class="section-title">Sipariş bazında</div>
      ${rows.length === 0 ? `<div class="empty">Bu dönemde tamamlanan sipariş yok</div>` :
        rows.map(r => `<div class="sum-row">
          <span style="flex:1;min-width:0"><span class="num">${esc(r.o.num)}</span> <span class="o-meta" style="display:inline;margin-left:6px">${esc(r.o.cafe)}</span></span>
          <span class="eyebrow">${esc(r.o.date || "")}</span>
          <span class="num" style="min-width:88px;text-align:right">${TL}${fmt(r.o.total)}</span>
          <span class="num" style="min-width:88px;text-align:right;color:var(--soft)">−${TL}${fmt(r.oCost)}</span>
          <span class="num" style="min-width:96px;text-align:right;font-weight:500;color:${r.profit >= 0 ? "var(--ok)" : "var(--danger)"}">${TL}${fmt(r.profit)} <span class="eyebrow">%${r.margin.toFixed(0)}</span></span>
        </div>`).join("")}
    </div>`;
}
window.setReportPeriod = v => { reportPeriod = v; renderReports(); };
window.setReportRange = (s1, s2) => { if (s1 !== null) reportStart = s1; if (s2 !== null) reportEnd = s2; renderReports(); };

// =====================================================
// FATURA (Pavo — taslak/onay; kesim bağlantısı doküman gelince)
// =====================================================
window.openInvoiceModal = function (orderId) {
  const o = allOrders.find(x => x.id === orderId);
  if (!o) return;
  const u = adminUsers.find(x => x.uid === o.uid) || {};
  const inv = o.invoice || {};
  const b = inv.buyer || {};
  document.getElementById("fmodal")?.remove();
  const m = document.createElement("div");
  m.id = "fmodal"; m.className = "modal-bg";
  m.innerHTML = `<div class="modal" style="max-width:560px;max-height:90vh;overflow-y:auto">
    <div class="section-title">Fatura taslağı — ${esc(o.num)}</div>
    <div style="display:flex;gap:16px;flex-wrap:wrap">
      <span style="flex:2;min-width:200px"><label class="lbl">Ünvan *</label><input class="field" id="fv-title" value="${esc(b.title ?? u.taxTitle ?? u.cafe ?? "")}"></span>
      <span style="flex:1;min-width:140px"><label class="lbl">VKN / TCKN *</label><input class="field" id="fv-taxno" value="${esc(b.taxNo ?? u.taxNo ?? "")}"></span>
    </div>
    <div style="display:flex;gap:16px;flex-wrap:wrap">
      <span style="flex:1;min-width:140px"><label class="lbl">Vergi dairesi</label><input class="field" id="fv-office" value="${esc(b.taxOffice ?? u.taxOffice ?? "")}"></span>
      <span style="flex:1;min-width:140px"><label class="lbl">Belge tipi</label>
        <select class="sel" id="fv-type" style="width:100%;margin-top:6px">
          <option value="earsiv" ${(inv.type ?? "earsiv") === "earsiv" ? "selected" : ""}>e-Arşiv</option>
          <option value="efatura" ${inv.type === "efatura" ? "selected" : ""}>e-Fatura</option>
        </select></span>
    </div>
    <label class="lbl">Adres</label><textarea class="field" id="fv-addr" style="min-height:48px">${esc(b.address ?? u.taxAddress ?? "")}</textarea>
    <div style="margin-top:16px;border-top:0.5px solid var(--hair);padding-top:8px">
      ${(o.items || []).map(i => `<div class="sum-row">
        <span style="flex:1">${esc(i.name)} ×${i.qty}</span>
        <span class="eyebrow">KDV %${Math.round((i.vat ?? 0.20) * 100)}</span>
        <span class="num" style="min-width:88px;text-align:right">${TL}${fmt(i.price * i.qty)}</span>
      </div>`).join("")}
      <div class="total-line" style="font-size:14px"><span>KDV hariç</span><span class="num">${TL}${fmt(o.total)}</span></div>
      <div class="total-line" style="font-size:14px;padding-top:4px"><span>KDV</span><span class="num">${TL}${fmt(o.totalVat || 0)}</span></div>
      <div class="total-line"><span>Genel toplam</span><span class="num">${TL}${fmt(o.totalWithVat ?? (o.total + (o.totalVat || 0)))}</span></div>
    </div>
    <label style="display:flex;align-items:center;gap:8px;margin-top:14px;font-size:12px;cursor:pointer">
      <input type="checkbox" id="fv-save" checked style="width:14px;height:14px;accent-color:var(--ink)">
      Fatura bilgilerini üye profiline kaydet (bir dahaki sefere hazır gelsin)
    </label>
    <button class="btn-solid" onclick="saveInvoiceDraft('${o.id}')">Taslağı kaydet</button>
    ${inv.status === "taslak" ? `<button class="btn-solid" style="margin-top:10px;background:var(--ok)" onclick="approveInvoice('${o.id}')">Onayla — kesime hazırla</button>` : ""}
    <button class="link" style="margin-top:14px" onclick="document.getElementById('fmodal').remove()">Kapat</button>
  </div>`;
  document.body.appendChild(m);
};

window.saveInvoiceDraft = async function (orderId) {
  const title = $("fv-title").value.trim();
  const taxNo = $("fv-taxno").value.trim();
  if (!title || !taxNo) { showToast("Ünvan ve VKN/TCKN zorunlu"); return; }
  const buyer = {
    title, taxNo,
    taxOffice: $("fv-office").value.trim(),
    address: $("fv-addr").value.trim()
  };
  const type = $("fv-type").value;
  const o = allOrders.find(x => x.id === orderId);
  await updateDoc(doc(db, "orders", orderId), {
    invoice: { status: "taslak", type, buyer, createdAt: o?.invoice?.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() }
  });
  if ($("fv-save").checked && o?.uid) {
    await updateDoc(doc(db, "users", o.uid), { taxTitle: title, taxNo, taxOffice: buyer.taxOffice, taxAddress: buyer.address });
  }
  document.getElementById("fmodal")?.remove();
  showToast("Fatura taslağı kaydedildi");
};

window.approveInvoice = async function (orderId) {
  const o = allOrders.find(x => x.id === orderId);
  if (!o?.invoice) return;
  if (!confirm("Fatura onaylansın mı?\n\nNot: Pavo bağlantısı kurulduğunda onaylı taslaklar tek tuşla kesilecek; şu an 'kesim bekliyor' olarak işaretlenir.")) return;
  await updateDoc(doc(db, "orders", orderId), {
    "invoice.status": "onaylandi",
    "invoice.approvedAt": new Date().toISOString()
  });
  document.getElementById("fmodal")?.remove();
  showToast("Fatura onaylandı — kesim Pavo bağlantısını bekliyor");
};

// =====================================================
// ÖDEME İŞARETİ
// =====================================================
window.setPayFilter = v => { payFilter = v; renderOrders(); };

window.togglePaid = async function (id, isPaid) {
  await updateDoc(doc(db, "orders", id), isPaid
    ? { paid: false, paidAt: null }
    : { paid: true, paidAt: new Date().toISOString() });
  showToast(isPaid ? "Ödeme işareti kaldırıldı" : "Ödendi olarak işaretlendi");
};

// =====================================================
// TOPLU PROFORMA
// =====================================================
window.toggleBulk = () => { bulkMode = !bulkMode; if (!bulkMode) bulkSel = {}; showSupply = false; renderOrders(); };
window.setBulkCust = c => { bulkCust = c; renderOrders(); };
window.bulkToggle = (id, on) => { if (on) bulkSel[id] = true; else delete bulkSel[id]; renderOrders(); };
window.bulkAll = function (on) {
  bulkCandidates().forEach(o => { if (on) bulkSel[o.id] = true; else delete bulkSel[o.id]; });
  renderOrders();
};

function bulkCandidates() {
  return allOrders
    .filter(o => o.status !== "iptal")
    .filter(o => bulkCust === "hepsi" || o.cafe === bulkCust)
    .sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
}

function bulkView() {
  const cands = bulkCandidates();
  const cafes = [...new Set(allOrders.filter(o => o.status !== "iptal").map(o => o.cafe))]
    .sort((a, b) => (a || "").localeCompare(b || "", "tr"));
  const selected = cands.filter(o => bulkSel[o.id]);
  const selTotal = selected.reduce((t, o) => t + (o.totalWithVat ?? o.total), 0);
  const cafeCount = new Set(selected.map(o => o.cafe)).size;

  return `<div class="section">
    <div class="section-title">Toplu proforma — sipariş seçimi</div>
    <div class="toolbar" style="padding:10px 0 0">
      <span class="eyebrow">Şube</span>
      <select class="sel" onchange="setBulkCust(this.value)">
        <option value="hepsi" ${bulkCust === "hepsi" ? "selected" : ""}>Hepsi</option>
        ${cafes.map(c => `<option value="${esc(c)}" ${bulkCust === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
      </select>
      <button class="btn-ghost" onclick="bulkAll(true)">Tümünü seç</button>
      <button class="btn-ghost" onclick="bulkAll(false)">Temizle</button>
    </div>

    ${cands.length === 0 ? `<div class="empty">Sipariş yok</div>` : cands.map(o => `
      <div class="sum-row">
        <input type="checkbox" ${bulkSel[o.id] ? "checked" : ""} onchange="bulkToggle('${o.id}', this.checked)" style="width:16px;height:16px;accent-color:var(--ink)">
        <span class="num" style="min-width:92px">${esc(o.num)}</span>
        <span class="eyebrow" style="min-width:86px">${o.createdAt ? new Date(o.createdAt).toLocaleDateString("tr-TR") : esc(o.date || "")}</span>
        <span style="flex:1;min-width:0">${esc(o.cafe)}</span>
        <span class="status ${esc(o.status)}">${STATUS_LABEL[o.status] || ""}</span>
        ${(o.status === "tamamlandi" || o.status === "teslim-bekliyor") ? `<span class="eyebrow" style="color:${o.paid ? "var(--ok)" : "var(--danger)"}">${o.paid ? "ödendi" : "ödenmedi"}</span>` : ""}
        <span class="num" style="min-width:100px;text-align:right">${TL}${fmt(o.totalWithVat ?? o.total)}</span>
      </div>`).join("")}

    ${selected.length > 0 ? `
      <div class="total-line"><span>${selected.length} sipariş seçili</span><span class="num">${TL}${fmt(selTotal)}</span></div>
      ${cafeCount > 1 ? `<div class="note-box" style="margin-top:8px">Dikkat: ${cafeCount} farklı şube seçili. Tek belgede birleşecek — genelde tek şube seçmek istersiniz.</div>` : ""}
      <button class="btn-solid" onclick="generateBulkProforma()">Toplu proforma oluştur</button>` : ""}
  </div>`;
}

window.generateBulkProforma = function () {
  const selected = allOrders.filter(o => bulkSel[o.id])
    .sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
  if (selected.length === 0) return;

  // ad + birim fiyat + KDV anahtarıyla birleştir
  const merged = {};
  selected.forEach(o => (o.items || []).forEach(i => {
    const v = i.vat ?? 0.20;
    const key = `${i.name}|${i.price}|${v}`;
    const m = merged[key] = merged[key] || { code: i.code, name: i.name, price: i.price, vat: v, qty: 0 };
    m.qty += i.qty;
  }));
  const lines = Object.values(merged).sort((a, b) =>
    a.name.localeCompare(b.name, "tr") || a.price - b.price);

  const net = lines.reduce((t, l) => t + l.price * l.qty, 0);
  const vatT = lines.reduce((t, l) => t + l.price * l.qty * l.vat, 0);
  const f = n => new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
  const cafes = [...new Set(selected.map(o => o.cafe))];
  const dates = selected.map(o => o.createdAt || "").filter(Boolean).sort();
  const period = dates.length
    ? `${new Date(dates[0]).toLocaleDateString("tr-TR")} — ${new Date(dates[dates.length - 1]).toLocaleDateString("tr-TR")}`
    : "";
  const first = selected[0];

  const rows = lines.map(l => {
    const lineNet = l.price * l.qty;
    return `<tr><td>${esc(l.code || "—")}</td><td>${esc(l.name)}</td><td class="r">${l.qty}</td><td class="r">₺${f(l.price)}</td><td class="r">%${Math.round(l.vat * 100)}</td><td class="r">₺${f(lineNet * l.vat)}</td><td class="r b">₺${f(lineNet * (1 + l.vat))}</td></tr>`;
  }).join("");

  const orderList = selected.map(o =>
    `<tr><td>${esc(o.num)}</td><td>${o.createdAt ? new Date(o.createdAt).toLocaleDateString("tr-TR") : esc(o.date || "")}</td><td>${esc(o.cafe)}</td><td class="r">₺${f(o.totalWithVat ?? o.total)}</td><td class="r">${(o.status === "tamamlandi" || o.status === "teslim-bekliyor") ? (o.paid ? "Ödendi" : "Ödenmedi") : "—"}</td></tr>`
  ).join("");

  const html = `<!DOCTYPE html><html lang="tr"><head><meta charset="UTF-8"><title>Toplu Proforma</title>
<style>*{margin:0;padding:0;box-sizing:border-box}body{font-family:-apple-system,"Segoe UI",Arial,sans-serif;color:#141414;background:#fff;padding:48px;font-size:13px}.top{display:flex;justify-content:space-between;align-items:baseline;padding-bottom:14px;border-bottom:2px solid #141414}.mark{font-size:18px;letter-spacing:6px;font-weight:600}.doc{text-align:right}.doc h1{font-size:13px;letter-spacing:3px;font-weight:600}.doc .sub{font-size:11px;color:#77766F;margin-top:2px}.parties{display:flex;gap:40px;margin:26px 0}.party{flex:1}.plbl{font-size:9px;letter-spacing:2px;text-transform:uppercase;color:#A3A29C;margin-bottom:6px}.pname{font-size:15px;font-weight:600}.pdet{font-size:12px;color:#77766F;margin-top:2px}table{width:100%;border-collapse:collapse;margin-top:6px}th{font-size:9px;letter-spacing:1.5px;text-transform:uppercase;color:#A3A29C;text-align:left;padding:8px;border-bottom:1px solid #141414;font-weight:600}td{padding:9px 8px;border-bottom:0.5px solid #E3E1DA;font-variant-numeric:tabular-nums}.r{text-align:right}th.r{text-align:right}.b{font-weight:600}.totals{margin-left:auto;width:300px;margin-top:16px}.trow{display:flex;justify-content:space-between;padding:6px 0;border-bottom:0.5px solid #E3E1DA;font-variant-numeric:tabular-nums}.trow.grand{border-bottom:0;border-top:2px solid #141414;margin-top:4px;padding-top:10px;font-size:16px;font-weight:600}.sec{margin-top:32px;font-size:9px;letter-spacing:2px;text-transform:uppercase;color:#A3A29C;border-bottom:1px solid #141414;padding-bottom:6px}.foot{margin-top:44px;padding-top:14px;border-top:0.5px solid #E3E1DA;font-size:10px;color:#A3A29C;text-align:center;letter-spacing:0.5px}.print-btn{position:fixed;top:16px;right:16px;background:#141414;color:#fff;border:0;padding:10px 20px;font-size:11px;letter-spacing:2px;cursor:pointer}@media print{.print-btn{display:none}body{padding:24px}}</style></head><body>
<button class="print-btn" onclick="window.print()">YAZDIR</button>
<div class="top"><span class="mark">FLAT</span><div class="doc"><h1>TOPLU PROFORMA</h1><div class="sub">${selected.length} sipariş${period ? " · " + period : ""}</div></div></div>
<div class="parties">
  <div class="party"><div class="plbl">Satıcı</div><div class="pname">Flat Coffee &amp; Cake</div><div class="pdet">Merkez Üretim</div></div>
  <div class="party"><div class="plbl">Alıcı</div><div class="pname">${esc(cafes.join(", "))}</div><div class="pdet">${esc(first.contact || "")}${first.phone ? " · " + esc(first.phone) : ""}</div></div>
</div>
<table><thead><tr><th>No</th><th>Ürün</th><th class="r">Adet</th><th class="r">Birim</th><th class="r">KDV</th><th class="r">KDV Tutarı</th><th class="r">Toplam</th></tr></thead><tbody>${rows}</tbody></table>
<div class="totals">
  <div class="trow"><span>Ara toplam</span><span>₺${f(net)}</span></div>
  <div class="trow"><span>Toplam KDV</span><span>₺${f(vatT)}</span></div>
  <div class="trow grand"><span>Genel toplam</span><span>₺${f(net + vatT)}</span></div>
</div>
<div class="sec">Kapsanan siparişler</div>
<table><thead><tr><th>Sipariş</th><th>Tarih</th><th>Şube</th><th class="r">Tutar</th><th class="r">Ödeme</th></tr></thead><tbody>${orderList}</tbody></table>
<div class="foot">Bu belge proforma niteliğinde olup resmi fatura değildir · Flat Coffee &amp; Cake · ${new Date().toLocaleDateString("tr-TR")}</div>
</body></html>`;

  const w = window.open("", "_blank");
  if (!w) { showToast("Açılır pencere engellendi — tarayıcı izni verin"); return; }
  w.document.write(html);
  w.document.close();
};

// ---- ürün detay düzenleme ----
window.toggleProdEdit = id => { prodEditId = prodEditId === id ? null : id; prodOpenId = null; renderProducts(); };

window.saveProductDetail = async function (id) {
  const code = $("ec-" + id).value.trim();
  const name = $("en-" + id).value.trim();
  const cat = $("ek-" + id).value;
  if (!code || !name) { showToast("Kod ve ad boş olamaz"); return; }
  if (products.some(p => p.id !== id && p.code === code)) { showToast("Bu kod başka üründe kullanılıyor"); return; }
  const cost = num($("eb-" + id).value);
  const upd = {
    code, name, cat,
    emoji: $("ee-" + id).value.trim(),
    img: $("ei-" + id).value.trim(),
    unstocked: $("eu-" + id).checked
  };
  if (cost > 0) upd.cost = cost; else upd.cost = null;
  await updateDoc(doc(db, "products", id), upd);
  prodEditId = null;
  showToast("Ürün güncellendi");
};
