"use strict";
/* Commesse: ore, impegni, spese e report. I dati stanno solo in questo dispositivo (IndexedDB). */
const VERSIONE = "1.0.0";
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/* ---------- Archivio ---------- */
const VUOTO = () => ({ v: 1, jobs: [], hours: [], events: [], costs: [], settings: { name: "", dayHours: 8, step: 30, lastBackup: 0 } });
let S = VUOTO(), db = null, writing = Promise.resolve(), pending = 0;
const openDb = () => new Promise((ok, no) => {
  const r = indexedDB.open("commesse-report", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("kv");
  r.onsuccess = () => { r.result.onclose = () => { db = null; }; ok(r.result); };
  r.onerror = () => no(r.error);
});
const kv = async (mode, fn) => {
  db ??= await openDb();
  return new Promise((ok, no) => {
    let t; try { t = db.transaction("kv", mode); } catch (e) { db = null; return no(e); }
    const r = fn(t.objectStore("kv"));
    t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error);
  });
};
const readKey = k => kv("readonly", s => s.get(k));
const writeKey = (k, v) => kv("readwrite", s => s.put(v, k)).catch(() => kv("readwrite", s => s.put(v, k)));
let broken = false;
const save = () => {
  const copy = structuredClone(S); pending++;
  writing = writing.then(() => writeKey("state", copy)).then(() => { if (broken) { broken = false; draw(); } }, () => { broken = true; draw(); }).finally(() => { pending--; });
  return writing;
};
/* Prima di un'operazione grossa si tiene una copia, per poter tornare indietro */
const snapshot = why => writeKey("before", { at: Date.now(), why, state: structuredClone(S) });
const list = x => (Array.isArray(x) ? x.filter(e => e && typeof e === "object") : []);
const isDay = d => /^\d{4}-\d{2}-\d{2}$/.test(d);
const clean = raw => {
  const s = VUOTO(), str = x => (x == null ? "" : String(x));
  s.jobs = list(raw.jobs).map(j => ({ id: str(j.id) || uid(), num: str(j.num), desc: str(j.desc), client: str(j.client), closed: !!j.closed }));
  s.hours = list(raw.hours).filter(h => isDay(h.date) && +h.min > 0).map(h => ({ id: str(h.id) || uid(), date: h.date, job: str(h.job), min: Math.round(+h.min), note: str(h.note), at: +h.at || 0 }));
  s.events = list(raw.events).filter(e => isDay(e.date)).map(e => ({ id: str(e.id) || uid(), date: e.date, time: /^\d\d:\d\d$/.test(e.time) ? e.time : "", title: str(e.title), note: str(e.note), done: !!e.done }));
  s.costs = list(raw.costs).filter(c => isDay(c.date) && Number.isFinite(+c.cents)).map(c => ({ id: str(c.id) || uid(), date: c.date, cat: str(c.cat) || "Altro", cents: Math.round(+c.cents), job: str(c.job), note: str(c.note) }));
  const t = raw.settings ?? {};
  s.settings = { name: str(t.name), dayHours: Math.min(16, Math.max(1, +t.dayHours || 8)), step: [15, 30, 60].includes(+t.step) ? +t.step : 30, lastBackup: +t.lastBackup || 0 };
  return s;
};

/* ---------- Formati ---------- */
const nf = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 2 });
const hrs = min => nf.format(min / 60) + " h";
const eur = c => new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR", useGrouping: "always" }).format(c / 100);
const two = n => String(n).padStart(2, "0");
const iso = d => d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate());
const today = () => iso(new Date());
const toDate = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = toDate(s); d.setDate(d.getDate() + n); return iso(d); };
const addMonths = (m, n) => { const [y, k] = m.split("-").map(Number), d = new Date(y, k - 1 + n, 1); return d.getFullYear() + "-" + two(d.getMonth() + 1); };
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const longDay = s => cap(toDate(s).toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long", ...(s.slice(0, 4) === today().slice(0, 4) ? {} : { year: "numeric" }) }));
const relDay = s => (s === today() ? "Oggi" : s === addDays(today(), 1) ? "Domani" : s === addDays(today(), -1) ? "Ieri" : longDay(s));
const itDay = s => s.split("-").reverse().join("/");
const monthName = m => cap(toDate(m + "-01").toLocaleDateString("it-IT", { month: "long", year: "numeric" }));
const plural = (n, a, b) => n + " " + (n === 1 ? a : b);
const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);

/* ---------- Commesse ---------- */
const job = id => S.jobs.find(j => j.id === id);
const jobTitle = j => (j ? j.num || j.desc : "Commessa eliminata");
const jobSub = j => (j ? [j.num ? j.desc : "", j.client].filter(Boolean).join(", ") : "");
const jobFull = j => (j ? [j.num, j.desc].filter(Boolean).join(" ") : "Commessa eliminata");
const keyOf = (num, desc) => (num ? "n:" + num : "d:" + desc).trim().toLowerCase().replace(/\s+/g, " ");
const byNum = (a, b) => jobFull(a).localeCompare(jobFull(b), "it", { numeric: true });
const used = id => S.hours.some(h => h.job === id) || S.costs.some(c => c.job === id);
const recent = () => [...new Set([...S.hours].sort((a, b) => b.at - a.at).map(h => h.job))].map(job).filter(j => j && !j.closed);
const find = (q, pool) => { const w = q.trim().toLowerCase().split(/\s+/).filter(Boolean); return pool.filter(j => { const t = (j.num + " " + j.desc + " " + j.client).toLowerCase(); return w.every(x => t.includes(x)); }); };
const parseJob = q => { const m = /^(\S*\d\S*)(?:\s+(.*))?$/.exec(q.trim()); return m ? { num: m[1], desc: (m[2] ?? "").trim() } : { num: "", desc: q.trim() }; };
const addHours = (jobId, date, min, note = "") => {
  const same = S.hours.find(h => h.job === jobId && h.date === date && h.note === note);
  const room = 1440 - sum(S.hours.filter(h => h.date === date), h => h.min), n = Math.min(min, room);
  if (n <= 0) return false;
  if (same) { same.min += n; same.at = Date.now(); } else S.hours.push({ id: uid(), date, job: jobId, min: n, note, at: Date.now() });
  return true;
};

/* ---------- Schermate ---------- */
const P = {
  ore: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>', commesse: '<path d="M4 6h16M4 12h16M4 18h10"/>', impegni: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>',
  spese: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>', report: '<path d="M5 20V11M12 20V4M19 20v-6"/>', sx: '<path d="M15 5l-7 7 7 7"/>', dx: '<path d="M9 5l7 7-7 7"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>', ok: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  imp: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/>',
};
const ico = n => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + P[n] + "</svg>";
const btnIco = (n, label, act, off, extra = "") => `<button class="ico" data-act="${act}" ${extra} aria-label="${label}" ${off ? "disabled" : ""}>${ico(n)}</button>`;
const TABS = [["ore", "Ore"], ["commesse", "Commesse"], ["impegni", "Impegni"], ["spese", "Spese"], ["report", "Report"]];
const V = { tab: "ore", day: today(), month: today().slice(0, 7), side: "ore", q: "", past: false, archive: false, seen: today() };

const ruler = entries => {
  const tot = sum(entries, h => h.min) / 60, n = Math.max(S.settings.dayHours, Math.ceil(tot)), W = 390, L = 16, u = (W - 32) / n, every = n > 12 ? 2 : 1;
  let at = 0, bars = "";
  for (const h of entries) {
    const w = (h.min / 60) * u, t = jobTitle(job(h.job)), fit = w > t.length * 8.2 + 12;
    bars += `<rect x="${(L + at + 1).toFixed(1)}" y="0" width="${Math.max(2, w - 2).toFixed(1)}" height="30" fill="#17150C"/>` + (fit ? `<text x="${(L + at + 8).toFixed(1)}" y="20.5" fill="#F6C700">${esc(t)}</text>` : "");
    at += w;
  }
  let ticks = "";
  for (let i = 0; i <= n * 2; i++) { const x = (L + (i * u) / 2).toFixed(1), full = i % 2 === 0; ticks += `<path d="M${x} 62V${full ? 42 : 52}" stroke="#17150C" stroke-width="${full ? 2.4 : 1.6}"/>`; if (full && i && i < n * 2 && (i / 2) % every === 0) ticks += `<text x="${+x + 4}" y="54" fill="#17150C">${i / 2}</text>`; }
  return `<svg class="ruler" viewBox="0 0 ${W} 62" role="img" aria-label="${esc(hrs(tot * 60))} su ${n} ore">${bars}${ticks}</svg>`;
};
const warnings = () => {
  if (broken) return '<div class="note" role="alert"><b>Non riesco a salvare i dati.</b><p>Fai subito un backup, poi chiudi e riapri l\'app.</p><button data-act="backup">Salva backup</button></div>';
  const n = S.hours.length + S.costs.length + S.events.length, old = Date.now() - S.settings.lastBackup > 7 * 86400000;
  if (n >= 5 && old) return `<div class="note"><p>${S.settings.lastBackup ? "L'ultimo backup ha più di una settimana." : "Non hai ancora un backup."} I dati stanno solo su questo telefono.</p><button data-act="backup">Salva backup</button></div>`;
  return "";
};
const oreView = () => {
  const es = S.hours.filter(h => h.date === V.day), on = new Set(es.map(h => h.job)), quick = recent().filter(j => !on.has(j.id)).slice(0, 5), st = S.settings.step;
  return `<div class="tape"><div class="bar">${btnIco("sx", "Giorno prima", "day", false, 'data-n="-1"')}<div class="day">${esc(V.day === today() ? "Oggi, " + longDay(V.day).toLowerCase() : longDay(V.day))}<input type="date" data-in="day" value="${V.day}" aria-label="Scegli il giorno"></div>${btnIco("dx", "Giorno dopo", "day", V.day >= today(), 'data-n="1"')}</div>
    <div class="bar"><p class="big">${nf.format(sum(es, h => h.min) / 60)}<small>ore</small></p>${btnIco("imp", "Impostazioni e backup", "settings")}</div>${ruler(es)}</div>${warnings()}
    <section>${es.length ? `<div class="list">${es.map(h => { const j = job(h.job); return `<div class="row"><button class="txt" data-act="edit-hours" data-id="${h.id}"><b>${esc(jobTitle(j))}</b><span>${esc([jobSub(j), h.note].filter(Boolean).join(". "))}</span></button><button class="step" data-act="bump" data-id="${h.id}" data-n="${-st}" aria-label="Togli ${st} minuti a ${esc(jobTitle(j))}">−</button><span class="val">${hrs(h.min)}</span><button class="step" data-act="bump" data-id="${h.id}" data-n="${st}" aria-label="Aggiungi ${st} minuti a ${esc(jobTitle(j))}">+</button></div>`; }).join("")}</div>`
      : `<p class="empty">${S.jobs.length ? "Nessuna ora segnata in questo giorno." : "Per iniziare aggiungi le commesse: a mano o dall'Excel."}</p>`}</section>
    ${quick.length ? `<section><h2>Usate di recente</h2><div class="list">${quick.map(j => `<div class="row"><span class="txt"><b>${esc(jobTitle(j))}</b><span>${esc(jobSub(j))}</span></span><button class="step" style="width:auto;padding:0 14px;font-size:17px;font-weight:600" data-act="quick" data-id="${j.id}" aria-label="Aggiungi 1 ora a ${esc(jobTitle(j))}">+1 h</button></div>`).join("")}</div></section>` : ""}
    <div class="fab">${S.jobs.length ? '<button class="btn" data-act="new-hours">Aggiungi ore</button>' : '<div class="pair"><button class="btn" data-act="new-job">Nuova commessa</button><button class="btn alt" data-act="excel">Importa Excel</button></div>'}</div>`;
};
const jobRows = pool => pool.slice(0, 200).map(j => `<button class="row" data-act="edit-job" data-id="${j.id}"><span class="txt"><b>${esc(jobTitle(j))}</b><span>${esc(jobSub(j))}</span></span></button>`).join("") + (pool.length > 200 ? `<p class="row soft">Altre ${pool.length - 200}: cercale per numero o nome.</p>` : "");
const jobsList = () => {
  const open = find(V.q, S.jobs.filter(j => !j.closed)).sort(byNum), shut = find(V.q, S.jobs.filter(j => j.closed)).sort(byNum);
  return (open.length ? `<div class="list">${jobRows(open)}</div>` : `<p class="empty">${V.q ? "Nessuna commessa trovata." : "Ancora nessuna commessa. Aggiungine una a mano o importa l'Excel."}</p>`) +
    (shut.length ? `<p style="margin-top:16px"><button class="btn alt" data-act="archive">${V.archive ? "Nascondi" : "Mostra"} archiviate (${shut.length})</button></p>${V.archive ? `<div class="list" style="margin-top:10px">${jobRows(shut)}</div>` : ""}` : "");
};
const jobsView = () => `<div class="head"><h1>Commesse</h1><p class="soft">${plural(S.jobs.filter(j => !j.closed).length, "attiva", "attive")}</p></div>
  <section style="margin-top:0"><input class="search" type="search" data-in="q" value="${esc(V.q)}" placeholder="Cerca numero o descrizione" aria-label="Cerca commessa" autocomplete="off"></section><section id="jobs">${jobsList()}</section>
  <div class="fab"><div class="pair"><button class="btn" data-act="new-job">Nuova commessa</button><button class="btn alt" data-act="excel">Importa Excel</button></div></div>`;
const eventRow = e => `<div class="row ${e.done ? "done" : ""}"><button class="tick" data-act="done" data-id="${e.id}" aria-pressed="${e.done}" aria-label="Fatto: ${esc(e.title)}"><i>${ico("ok")}</i></button><button class="txt" data-act="edit-event" data-id="${e.id}"><b>${esc(e.title)}</b><span>${esc([e.time, e.note].filter(Boolean).join(", "))}</span></button></div>`;
const eventsView = () => {
  const t = today(), es = [...S.events].sort((a, b) => (a.date + (a.time || "99")).localeCompare(b.date + (b.time || "99")));
  const late = es.filter(e => e.date < t && !e.done), next = es.filter(e => e.date >= t), past = es.filter(e => e.date < t && e.done).reverse(), days = [...new Set(next.map(e => e.date))];
  return `<div class="head"><h1>Impegni</h1></div>${late.length ? `<section style="margin-top:0"><h2>Da chiudere</h2><div class="list">${late.map(e => eventRow({ ...e, note: [itDay(e.date), e.note].filter(Boolean).join(", ") })).join("")}</div></section>` : ""}
    ${days.map(d => `<section><h2>${esc(relDay(d))}</h2><div class="list">${next.filter(e => e.date === d).map(eventRow).join("")}</div></section>`).join("")}
    ${!late.length && !next.length ? '<section><p class="empty">Nessun impegno in programma.</p></section>' : ""}
    ${past.length ? `<section><button class="btn alt" data-act="past">${V.past ? "Nascondi" : "Mostra"} passati (${past.length})</button>${V.past ? `<div class="list" style="margin-top:10px">${past.slice(0, 200).map(e => eventRow({ ...e, note: [itDay(e.date), e.note].filter(Boolean).join(", ") })).join("")}</div>` : ""}</section>` : ""}
    <div class="fab"><button class="btn" data-act="new-event">Nuovo impegno</button></div>`;
};
const monthBar = () => `<div class="bar">${btnIco("sx", "Mese prima", "month", false, 'data-n="-1"')}<b>${esc(monthName(V.month))}</b>${btnIco("dx", "Mese dopo", "month", V.month >= today().slice(0, 7), 'data-n="1"')}</div>`;
const monthOf = (a, m) => a.filter(x => x.date.startsWith(m)).sort((x, y) => x.date.localeCompare(y.date));
const costsView = () => {
  const cs = monthOf(S.costs, V.month).reverse();
  return `<div class="head">${monthBar()}<h1>Spese</h1><p class="total">${eur(sum(cs, c => c.cents))}</p></div>
    <section style="margin-top:0">${cs.length ? `<div class="list">${cs.map(c => `<button class="row" data-act="edit-cost" data-id="${c.id}"><span class="txt"><b>${esc(c.cat)}</b><span>${esc([itDay(c.date), c.job ? jobTitle(job(c.job)) : "", c.note].filter(Boolean).join(", "))}</span></span><span class="val" style="text-align:right">${eur(c.cents)}</span></button>`).join("")}</div>` : '<p class="empty">Nessuna spesa in questo mese.</p>'}</section>
    <div class="fab"><button class="btn" data-act="new-cost">Nuova spesa</button></div>`;
};
const group = (a, key, val) => { const m = new Map(); for (const x of a) m.set(key(x), (m.get(key(x)) ?? 0) + val(x)); return [...m]; };
const reportData = (side, m) => {
  if (side === "ore") { const hs = monthOf(S.hours, m); return { rows: hs, total: sum(hs, h => h.min), days: new Set(hs.map(h => h.date)).size, by: group(hs, h => h.job, h => h.min).map(([id, v]) => [job(id), v]).sort((a, b) => jobFull(a[0]).localeCompare(jobFull(b[0]), "it", { numeric: true })) }; }
  const cs = monthOf(S.costs, m); return { rows: cs, total: sum(cs, c => c.cents), by: group(cs, c => c.cat, c => c.cents).sort((a, b) => b[1] - a[1]) };
};
const reportView = () => {
  const ore = V.side === "ore", d = reportData(V.side, V.month);
  return `<div class="head">${monthBar()}<h1>Report</h1></div><section style="margin-top:0"><div class="seg"><button data-act="side" data-id="ore" aria-pressed="${ore}">Commesse</button><button data-act="side" data-id="spese" aria-pressed="${!ore}">Spese</button></div>
    <p class="total" style="margin-top:16px">${ore ? hrs(d.total) : eur(d.total)}</p><p class="soft">${ore ? plural(d.days, "giorno lavorato", "giorni lavorati") : plural(d.rows.length, "spesa", "spese")}</p></section>
    <section>${d.by.length ? `<div class="list">${d.by.map(([k, v]) => `<div class="row"><span class="txt"><b>${esc(ore ? jobTitle(k) : k)}</b>${ore ? `<span>${esc(jobSub(k))}</span>` : ""}</span><span class="val" style="text-align:right">${ore ? hrs(v) : eur(v)}</span></div>`).join("")}</div>` : `<p class="empty">${ore ? "Nessuna ora" : "Nessuna spesa"} in questo mese.</p>`}</section>
    ${d.by.length ? `<div class="fab"><div class="pair"><button class="btn" data-act="send" data-id="xlsx">Invia Excel</button><button class="btn alt" data-act="send" data-id="pdf">Invia PDF</button></div></div>` : ""}`;
};
const draw = () => {
  $("#app").innerHTML = ({ ore: oreView, commesse: jobsView, impegni: eventsView, spese: costsView, report: reportView })[V.tab]();
  $("#tabs").innerHTML = TABS.map(([k, n]) => `<button data-act="tab" data-id="${k}" ${V.tab === k ? 'aria-current="page"' : ""}>${ico(k)}${n}</button>`).join("");
};
const commit = () => { $("#toast").classList.remove("on"); save(); draw(); };

/* ---------- Avvisi ---------- */
let toastTimer, toastFn;
const toast = (text, label, fn, ms = 6000) => { clearTimeout(toastTimer); toastFn = fn; $("#toast").innerHTML = `<span>${esc(text)}</span>${label ? `<button data-act="toast">${esc(label)}</button>` : ""}`; $("#toast").classList.add("on"); if (ms) toastTimer = setTimeout(() => $("#toast").classList.remove("on"), ms); };
const undo = text => { const old = structuredClone(before); toast(text, "Annulla", () => { S = old; commit(); }); };
let before = null;
const change = (fn, text) => { before = structuredClone(S); fn(); commit(); if (text) undo(text); };

/* ---------- Fogli ---------- */
let F = {};
const sheet = $("#sheet");
const openSheet = (title, body) => { sheet.innerHTML = `<header><h2>${esc(title)}</h2>${btnIco("x", "Chiudi", "close")}</header>${body}`; if (!sheet.open) sheet.showModal(); sheet.scrollTop = 0; };
const closeSheet = () => { sheet.close(); F = {}; };
const field = (label, name, val = "", attr = "") => `<label>${label}<input name="${name}" value="${esc(val)}" autocomplete="off" ${attr}></label>`;
const delBtn = act => `<button type="button" class="btn bad" data-act="${act}">Elimina</button>`;
const errBox = '<p class="err" role="alert" hidden></p>';
const fail = text => { const e = sheet.querySelector(".err"); e.textContent = text; e.hidden = false; e.scrollIntoView({ block: "nearest" }); };

/* Ore */
const pickList = q => {
  const act = S.jobs.filter(j => !j.closed), rec = recent().slice(0, 6), n = parseJob(q), exact = q.trim() ? act.find(j => keyOf(j.num, j.desc) === keyOf(n.num, n.desc)) : null, pool = q.trim() ? [...new Set([...(exact ? [exact] : []), ...find(q, act).sort(byNum)])] : [...rec, ...act.filter(j => !rec.includes(j)).sort(byNum)];
  return `<div class="list">${pool.slice(0, 60).map(j => `<button type="button" class="row" data-act="pick" data-id="${j.id}"><span class="txt"><b>${esc(jobTitle(j))}</b><span>${esc(jobSub(j))}</span></span></button>`).join("")}${q.trim() && !exact ? `<button type="button" class="row" data-act="pick-new"><span class="txt"><b>Crea "${esc(q.trim())}"</b><span>Nuova commessa</span></span></button>` : ""}${pool.length > 60 ? `<p class="row soft">Altre ${pool.length - 60}: scrivi numero o nome per trovarle.</p>` : ""}</div>`;
};
const hoursSheet = () => {
  if (!F.job) return openSheet("Scegli la commessa", `<div class="pad tall"><input class="search" type="search" data-in="pick" placeholder="Numero o descrizione" aria-label="Cerca commessa" autocomplete="off"><div id="pick">${pickList("")}</div></div>`);
  const j = job(F.job), q = [30, 60, 120, 240, 480];
  openSheet(F.id ? "Modifica ore" : "Aggiungi ore", `<form data-form="hours"><button type="button" class="row" style="background:var(--field);border-radius:11px" data-act="repick"><span class="txt"><b>${esc(jobTitle(j))}</b><span>${esc(jobSub(j))}</span></span><span class="small">Cambia</span></button>
    <div class="dur"><button type="button" class="step" data-act="dur" data-n="-1" aria-label="Meno">−</button><span class="val" id="dur" aria-live="polite">${hrs(F.min)}</span><button type="button" class="step" data-act="dur" data-n="1" aria-label="Più">+</button></div>
    <div class="chips" style="justify-content:center">${q.map(m => `<button type="button" data-act="setdur" data-n="${m}" aria-pressed="${F.min === m}">${hrs(m)}</button>`).join("")}</div>
    ${field("Giorno", "date", F.date, 'type="date" required')}<label>Nota<textarea name="note">${esc(F.note)}</textarea></label>${errBox}<button class="btn">Salva ore</button>${F.id ? delBtn("del-hours") : ""}</form>`);
};
const keepHours = () => { const f = sheet.querySelector("form"); if (f) { F.date = f.date.value || F.date; F.note = f.note.value; } };

/* Commesse, impegni, spese */
const jobSheet = j => { F = { id: j?.id }; openSheet(j ? "Modifica commessa" : "Nuova commessa", `<form data-form="job">${field("Numero", "num", j?.num, 'placeholder="Es. 2451"')}${field("Descrizione", "desc", j?.desc, 'placeholder="Es. Quadro Rossi linea 3"')}${field("Cliente (facoltativo)", "client", j?.client)}${j ? `<label class="chk"><input type="checkbox" name="closed" ${j.closed ? "checked" : ""}>Archiviata: non compare quando segni le ore</label>` : ""}${errBox}<button class="btn">Salva commessa</button>${j ? delBtn("del-job") : ""}</form>`); };
const eventSheet = e => { F = { id: e?.id }; openSheet(e ? "Modifica impegno" : "Nuovo impegno", `<form data-form="event">${field("Cosa", "title", e?.title, "required")}<div class="pair"><div style="flex:1.3">${field("Giorno", "date", e?.date ?? today(), 'type="date" required')}</div><div style="flex:1">${field("Ora", "time", e?.time, 'type="time"')}</div></div><label>Nota<textarea name="note">${esc(e?.note)}</textarea></label>${errBox}<button class="btn">Salva impegno</button>${e ? delBtn("del-event") : ""}</form>`); };
const CATS = ["Carburante", "Pasti", "Materiale", "Hotel", "Pedaggio", "Parcheggio"];
const cats = () => [...new Set([...group(S.costs, c => c.cat, () => 1).sort((a, b) => b[1] - a[1]).map(x => x[0]), ...CATS])].slice(0, 9);
const costSheet = c => { F = { id: c?.id }; const act = S.jobs.filter(j => !j.closed || j.id === c?.job).sort(byNum);
  openSheet(c ? "Modifica spesa" : "Nuova spesa", `<form data-form="cost">${field("Importo in euro", "amount", c ? (c.cents / 100).toFixed(2).replace(".", ",") : "", 'inputmode="decimal" placeholder="0,00" required')}${field("Voce", "cat", c?.cat, "required")}<div class="chips">${cats().map(x => `<button type="button" data-act="cat" data-id="${esc(x)}" aria-pressed="${c?.cat === x}">${esc(x)}</button>`).join("")}</div>${field("Giorno", "date", c?.date ?? (V.month === today().slice(0, 7) ? today() : V.month + "-01"), 'type="date" required')}
    <label>Commessa (facoltativa)<select name="job"><option value="">Nessuna</option>${act.map(j => `<option value="${j.id}" ${c?.job === j.id ? "selected" : ""}>${esc(jobFull(j))}</option>`).join("")}</select></label><label>Nota<textarea name="note">${esc(c?.note)}</textarea></label>${errBox}<button class="btn">Salva spesa</button>${c ? delBtn("del-cost") : ""}</form>`); };
/* "1.234,50", "1234.50" e "12" in centesimi */
const cents = t => { let s = t.replace(/[€\s]/g, ""); if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", "."); else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, ""); return /^\d+(\.\d{1,2})?$/.test(s) ? Math.round(+s * 100) : NaN; };

const settingsSheet = async () => {
  const kept = await navigator.storage?.persisted?.().catch(() => false), b = await readKey("before").catch(() => null), s = S.settings;
  openSheet("Impostazioni", `<form data-form="settings">${field("Il tuo nome, per i report", "name", s.name)}<div class="pair"><div style="flex:1">${field("Ore al giorno", "dayHours", s.dayHours, 'type="number" inputmode="numeric" min="1" max="16"')}</div><label style="flex:1">Scatto di + e −<select name="step">${[[15, "15 minuti"], [30, "30 minuti"], [60, "1 ora"]].map(([v, n]) => `<option value="${v}" ${s.step === v ? "selected" : ""}>${n}</option>`).join("")}</select></label></div>${errBox}<button class="btn">Salva impostazioni</button></form>
    <div class="pad"><h2 style="font-size:19px">Backup</h2><p class="small soft">I dati stanno solo su questo telefono. Se elimini l'icona dell'app li perdi. Salva il backup in iCloud Drive. Ultimo: ${s.lastBackup ? esc(itDay(iso(new Date(s.lastBackup)))) : "mai"}.</p><button class="btn" data-act="backup">Salva backup</button><button class="btn alt" data-act="restore">Ripristina da un backup</button>
    ${b ? `<button class="btn alt" data-act="rewind">Annulla: ${esc(b.why)}</button><p class="small soft">Riporta i dati a com'erano il ${esc(new Date(b.at).toLocaleString("it-IT", { dateStyle: "short", timeStyle: "short" }))}.</p>` : ""}
    <p class="small soft">${plural(S.jobs.length, "commessa", "commesse")}, ${plural(S.hours.length, "registrazione di ore", "registrazioni di ore")}, ${plural(S.events.length, "impegno", "impegni")}, ${plural(S.costs.length, "spesa", "spese")}. ${kept ? "Memoria protetta dalla pulizia automatica." : ""} Versione ${VERSIONE}.</p></div>`);
};

/* ---------- Excel in ingresso ---------- */
const loaded = {};
const lib = src => (loaded[src] ??= new Promise((ok, no) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => { delete loaded[src]; s.remove(); no(new Error("Non riesco a caricare " + src)); }; document.head.append(s); }));
const cellText = c => { if (!c || c.v == null) return ""; if (c.t === "n" && !c.w?.match(/^0\d/) && !(c.v % 1) && !/[\/:]/.test(c.w ?? "")) return String(c.v); return String(c.w ?? c.v).replace(/\s+/g, " ").trim(); };
const readBook = async file => {
  await lib("xlsx.js");
  const buf = await file.arrayBuffer(); let wb;
  if (/\.csv$/i.test(file.name)) { let t; try { t = new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { t = new TextDecoder("windows-1252").decode(buf); } wb = XLSX.read(t, { type: "string", raw: true }); } else wb = XLSX.read(buf, { type: "array" });
  return wb.SheetNames.map(name => {
    const ws = wb.Sheets[name], rows = []; if (!ws?.["!ref"]) return { name, rows };
    const r = XLSX.utils.decode_range(ws["!ref"]), lastC = Math.min(r.e.c, r.s.c + 59), lastR = Math.min(r.e.r, r.s.r + 19999);
    for (let y = r.s.r; y <= lastR; y++) { const row = []; for (let x = r.s.c; x <= lastC; x++) row.push(cellText(ws[XLSX.utils.encode_cell({ r: y, c: x })])); if (row.some(Boolean)) rows.push(row); }
    return { name, rows };
  }).filter(s => s.rows.length);
};
const NUM = [/^(n\.?|nr\.?|n°|num\.?|numero|cod\.?|codice|id)?\s*(di\s+|della\s+)?(commessa|comm\.?|job|ordine|odl)( n\.?| nr\.?| n°| numero)?$/i, /^(n\.?|nr\.?|n°|num\.?|numero|cod\.?|codice)$/i, /commess|codice|numero/i], DESC = [/^descrizione/i, /descri|oggetto|titolo|lavoro|impianto|progetto|attivit/i], CLI = [/^cliente/i, /client|committente|ragione sociale/i];
const guess = rows => {
  const width = Math.max(...rows.map(r => r.length)), hit = (row, res, not) => { for (const re of res) { const i = row.findIndex((c, k) => !not.includes(k) && re.test(c)); if (i >= 0) return i; } return -1; };
  let best = { head: -1, num: -1, desc: -1, client: -1, score: 0 };
  rows.slice(0, 25).forEach((row, y) => {
    if (row.filter(Boolean).length < 2) return;
    const cli = hit(row, CLI, []), desc = hit(row, DESC, [cli]), num = hit(row, NUM, [cli, desc]), score = (num >= 0) * 2 + (desc >= 0) * 2 + (cli >= 0);
    if (score > best.score) best = { head: y, num, desc, client: cli, score };
  });
  const body = rows.slice(best.head + 1, best.head + 60), rate = (x, f) => body.filter(r => r[x] && f(r[x])).length;
  const top = (f, not) => { let b = -1, n = 0; for (let x = 0; x < width; x++) if (!not.includes(x) && rate(x, f) > n) { n = rate(x, f); b = x; } return b; };
  if (best.num < 0) best.num = top(t => /\d/.test(t) && t.length <= 16, [best.desc, best.client]);
  if (best.desc < 0) best.desc = top(t => /[a-zà-ù]{3}/i.test(t) && t.length > 5, [best.num, best.client]);
  return best;
};
const plan = () => {
  const { rows } = F.book[F.sheetNo], c = F.cols, seen = new Map(); let dup = 0, skip = 0;
  rows.slice(c.head + 1).forEach(r => { const num = (r[c.num] ?? "").trim(), desc = (r[c.desc] ?? "").trim(), client = (r[c.client] ?? "").trim(); if (!num && !desc) { skip++; return; } const k = keyOf(num, desc); if (seen.has(k)) dup++; else seen.set(k, { num, desc, client }); });
  const mine = new Map(S.jobs.map(j => [keyOf(j.num, j.desc), j])), items = [...seen];
  const fresh = items.filter(([k]) => !mine.has(k)).length, gone = S.jobs.filter(j => !seen.has(keyOf(j.num, j.desc))), toShut = gone.filter(j => used(j.id) && !j.closed).length, toDrop = gone.filter(j => !used(j.id)).length;
  const changed = items.filter(([k, n]) => { const j = mine.get(k); return j && (j.closed || (n.desc && n.desc !== j.desc) || (n.client && n.client !== j.client)); }).length;
  return { items, fresh, changed, same: items.length - fresh - changed, dup, skip, toShut, toDrop };
};
const importSheet = () => {
  const { rows } = F.book[F.sheetNo], c = F.cols, p = plan(), width = Math.max(...rows.map(r => r.length)), head = c.head >= 0 ? rows[c.head] : [];
  const opts = (name, label, none) => `<label>${label}<select data-in="${name}">${none ? '<option value="-1">Nessuna</option>' : ""}${Array.from({ length: width }, (_, i) => `<option value="${i}" ${c[name] === i ? "selected" : ""}>${esc(head[i] || "Colonna " + (i + 1) + (rows[c.head + 1]?.[i] ? ", es. " + rows[c.head + 1][i].slice(0, 24) : ""))}</option>`).join("")}</select></label>`;
  const say = [p.fresh && plural(p.fresh, "nuova", "nuove"), p.changed && plural(p.changed, "aggiornata", "aggiornate"), p.same && plural(p.same, "già presente", "già presenti"), F.mode === "over" && p.toDrop && plural(p.toDrop, "tolta", "tolte"), F.mode === "over" && p.toShut && plural(p.toShut, "archiviata perché ha ore o spese", "archiviate perché hanno ore o spese")].filter(Boolean).join(", ");
  const top = sheet.scrollTop;
  openSheet("Importa commesse", `<div class="pad"><p class="small soft">${esc(F.name)}</p>${F.book.length > 1 ? `<label>Foglio<select data-in="sheetNo">${F.book.map((b, i) => `<option value="${i}" ${i === F.sheetNo ? "selected" : ""}>${esc(b.name)}</option>`).join("")}</select></label>` : ""}
    <label>Riga con i titoli delle colonne<select data-in="head"><option value="-1">Non c'è</option>${rows.slice(0, 25).map((r, i) => `<option value="${i}" ${c.head === i ? "selected" : ""}>${esc(i + 1 + ": " + r.filter(Boolean).slice(0, 4).join(" | ").slice(0, 50))}</option>`).join("")}</select></label>
    ${opts("num", "Colonna del numero", true)}${opts("desc", "Colonna della descrizione", true)}${opts("client", "Colonna del cliente", true)}
    ${p.items.length ? `<table class="prev">${p.items.slice(0, 5).map(([, x]) => `<tr><td><b>${esc(x.num || "-")}</b></td><td>${esc(x.desc)}</td><td class="soft">${esc(x.client)}</td></tr>`).join("")}</table>` : ""}
    <div class="seg"><button data-act="mode" data-id="add" aria-pressed="${F.mode === "add"}">Aggiungi</button><button data-act="mode" data-id="over" aria-pressed="${F.mode === "over"}">Sovrascrivi</button></div>
    <p class="small">${F.mode === "add" ? "Aggiunge quelle del file e lascia le altre." : "L'elenco diventa quello del file. Le ore già segnate restano."} ${p.items.length ? esc(cap(say)) + "." : ""}${p.dup ? " " + plural(p.dup, "riga ripetuta saltata", "righe ripetute saltate") + "." : ""}</p>${errBox}
    <button class="btn" data-act="do-import" ${p.items.length ? "" : "disabled"}>${p.items.length ? "Importa " + plural(p.items.length, "commessa", "commesse") : "Scegli le colonne giuste"}</button></div>`);
  sheet.scrollTop = top;
};
const doImport = async () => {
  const p = plan(), over = F.mode === "over"; await snapshot("importazione " + F.name);
  change(() => {
    const mine = new Map(S.jobs.map(j => [keyOf(j.num, j.desc), j])), keep = new Set();
    for (const [k, n] of p.items) { let j = mine.get(k); if (j) { if (n.desc) j.desc = n.desc; if (n.client) j.client = n.client; j.closed = false; } else { j = { id: uid(), ...n, closed: false }; S.jobs.push(j); } keep.add(j.id); }
    if (over) { S.jobs = S.jobs.filter(j => keep.has(j.id) || used(j.id)); for (const j of S.jobs) if (!keep.has(j.id)) j.closed = true; }
    V.tab = "commesse"; V.q = "";
  }, plural(p.items.length, "commessa importata", "commesse importate"));
  closeSheet();
};

/* ---------- File in uscita ---------- */
const TYPES = { xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pdf: "application/pdf", json: "application/json" };
const give = async (blob, name) => {
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); return true; } catch (e) { if (e.name === "AbortError") return false; if (e.name !== "NotAllowedError") console.warn(e); } }
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); return true;
};
const serial = s => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d) / 86400000 + 25569; };
const makeXlsx = (side, m) => {
  const d = reportData(side, m), wb = XLSX.utils.book_new(), who = S.settings.name, T = v => ({ t: "s", v: String(v ?? "") }), N = (v, z) => ({ t: "n", v, z }), D = v => N(serial(v), "dd/mm/yyyy");
  const sheetOf = (name, rows, cols) => { const ws = XLSX.utils.aoa_to_sheet(rows); ws["!cols"] = cols.map(wch => ({ wch })); XLSX.utils.book_append_sheet(wb, ws, name); return ws; };
  const intro = [[T((side === "ore" ? "Report commesse " : "Report spese ") + monthName(m).toLowerCase())], ...(who ? [[T(who)]] : []), []], first = intro.length + 2;
  if (side === "ore") {
    const n = d.by.length;
    sheetOf("Riepilogo", [...intro, ["Numero", "Descrizione", "Cliente", "Ore"].map(T), ...d.by.map(([j, v]) => [T(j?.num), T(j ? j.desc : "Commessa eliminata"), T(j?.client), N(v / 60, "0.00")]), [T("Totale"), T(""), T(""), { t: "n", v: d.total / 60, z: "0.00", f: `SUM(D${first}:D${first + n - 1})` }]], [14, 40, 24, 10]);
    sheetOf("Dettaglio", [["Data", "Numero", "Descrizione", "Cliente", "Ore", "Nota"].map(T), ...d.rows.map(h => { const j = job(h.job); return [D(h.date), T(j?.num), T(j ? j.desc : "Commessa eliminata"), T(j?.client), N(h.min / 60, "0.00"), T(h.note)]; })], [12, 14, 40, 24, 8, 40]);
  } else {
    const n = d.by.length, Z = '#,##0.00 "€"';
    sheetOf("Riepilogo", [...intro, ["Voce", "Importo"].map(T), ...d.by.map(([c, v]) => [T(c), N(v / 100, Z)]), [T("Totale"), { t: "n", v: d.total / 100, z: Z, f: `SUM(B${first}:B${first + n - 1})` }]], [30, 14]);
    sheetOf("Dettaglio", [["Data", "Voce", "Importo", "Commessa", "Nota"].map(T), ...d.rows.map(c => [D(c.date), T(c.cat), N(c.cents / 100, Z), T(c.job ? jobFull(job(c.job)) : ""), T(c.note)])], [12, 22, 14, 40, 40]);
  }
  return new Blob([XLSX.write(wb, { type: "array", bookType: "xlsx" })], { type: TYPES.xlsx });
};
/* I caratteri base del PDF coprono l'alfabeto occidentale: gli altri diventano "?" */
const latin = s => String(s ?? "").replace(/[\u00a0\u202f]/g, " ").replace(/[^\x09\x0a\x20-\x7e\u00a1-\u00ff€‘’“”–—•…]/g, "?");
const makePdf = (side, m) => {
  const d = reportData(side, m), doc = new jspdf.jsPDF({ unit: "mm", format: "a4" }), ore = side === "ore", right = { halign: "right", cellWidth: 28 };
  const table = o => doc.autoTable({ margin: { left: 16, right: 16, bottom: 18 }, theme: "plain", styles: { fontSize: 10, cellPadding: { top: 1.8, bottom: 1.8, left: 1, right: 1 }, textColor: 25, lineColor: 205, lineWidth: { bottom: 0.15 }, overflow: "linebreak" }, headStyles: { fontStyle: "bold", lineColor: 25, lineWidth: { bottom: 0.4 } }, footStyles: { fontStyle: "bold", lineWidth: 0 }, showFoot: "lastPage", rowPageBreak: "avoid", ...o });
  doc.setFillColor(246, 199, 0).rect(0, 0, 210, 7, "F"); doc.setDrawColor(23, 21, 12).setLineWidth(0.4); for (let i = 0; i <= 42; i++) doc.line(i * 5, 7, i * 5, i % 2 ? 5 : 3.4);
  doc.setFont("helvetica", "bold").setFontSize(20).text(latin((ore ? "Report commesse " : "Report spese ") + monthName(m).toLowerCase()), 16, 22);
  doc.setFont("helvetica", "normal").setFontSize(11).setTextColor(80); if (S.settings.name) doc.text(latin(S.settings.name), 16, 28.5);
  const tot = ore ? hrs(d.total) + " in " + plural(d.days, "giorno", "giorni") : eur(d.total); doc.text(latin("Totale: " + tot), 194, S.settings.name ? 28.5 : 22, { align: "right" });
  const L = a => a.map(latin), end = () => doc.lastAutoTable.finalY;
  const title = t => { let y = end() + 13; if (y > 262) { doc.addPage(); y = 20; } doc.setFont("helvetica", "bold").setFontSize(13).setTextColor(25).text(t, 17, y); return y + 3; };
  if (ore) {
    table({ startY: 35, head: [["Numero", "Descrizione", "Cliente", { content: "Ore", styles: { halign: "right" } }]], body: d.by.map(([j, v]) => L([j?.num, j ? j.desc : "Commessa eliminata", j?.client, nf.format(v / 60)])), foot: [["Totale", "", "", { content: nf.format(d.total / 60), styles: { halign: "right" } }]], columnStyles: { 0: { cellWidth: 28 }, 2: { cellWidth: 42 }, 3: { ...right, cellWidth: 18 } } });
    table({ startY: title("Giorno per giorno"), head: [["Data", "Commessa", "Nota", { content: "Ore", styles: { halign: "right" } }]], body: d.rows.map(h => L([itDay(h.date), jobFull(job(h.job)), h.note, nf.format(h.min / 60)])), columnStyles: { 0: { cellWidth: 26 }, 2: { cellWidth: 56 }, 3: { ...right, cellWidth: 18 } } });
  } else {
    table({ startY: 35, head: [["Voce", { content: "Importo", styles: { halign: "right" } }]], body: d.by.map(([c, v]) => L([c, eur(v)])), foot: [["Totale", { content: latin(eur(d.total)), styles: { halign: "right" } }]], columnStyles: { 1: { ...right, cellWidth: 36 } } });
    table({ startY: title("Dettaglio"), head: [["Data", "Voce", "Commessa", "Nota", { content: "Importo", styles: { halign: "right" } }]], body: d.rows.map(c => L([itDay(c.date), c.cat, c.job ? jobFull(job(c.job)) : "", c.note, eur(c.cents)])), columnStyles: { 0: { cellWidth: 26 }, 1: { cellWidth: 32 }, 4: right } });
  }
  const pages = doc.getNumberOfPages(); for (let i = 1; i <= pages; i++) { doc.setPage(i); doc.setFont("helvetica", "normal").setFontSize(9).setTextColor(110).text(i + " di " + pages, 194, 288, { align: "right" }); }
  return doc.output("blob");
};
const libs = () => Promise.all([lib("xlsx.js"), lib("pdf.js").then(() => lib("pdf-tabelle.js"))]);
const sendReport = async kind => { await libs(); const name = (V.side === "ore" ? "Report commesse " : "Report spese ") + V.month + "." + kind; await give(kind === "xlsx" ? makeXlsx(V.side, V.month) : makePdf(V.side, V.month), name); };
const backup = async () => {
  const ok = await give(new Blob([JSON.stringify({ app: "commesse-report", at: new Date().toISOString(), ...S })], { type: TYPES.json }), "Backup commesse " + today() + ".json");
  if (ok) { S.settings.lastBackup = Date.now(); if (sheet.open) closeSheet(); commit(); toast("Backup creato. Controlla che sia in iCloud Drive."); }
};
const restore = async file => {
  let raw; try { raw = JSON.parse(await file.text()); } catch { return toast("Questo file non è un backup di Commesse."); }
  if (raw?.app !== "commesse-report" || !Array.isArray(raw.jobs) || !Array.isArray(raw.hours)) return toast("Questo file non è un backup di Commesse.");
  const next = clean(raw);
  if (!confirm(`Il backup contiene ${plural(next.jobs.length, "commessa", "commesse")}, ${plural(next.hours.length, "registrazione di ore", "registrazioni di ore")}, ${plural(next.events.length, "impegno", "impegni")} e ${plural(next.costs.length, "spesa", "spese")}.\n\nSostituisce tutti i dati di adesso. Continuo?`)) return;
  await snapshot("ripristino"); if (sheet.open) closeSheet(); change(() => { S = next; }, "Backup ripristinato");
};

/* ---------- Comandi ---------- */
const remove = (key, id, text) => { change(() => { S[key] = S[key].filter(x => x.id !== id); }, text); closeSheet(); };
const ACT = {
  tab: d => { V.tab = d.id; draw(); scrollTo(0, 0); if (d.id === "report") libs().catch(() => {}); },
  day: d => { const n = addDays(V.day, +d.n); if (n <= today()) V.day = n; draw(); }, month: d => { V.month = addMonths(V.month, +d.n); draw(); }, side: d => { V.side = d.id; draw(); }, archive: () => { V.archive = !V.archive; draw(); }, past: () => { V.past = !V.past; draw(); },
  close: closeSheet, toast: () => { $("#toast").classList.remove("on"); toastFn?.(); }, settings: settingsSheet, backup, restore: () => $("#file-backup").click(), excel: () => $("#file-excel").click(), send: d => sendReport(d.id),
  rewind: async () => { const b = await readKey("before"); if (!b || !confirm("Riporto tutti i dati a com'erano prima di: " + b.why + "?\nQuello che hai segnato dopo si perde.")) return; closeSheet(); change(() => { S = clean(b.state); }, "Fatto"); },
  bump: d => { const h = S.hours.find(x => x.id === d.id), n = +d.n; if (!h) return; if (h.min + n <= 0) return change(() => { S.hours = S.hours.filter(x => x !== h); }, "Ore tolte da " + jobTitle(job(h.job))); if (n > 0 && sum(S.hours.filter(x => x.date === h.date), x => x.min) + n > 1440) return toast("Un giorno ha 24 ore."); h.min += n; h.at = Date.now(); commit(); },
  quick: d => { before = structuredClone(S); if (addHours(d.id, V.day, 60)) { commit(); undo("1 ora su " + jobTitle(job(d.id))); } else toast("Un giorno ha 24 ore."); },
  "new-hours": () => { F = { min: 60, date: V.day, note: "" }; hoursSheet(); }, "edit-hours": d => { F = { ...S.hours.find(h => h.id === d.id) }; hoursSheet(); },
  pick: d => { F.job = d.id; hoursSheet(); }, "pick-new": () => { const n = parseJob(sheet.querySelector("[data-in=pick]").value), old = S.jobs.find(j => keyOf(j.num, j.desc) === keyOf(n.num, n.desc)); if (old) old.closed = false; const j = old ?? { id: uid(), ...n, client: "", closed: false }; if (!old) S.jobs.push(j); commit(); F.job = j.id; hoursSheet(); }, repick: () => { keepHours(); F.job = null; hoursSheet(); },
  dur: d => { const st = S.settings.step; ACT.setdur({ n: Math.min(1440, Math.max(st, F.min + d.n * st)) }); }, setdur: d => { F.min = +d.n; $("#dur").textContent = hrs(F.min); sheet.querySelectorAll("[data-act=setdur]").forEach(b => b.setAttribute("aria-pressed", +b.dataset.n === F.min)); }, "del-hours": () => remove("hours", F.id, "Ore eliminate"),
  "new-job": () => jobSheet(), "edit-job": d => jobSheet(job(d.id)), "del-job": () => { const j = job(F.id); if (used(j.id)) { change(() => { j.closed = true; }, "Ha ore o spese: l'ho archiviata"); closeSheet(); } else remove("jobs", j.id, "Commessa eliminata"); },
  "new-event": () => eventSheet(), "edit-event": d => eventSheet(S.events.find(e => e.id === d.id)), "del-event": () => remove("events", F.id, "Impegno eliminato"), done: d => { const e = S.events.find(x => x.id === d.id); e.done = !e.done; commit(); },
  "new-cost": () => costSheet(), "edit-cost": d => costSheet(S.costs.find(c => c.id === d.id)), "del-cost": () => remove("costs", F.id, "Spesa eliminata"), cat: d => { sheet.querySelector("[name=cat]").value = d.id; sheet.querySelectorAll("[data-act=cat]").forEach(b => b.setAttribute("aria-pressed", b.dataset.id === d.id)); },
  mode: d => { F.mode = d.id; importSheet(); }, "do-import": doImport,
  "try-anyway": () => { sessionStorage.setItem("prova", "1"); start(); },
  update: () => waiting?.postMessage("aggiorna"),
};
const FORM = {
  hours: f => {
    if (!isDay(f.date.value)) return fail("Scegli il giorno."); if (f.date.value > today()) return fail("Il giorno non può essere nel futuro.");
    if (sum(S.hours.filter(h => h.date === f.date.value && h.id !== F.id), h => h.min) + F.min > 1440) return fail("In questo giorno superi le 24 ore.");
    const { job: jobId, min, id } = F, date = f.date.value, note = f.note.value.trim(); change(() => { if (id) S.hours = S.hours.filter(h => h.id !== id); addHours(jobId, date, min, note); V.day = date; }, hrs(min) + " su " + jobTitle(job(jobId))); closeSheet();
  },
  job: f => {
    const n = { num: f.num.value.trim(), desc: f.desc.value.trim(), client: f.client.value.trim(), closed: !!f.closed?.checked }; if (!n.num && !n.desc) return fail("Scrivi il numero o la descrizione.");
    const twin = S.jobs.find(j => j.id !== F.id && keyOf(j.num, j.desc) === keyOf(n.num, n.desc)); if (twin) return fail("C'è già: " + jobFull(twin) + (twin.closed ? " (archiviata)." : "."));
    const id = F.id; change(() => { if (id) Object.assign(job(id), n); else S.jobs.push({ id: uid(), ...n }); }, "Commessa salvata"); closeSheet();
  },
  event: f => { if (!f.title.value.trim() || !isDay(f.date.value)) return fail("Scrivi cosa e quando."); const n = { title: f.title.value.trim(), date: f.date.value, time: f.time.value, note: f.note.value.trim() }, id = F.id; change(() => { if (id) Object.assign(S.events.find(e => e.id === id), n); else S.events.push({ id: uid(), done: false, ...n }); }, "Impegno salvato"); closeSheet(); },
  cost: f => { const c = cents(f.amount.value); if (!(c > 0)) return fail("Scrivi l'importo, per esempio 12,50."); if (!f.cat.value.trim()) return fail("Scegli o scrivi la voce."); if (!isDay(f.date.value)) return fail("Scegli il giorno."); const n = { cents: c, cat: cap(f.cat.value.trim()), date: f.date.value, job: f.job.value, note: f.note.value.trim() }, id = F.id; change(() => { if (id) Object.assign(S.costs.find(x => x.id === id), n); else S.costs.push({ id: uid(), ...n }); V.month = n.date.slice(0, 7); }, "Spesa salvata"); closeSheet(); },
  settings: f => { S.settings = clean({ settings: { ...S.settings, name: f.name.value.trim(), dayHours: f.dayHours.value, step: f.step.value } }).settings; commit(); closeSheet(); toast("Impostazioni salvate"); },
};
document.addEventListener("click", e => { const b = e.target.closest("[data-act]"); if (!b) { if (e.target === sheet) closeSheet(); return; } Promise.resolve().then(() => ACT[b.dataset.act](b.dataset)).catch(x => { console.error(x); toast("Qualcosa non ha funzionato: " + x.message); }); });
document.addEventListener("submit", e => { e.preventDefault(); const f = e.target.elements; FORM[e.target.dataset.form]?.(f); });
document.addEventListener("input", e => { const k = e.target.dataset.in; if (k === "q") { V.q = e.target.value; $("#jobs").innerHTML = jobsList(); } if (k === "pick") $("#pick").innerHTML = pickList(e.target.value); });
document.addEventListener("change", e => {
  const k = e.target.dataset.in, v = e.target.value;
  if (k === "day" && isDay(v)) { V.day = v > today() ? today() : v; draw(); }
  if (["num", "desc", "client"].includes(k)) { F.cols[k] = +v; importSheet(); }
  if (k === "head") { F.cols.head = +v; importSheet(); }
  if (k === "sheetNo") { F.sheetNo = +v; F.cols = guess(F.book[F.sheetNo].rows); importSheet(); }
});
$("#file-excel").addEventListener("change", async e => {
  const file = e.target.files[0]; e.target.value = ""; if (!file) return; toast("Leggo " + file.name, "", null, 0);
  try { const book = await readBook(file); $("#toast").classList.remove("on"); if (!book.length) return toast("Il file è vuoto."); const g = book.map(b => guess(b.rows)), no = g.reduce((b, x, i) => (x.score > g[b].score ? i : b), 0); F = { book, name: file.name, sheetNo: no, cols: g[no], mode: "add" }; importSheet(); }
  catch (x) { console.error(x); toast(/password|encrypt/i.test(x.message) ? "Il file è protetto da password: toglila e riprova." : "Non riesco a leggere questo file. Serve un Excel o un CSV."); }
});
$("#file-backup").addEventListener("change", e => { const f = e.target.files[0]; e.target.value = ""; if (f) restore(f); });
sheet.addEventListener("cancel", () => { F = {}; });

/* ---------- Avvio ---------- */
let waiting = null;
const start = async () => {
  const iphone = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1), installed = navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
  if (iphone && !installed && !sessionStorage.getItem("prova")) {
    $("#tabs").innerHTML = ""; $("#app").innerHTML = `<div class="tape">${ruler([])}</div><div class="head"><h1>Prima aggiungila alla schermata Home</h1></div><section style="margin-top:0"><p>Apri il menu <b>Condividi</b> di Safari e scegli <b>Aggiungi alla schermata Home</b>. Poi apri Commesse dalla sua icona.</p><p class="soft" style="margin:14px 0 22px">Fallo prima di inserire i dati: quelli scritti qui in Safari non passano nell'app.</p><button class="btn alt" data-act="try-anyway">Continua solo per provare</button></section>`; return;
  }
  try { const raw = await readKey("state"); if (raw) S = clean(raw); } catch (e) { console.error(e); $("#app").innerHTML = '<div class="head"><h1>Non riesco ad aprire i dati</h1><p>Chiudi l\'app e riaprila. Se succede ancora, riavvia il telefono. Non eliminare l\'icona: i dati sono lì dentro.</p></div>'; return; }
  navigator.storage?.persist?.().catch(() => {}); draw();
};
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState !== "visible" || !$("#tabs").innerHTML) return;
  if (V.seen !== today()) { if (V.day === V.seen) V.day = today(); if (V.month === V.seen.slice(0, 7)) V.month = today().slice(0, 7); V.seen = today(); }
  if (!pending && !broken && !sheet.open) { const raw = await readKey("state").catch(() => null); if (raw && !pending && !sheet.open) S = clean(raw); }
  if (!sheet.open) draw();
});
if ("serviceWorker" in navigator) {
  const had = !!navigator.serviceWorker.controller; let once = false;
  const ready = w => { waiting = w; toast("C'è una nuova versione", "Aggiorna", () => ACT.update(), 0); };
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (had && !once) { once = true; location.reload(); } });
  navigator.serviceWorker.register("sw.js").then(r => { if (r.waiting && had) ready(r.waiting); r.addEventListener("updatefound", () => { const w = r.installing; w?.addEventListener("statechange", () => { if (w.state === "installed" && navigator.serviceWorker.controller) ready(w); }); }); }).catch(e => console.warn(e));
}
start();
