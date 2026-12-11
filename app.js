// Dose : Task Engine — app logic.
// Storage modes:
//   cloud: Supabase (login + Postgres + realtime sync across devices)
//   demo:  localStorage, used automatically while config.js still has placeholder keys
const SUPABASE_CDN = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
const LS_KEY = "dose.tasks.v2";
const cfg = window.DOSE_CONFIG || {};
const DEMO = !cfg.supabaseUrl || !cfg.supabaseKey || cfg.supabaseUrl.includes("YOUR_") || cfg.supabaseKey.includes("YOUR_");

// ---------- helpers ----------
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = (n) => String(n).padStart(2, "0");
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = parse(k); d.setDate(d.getDate() + n); return keyOf(d); };
const today = () => keyOf(new Date());
const fmt = (k, o) => parse(k).toLocaleDateString("en-IN", o);
const dayCode = (k) => `DOSE-${k.slice(5, 7)}${k.slice(8, 10)}`;
const short = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const PRI = { 1: "High", 2: "Medium", 3: "Low" };
const PCL = { 1: "hi", 2: "md", 3: "lo" };
const XPP = { 1: 30, 2: 20, 3: 10 }, BONUS = 50, PER_LVL = 250;
const CAT = { work: "Work", study: "Study", personal: "Personal", health: "Health" };
const REP = { daily: "Every day", weekdays: "Every weekday", weekly: "Every week" };
const LS_ROUT = "dose.routines.v1";
const fmtTime = (t) => { if (!t) return ""; const [h, m] = t.split(":").map(Number); const d = new Date(2000, 0, 1, h, m); return d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }).toUpperCase(); };
const fmtEst = (m) => (!m ? "" : m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`);
const nowHM = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const WORDS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];

// ---------- state ----------
let tasks = new Map();   // id -> {id,title,description,priority,day,done,done_at,created_at}
let sel = today();
let catFilter = "";
let routines = new Map(); // id -> routine rule
let holdUntil = 0, holdTimer = 0, dirty = false;
let sb = null, uid = null, channel = null;
const chains = new Map(), inflight = new Map();

// ---------- storage ----------
const hm = (t) => (t ? String(t).slice(0, 5) : null);
const norm = (r) => ({ id: r.id, title: r.title, description: r.description || "", priority: r.priority || 2, day: r.day, done: !!r.done, done_at: r.done_at || null, created_at: r.created_at || new Date().toISOString(), category: r.category || null, estimate_min: r.estimate_min || null, due_time: hm(r.due_time), series_id: r.series_id || null });
const normR = (r) => ({ ...r, due_time: hm(r.due_time), category: r.category || null, estimate_min: r.estimate_min || null });
const dbRow = (t) => ({ id: t.id, title: t.title, description: t.description, priority: t.priority, day: t.day, done: t.done, done_at: t.done_at, category: t.category, estimate_min: t.estimate_min, due_time: t.due_time, series_id: t.series_id });
function saveLocal() { if (!DEMO) return; try { localStorage.setItem(LS_KEY, JSON.stringify([...tasks.values()])); localStorage.setItem(LS_ROUT, JSON.stringify([...routines.values()])); } catch (e) {} }
function loadLocal() { try { for (const t of JSON.parse(localStorage.getItem(LS_KEY) || "[]")) if (t && t.id) tasks.set(t.id, norm(t)); for (const r of JSON.parse(localStorage.getItem(LS_ROUT) || "[]")) if (r && r.id) routines.set(r.id, normR(r)); } catch (e) {} }
function write(id, op) {
  if (DEMO) { saveLocal(); return; }
  inflight.set(id, (inflight.get(id) || 0) + 1);
  const p = (chains.get(id) || Promise.resolve())
    .then(async () => { const { error } = await op(); if (error) throw error; })
    .catch((e) => { console.error(e); toast(navigator.onLine ? "Couldn't save. Reloading your tasks." : "You're offline. Change not saved."); reload(); })
    .finally(() => { const n = (inflight.get(id) || 1) - 1; n ? inflight.set(id, n) : inflight.delete(id); });
  chains.set(id, p);
}
function addTask(title, description, priority, day, extra = {}) {
  const t = { id: uuid(), title, description, priority, day, done: false, done_at: null, created_at: new Date().toISOString(), category: null, estimate_min: null, due_time: null, series_id: null, ...extra };
  tasks.set(t.id, t);
  write(t.id, () => sb.from("tasks").insert(dbRow(t)));
  return t;
}
function patch(id, ch) {
  const t = tasks.get(id); if (!t) return;
  Object.assign(t, ch);
  write(id, () => sb.from("tasks").update(ch).eq("id", id));
}
function removeTask(id) {
  const t = tasks.get(id); if (!t) return;
  tasks.delete(id); render();
  write(id, () => sb.from("tasks").delete().eq("id", id));
  toast("Task deleted", { undo: () => {
    tasks.set(id, t); render();
    write(id, () => sb.from("tasks").insert(dbRow(t)));
  } });
}

// ---------- derived ----------
const dayTasks = (k) => [...tasks.values()].filter((t) => t.day === k);
// Timed tasks first (by time), then anytime tasks by priority.
const byPriority = (a) => [...a].sort((x, y) => (x.due_time ? 0 : 1) - (y.due_time ? 0 : 1) || (x.due_time || "").localeCompare(y.due_time || "") || x.priority - y.priority || x.created_at.localeCompare(y.created_at));
const estLeft = (a) => a.filter((t) => !t.done).reduce((s, t) => s + (t.estimate_min || 0), 0);
function routeOrder(k) { // done stops first (in the order they were finished), then what's left by priority
  const a = dayTasks(k);
  const done = a.filter((t) => t.done).sort((x, y) => (x.done_at || "").localeCompare(y.done_at || ""));
  return [...done, ...byPriority(a.filter((t) => !t.done))];
}
function dayXp(k) {
  const a = dayTasks(k); if (!a.length) return 0;
  let xp = 0; for (const t of a) if (t.done) xp += XPP[t.priority] || 0;
  return xp + (a.every((t) => t.done) ? BONUS : 0);
}
function totalXp() {
  const days = new Set([...tasks.values()].map((t) => t.day));
  let xp = 0; for (const d of days) xp += dayXp(d);
  return xp;
}
const levelOf = (xp) => Math.floor(xp / PER_LVL) + 1;
const complete = (k) => { const a = dayTasks(k); return a.length > 0 && a.every((t) => t.done); };
function streak() {
  let d = today(), n = 0;
  if (!complete(d)) d = addDays(d, -1);
  while (complete(d)) { n++; d = addDays(d, -1); }
  return n;
}

// ---------- toggle (the core action) ----------
function toggle(id, { quiet = false } = {}) {
  const t = tasks.get(id); if (!t) return;
  const lvBefore = levelOf(totalXp()), wasComplete = complete(t.day);
  const done = !t.done;
  patch(id, { done, done_at: done ? new Date().toISOString() : null });
  try { settings.vibrate !== false && navigator.vibrate && navigator.vibrate(done ? [10, 30, 16] : 8); } catch (e) {}
  const li = document.querySelector(`.task[data-id="${id}"]`);
  if (li) { li.classList.toggle("done", done); li.querySelector(".chk").setAttribute("aria-pressed", done); }
  hold(700);
  stats();
  if (!done || quiet) return;
  const lvAfter = levelOf(totalXp());
  const gain = XPP[t.priority] + (!wasComplete && complete(t.day) ? BONUS : 0);
  if (lvAfter > lvBefore) toast(`Level up. You're LVL ${lvAfter} now.`, { xp: `+${gain} XP` });
  else if (!wasComplete && complete(t.day)) toast("Dose complete. Day delivered.", { xp: `+${gain} XP` });
  else toast(`Done: ${short(t.title, 34)}`, { xp: `+${gain} XP` });
}
function hold(ms) { holdUntil = Date.now() + ms; clearTimeout(holdTimer); holdTimer = setTimeout(render, ms + 10); }

// ======================================================================
// v3 SCREENS — dashboard layout (top bar, icon rail, pages)
// ======================================================================
const ICONS = {
  overview: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  tasks: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 10v10"/>',
  week: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  journey: '<path d="M9 18 3 21V6l6-3 6 3 6-3v15l-6 3-6-3z"/><path d="M9 3v15M15 6v15"/>',
  routines: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  insights: '<path d="M4 20V11M10 20V4M16 20v-6M21 20H3"/>',
  settings: '<path d="M4 6h9M17 6h3M15 4v4M4 12h3M11 12h9M9 10v4M4 18h11M19 18h1M17 16v4"/>',
  status: '<circle cx="6" cy="6" r="1.4"/><circle cx="12" cy="6" r="1.4"/><circle cx="18" cy="6" r="1.4"/><circle cx="6" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="18" cy="12" r="1.4"/><circle cx="6" cy="18" r="1.4"/><circle cx="12" cy="18" r="1.4"/><circle cx="18" cy="18" r="1.4"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  flame: '<path d="M12 22c4 0 7-3 7-7 0-5-5-7-5-12-3 2-5 5-5 8-1-1-2-2-2-4-2 2-3 5-3 8 0 4 3 7 8 7z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  flag: '<path d="M5 21V4h11l-2 4 2 4H5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  play: '<path d="M7 4v16l13-8z"/>',
  refill: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V5a1 1 0 0 1 1-1h11"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.2a2.6 2.6 0 0 1 5 1c0 1.8-2.5 2.3-2.5 3.8"/><path d="M12 17.2v.1"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
};
const icon = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[k]}</svg>`;
const PAGES = ["overview", "tasks", "week", "routines", "insights", "settings", "help"];
const NAV = [["overview", "Overview"], ["tasks", "Tasks"], ["week", "Week"], ["journey", "Journey"], null, ["routines", "Routines"], ["insights", "Insights"]];
let page = "overview", rangeDays = 14, weekAnchor = null, bannerOff = false, bannerFn = null;

// ---------- settings (per device) ----------
const settings = { defPri: 2, defCat: "", weekStart: 1, vibrate: true, theme: "dark", density: "comfortable" };
try { Object.assign(settings, JSON.parse(localStorage.getItem("dose.settings.v1") || "{}")); } catch (e) {}
function saveSettings() { try { localStorage.setItem("dose.settings.v1", JSON.stringify(settings)); } catch (e) {} }
function applyTheme() {
  const t = settings.theme === "system" ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : settings.theme;
  document.documentElement.dataset.theme = t;
  document.documentElement.classList.toggle("compact", settings.density === "compact");
  document.querySelector("meta[name=theme-color]")?.setAttribute("content", t === "light" ? "#f7f7f7" : "#121212");
  document.querySelectorAll("input[name=theme]").forEach((r) => (r.checked = r.value === settings.theme));
}
try { matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => settings.theme === "system" && applyTheme()); } catch (e) {}
applyTheme();

$("#rail").innerHTML = NAV.map((n) => (n ? `<a href="#${n[0]}" data-nav="${n[0]}" title="${n[1]}">${icon(n[0])}<span>${n[1]}</span></a>` : `<div class="sep"></div>`)).join("") +
  `<a class="bottom" href="#help" data-nav="help" title="Help">${icon("help")}<span>Help</span></a>` +
  `<a href="#settings" data-nav="settings" title="Settings">${icon("settings")}<span>Settings</span></a>`;

// ---------- routing ----------
function route() {
  let h = location.hash.slice(1);
  if (h === "journey") {
    history.replaceState(null, "", "#" + page);
    if (dayTasks(sel).length) openJourney(); else toast("Add a task to this day first.");
    h = page;
  }
  if (!PAGES.includes(h)) h = "overview";
  const changed = h !== page; page = h;
  document.querySelectorAll(".page").forEach((s) => (s.hidden = s.dataset.page !== page));
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === page));
  document.querySelectorAll("[data-tab]").forEach((a) => a.classList.toggle("on", a.dataset.tab === page));
  $("#moreSheet").hidden = true; $("#acctMenu").hidden = true;
  if (page !== "help") document.querySelectorAll(".hp video").forEach((v) => v.pause());
  holdUntil = 0; render();
  if (changed) scrollTo(0, 0);
}
addEventListener("hashchange", route);

// ---------- render entry points (called by the data layer) ----------
function render() {
  if (Date.now() < holdUntil) return;
  renderTop();
  ({ overview: renderOverview, tasks: renderTasks, week: renderWeekPage, routines: renderRoutines, insights: renderInsights, settings: renderSettings, help: renderHelp })[page]();
}
function stats() { // counts only; keeps task rows in place so the strike-through can animate
  renderTop();
  if (page === "overview") renderOverview(true);
  else if (page === "tasks") renderTaskFoot();
  else if (page === "week") renderWeekPage();
  else if (page === "insights") renderInsights();
}
function go(k) { sel = k; weekAnchor = null; holdUntil = 0; render(); }

function dayStats(k) {
  const a = dayTasks(k), n = a.length, dn = a.filter((t) => t.done).length;
  return { a, n, dn, left: n - dn, pct: n ? Math.round(((n - dn) / n) * 100) : null, planned: a.reduce((s, t) => s + (t.estimate_min || 0), 0), estLeft: estLeft(a) };
}
const unfinishedEarlier = () => { const td = today(); return [...tasks.values()].filter((t) => !t.done && t.day < td); };

function renderTop() {
  const td = today(), rel = sel === td ? "Today" : sel === addDays(td, 1) ? "Tomorrow" : sel === addDays(td, -1) ? "Yesterday" : null;
  $("#dayLabel").textContent = fmt(sel, { weekday: "short", day: "numeric", month: "short" });
  const b = $("#dayBadge"); b.textContent = (rel || (sel < td ? "Past" : "Upcoming")).toUpperCase(); b.className = "badge" + (sel === td ? " badge-amber" : "");
  $("#dayInput").value = sel;
  const xp = totalXp(), lv = levelOf(xp), into = xp % PER_LVL;
  $("#lvlN").textContent = `LVL ${lv}`; $("#lvlXp").textContent = `${xp} XP`; $("#lvlBar").style.width = (into / PER_LVL) * 100 + "%";
  const old = unfinishedEarlier();
  let msg = "", act = "";
  if (DEMO) { msg = "Demo mode: saved in this browser only."; act = "How to sync"; bannerFn = () => toast("Add your Supabase keys in config.js (README Step 5)."); }
  else if (old.length) { msg = `${old.length} unfinished ${old.length === 1 ? "task" : "tasks"} from earlier days.`; act = "Bring to today"; bannerFn = bringUnfinished; }
  $("#banner").hidden = bannerOff || !msg; $("#bannerText").textContent = msg; $("#bannerAct").textContent = act;
}

// ---------- shared row ----------
const catHTML = (c) => (c ? `<span class="cat c-${c}"><i></i>${CAT[c]}</span>` : `<span class="muted">–</span>`);
function taskRow(t) {
  const od = !t.done && t.day === today() && t.due_time && t.due_time < nowHM();
  const r = t.series_id ? routines.get(t.series_id) : null;
  const mm = [t.category && catHTML(t.category), t.due_time && `<span class="tm${od ? " od" : ""}">${od ? "Overdue · " : ""}${fmtTime(t.due_time)}</span>`, t.estimate_min && `<span>${fmtEst(t.estimate_min)}</span>`, t.series_id && `<span>↻ ${r ? (r.repeat === "weekly" ? "Weekly" : REP[r.repeat]) : "Repeats"}</span>`].filter(Boolean).join("");
  return `<li class="task p${t.priority}${t.done ? " done" : ""}" data-id="${esc(t.id)}">
<div class="swbg"><span>${t.done ? "Undo" : "Done"}</span><span>Delete</span></div>
<div class="row"><button class="chk" type="button" aria-pressed="${t.done}" aria-label="${t.done ? "Mark not done" : "Mark done"}: ${esc(t.title)}"><i></i></button>
<div class="bd" tabindex="0" role="button" aria-label="Edit ${esc(t.title)}"><div class="ttl"><span>${esc(t.title)}</span>${t.series_id ? '<span class="rep" title="Repeating task">↻</span>' : ""}</div>${t.description ? `<p class="desc">${esc(t.description)}</p>` : ""}${mm ? `<div class="mob-meta">${mm}</div>` : ""}</div>
<span class="cell c-cat">${catHTML(t.category)}</span><span class="cell c-pri"><span class="pri p${t.priority}">${PRI[t.priority].toUpperCase()}</span></span><span class="cell c-tm tm${od ? " od" : ""}">${t.due_time ? fmtTime(t.due_time) : '<span class="muted">–</span>'}</span><span class="cell c-est">${t.estimate_min ? fmtEst(t.estimate_min) : '<span class="muted">–</span>'}</span></div></li>`;
}
function stepperHTML(order, curId, withEnd = true) { // used by journey mode
  if (!order.length) return `<li class="stepper-empty">No stops yet.</li>`;
  const all = order.every((t) => t.done);
  return order.map((t, i) => {
    const cls = t.done ? "done" : t.id === curId ? "cur" : "";
    return `<li class="st ${cls} ${PCL[t.priority]}" data-id="${esc(t.id)}" title="${esc(t.title)}"><span class="node">${t.done ? "✓" : pad(i + 1)}</span><span class="lab">${esc(short(t.title, 26))}</span></li>`;
  }).join("") + (withEnd ? `<li class="st end ${all ? "cur" : ""}"><span class="node">${all ? "★" : "◎"}</span><span class="lab">Delivered</span></li>` : "");
}

// ---------- overview ----------
function renderOverview(skipList) {
  const s = dayStats(sel), td = today(), order = routeOrder(sel), next = order.find((t) => !t.done);
  $("#ovTitle").textContent = fmt(sel, { weekday: "long", day: "numeric", month: "long" });
  $("#ovCode").textContent = dayCode(sel);
  const behind = sel === td && s.a.some((t) => !t.done && t.due_time && t.due_time < nowHM());
  const status = !s.n ? ["Empty", "warn"] : !s.left ? ["Delivered", "ok"] : behind ? ["Behind schedule", "warn"] : [s.dn ? "In progress" : "Not started", s.dn ? "ok" : ""];
  const st = streak();
  const card = (ic, label, val, cls = "") => `<div class="stat"><span class="ico ${cls}">${icon(ic)}</span><div><small>${label}</small><b>${val}</b></div></div>`;
  $("#stats").innerHTML = [
    card("status", "Status", status[0], status[1]),
    card("check", "Tasks left", s.n ? `${s.left} of ${s.n} <span class="muted">(${s.pct}%)</span>` : "No tasks"),
    card("bolt", "XP today", `${dayXp(sel)} XP`),
    card("flame", "Streak", `${st} ${st === 1 ? "day" : "days"}`),
    card("clock", "Planned", s.planned ? `${fmtEst(s.planned)} <span class="muted">· ${fmtEst(s.estLeft) || "0m"} left</span>` : "Not set"),
    card("flag", "Next up", next ? esc(next.title) : s.n ? "All done" : "Nothing yet"),
  ].join("");
  const cnt = (p) => s.a.filter((t) => !t.done && t.priority === p).length;
  $("#nextCard").innerHTML = next
    ? `<div class="nc-top"><span class="nc-ic">▶</span><b>${esc(next.title)}</b></div><p>${[next.due_time && fmtTime(next.due_time), PRI[next.priority] + " priority", next.category && CAT[next.category]].filter(Boolean).join(" · ")}</p><div class="nc-meta"><span>HIGH <b>${cnt(1)}</b></span><span>MED <b>${cnt(2)}</b></span><span>LOW <b>${cnt(3)}</b></span><span>LEFT <b>${s.pct ?? 0}%</b></span></div>`
    : `<div class="nc-top"><span class="nc-ic">✓</span><b>${s.n ? "Dose complete" : "No tasks yet"}</b></div><p>${s.n ? `All ${s.n} tasks done.` : "Log a task to start the day."}</p>`;
  globe?.setNodes(order.map((t, i) => ({ id: t.id, title: t.title, done: t.done, p: t.priority, next: t.id === next?.id, i, n: order.length })), dayCode(sel));
  renderUsage(); renderActions();
  if (!skipList) {
    const up = byPriority(s.a.filter((t) => !t.done)).slice(0, 6);
    $("#ovList").innerHTML = up.length ? up.map(taskRow).join("") : `<li class="empty"><b>${s.n ? "Everything is done" : "Nothing planned"}</b><span class="muted">${s.n ? "Plan the next day from the Week page." : "Press N or the + button to log a task."}</span></li>`;
  }
}
function renderUsage() {
  const td = today(), days = Array.from({ length: rangeDays }, (_, i) => addDays(td, i - rangeDays + 1));
  const rows = days.map((d) => {
    const a = dayTasks(d), dn = a.filter((t) => t.done);
    return { d, done: dn.length, miss: d < td ? a.length - dn.length : 0, left: d >= td ? a.length - dn.length : 0, xp: dayXp(d), hi: dn.filter((t) => t.priority === 1).length, focus: dn.reduce((s, t) => s + (t.estimate_min || 0), 0) };
  });
  const tot = rows.reduce((s, r) => s + r.done, 0), all = rows.reduce((s, r) => s + r.done + r.miss + r.left, 0);
  $("#usageTotal").textContent = tot; $("#usageRate").textContent = all ? Math.round((tot / all) * 100) + "%" : "–";
  const L = (c, t) => `<span><i style="background:var(${c})"></i>${t}</span>`;
  const mk = (label, total, legend, parts) => {
    const vals = rows.map(parts), max = Math.max(1, ...vals.map((v) => v.reduce((s, p) => s + p[1], 0)));
    return `<div class="card ucard"><div class="ucard-h"><div><small>${label}</small><b>${total}</b></div><div class="legend">${legend}</div></div><div class="bars">${vals.map((v, i) => `<div class="${rows[i].d === td ? "t" : ""}" title="${esc(fmt(rows[i].d, { weekday: "short", day: "numeric", month: "short" }))}: ${v.map((p) => `${p[1]} ${p[2]}`).join(", ")}">${v.map((p) => (p[1] ? `<i class="${p[0]}" style="height:${(p[1] / max) * 100}%"></i>` : "")).join("")}</div>`).join("")}</div><div class="ucard-f"><span>${esc(fmt(days[0], { day: "numeric", month: "short" }))}</span><span>${esc(fmt(td, { day: "numeric", month: "short" }))}</span></div></div>`;
  };
  $("#usage").innerHTML = [
    mk("Tasks", tot, L("--brand", "done") + L("--red", "missed"), (r) => [["b-done", r.done, "done"], ["b-miss", r.miss, "missed"], ["b-left", r.left, "open"]]),
    mk("XP", rows.reduce((s, r) => s + r.xp, 0), L("--brand", "earned"), (r) => [["b-done", r.xp, "XP"]]),
    mk("High priority", rows.reduce((s, r) => s + r.hi, 0), L("--brand", "done"), (r) => [["b-done", r.hi, "done"]]),
    mk("Focus time", fmtEst(rows.reduce((s, r) => s + r.focus, 0)) || "0m", L("--c-work", "estimated"), (r) => [["b-val", r.focus, "min"]]),
  ].join("");
}
function renderActions() {
  const old = unfinishedEarlier().length, s = dayStats(sel);
  const A = [["plus", "Log task", "Press N", "log"], ["play", "Start journey", s.left ? `${s.left} ${s.left === 1 ? "stop" : "stops"} left` : s.n ? "Replay the day" : "No tasks yet", "journey", !s.n], ["refill", "Bring unfinished", old ? `${old} from earlier` : "All clear", "refill", !old], ["routines", "New routine", "Repeat a task", "routine"], ["copy", "Copy summary", "Paste anywhere", "copy"],
    DEMO && !tasks.size ? ["spark", "Sample day", "Try the app", "sample"] : ["week", "Plan the week", "Open Week", "week"]];
  $("#actions").innerHTML = A.map(([ic, b, sm, act, dis]) => `<button type="button" class="act" data-act="${act}"${dis ? " disabled" : ""}>${icon(ic)}<b>${b}</b><small>${esc(sm)}</small></button>`).join("");
}

// ---------- tasks ----------
function filtered() {
  const q = $("#tkSearch").value.trim().toLowerCase(), st = $("#fStatus").value, c = $("#fCatSel").value, p = $("#fPriSel").value;
  return dayTasks(sel).filter((t) => (!q || (t.title + " " + t.description).toLowerCase().includes(q)) && (!st || (st === "done") === t.done) && (!c || t.category === c) && (!p || t.priority === +p));
}
function renderTasks() {
  const all = dayTasks(sel), a = filtered(), todo = byPriority(a.filter((t) => !t.done)), done = a.filter((t) => t.done).sort((x, y) => (y.done_at || "").localeCompare(x.done_at || ""));
  $("#tkTitle").textContent = sel === today() ? "Today's tasks" : fmt(sel, { weekday: "long", day: "numeric", month: "short" });
  $("#tkSub").textContent = `${dayCode(sel)} · ${fmt(sel, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}`;
  $("#todo").innerHTML = todo.map(taskRow).join("") + (done.length ? `<li class="sep-row">Done (${done.length})</li>` + done.map(taskRow).join("") : "");
  $("#empty").hidden = a.length > 0;
  $("#empty").querySelector("b").textContent = all.length ? "No tasks match these filters" : "No tasks for this day";
  $("#sample").hidden = !DEMO || tasks.size > 0;
  renderTaskFoot();
}
function renderTaskFoot() {
  const s = dayStats(sel), old = sel === today() ? unfinishedEarlier() : [];
  $("#tkFoot").textContent = s.n ? `${s.n} ${s.n === 1 ? "task" : "tasks"} · ${s.dn} done · ${s.pct}% left${s.planned ? ` · ${fmtEst(s.planned)} planned, ${fmtEst(s.estLeft) || "0m"} left` : ""}` : "0 tasks";
  const r = $("#refill"); r.hidden = !old.length; r.textContent = `Bring ${old.length} unfinished to today`;
}

// ---------- week ----------
function weekStartOf(k) { const off = (parse(k).getDay() - settings.weekStart + 7) % 7; return addDays(k, -off); }
function renderWeekPage() {
  const start = weekStartOf(weekAnchor || sel), end = addDays(start, 6), td = today();
  $("#wkTitle").textContent = `Week of ${fmt(start, { day: "numeric", month: "long" })}`;
  $("#wkSub").textContent = `${fmt(start, { day: "numeric", month: "short" })} to ${fmt(end, { day: "numeric", month: "short", year: "numeric" })}`;
  let h = "";
  for (let i = 0; i < 7; i++) {
    const k = addDays(start, i), a = byPriority(dayTasks(k)).sort((x, y) => x.done - y.done), d = a.filter((t) => t.done).length, p = a.reduce((s, t) => s + (t.estimate_min || 0), 0);
    h += `<div class="card wcol${k === td ? " today" : ""}${k === sel ? " sel" : ""}">
<button type="button" class="wcol-h" data-day="${k}" aria-label="Open ${esc(fmt(k, { weekday: "long", day: "numeric", month: "long" }))}"><div><small>${esc(fmt(k, { weekday: "short" }))}${k === td ? " · today" : ""}</small><b>${parse(k).getDate()}</b></div><code class="muted">${a.length ? `${d}/${a.length}` : ""}</code></button>
<div class="wbar"><i style="width:${a.length ? (d / a.length) * 100 : 0}%"></i></div>
<ul class="wlist">${a.length ? a.map((t) => `<li><button type="button" class="wtask p${t.priority}${t.done ? " done" : ""}" data-id="${esc(t.id)}"><i></i><span>${t.due_time ? `<span class="wt">${fmtTime(t.due_time)}</span>` : ""}${esc(t.title)}</span></button></li>`).join("") : `<li class="wempty">No tasks</li>`}</ul>
${p ? `<div class="wfoot">${fmtEst(p)} planned</div>` : ""}</div>`;
  }
  $("#weekGrid").innerHTML = h;
}

// ---------- routines ----------
function nextOccur(r) {
  const base = today() > r.start_day ? today() : r.start_day;
  for (let i = 0; i < 14; i++) { const d = addDays(base, i), wd = parse(d).getDay(); if (r.repeat === "daily" || (r.repeat === "weekdays" && wd >= 1 && wd <= 5) || (r.repeat === "weekly" && wd === r.weekday)) return d; }
  return null;
}
function renderRoutines() {
  const rs = [...routines.values()].sort((a, b) => b.active - a.active || a.title.localeCompare(b.title));
  $("#rtList").innerHTML = rs.length
    ? `<div class="rt-row h"><span>Title</span><span>Repeats</span><span>Time</span><span>Category</span><span>Status</span><span></span></div>` + rs.map((r) => {
        const nx = r.active ? nextOccur(r) : null;
        return `<div class="rt-row${r.active ? "" : " off"}"><span class="t">${esc(r.title)}</span><span>${esc(repText(r))}${nx ? ` <span class="muted">· next ${esc(fmt(nx, { weekday: "short", day: "numeric" }))}</span>` : ""}</span><span class="tm">${r.due_time ? fmtTime(r.due_time) : "–"}</span><span>${catHTML(r.category)}</span><span>${r.active ? '<span class="badge badge-brand">ACTIVE</span>' : '<span class="badge">STOPPED</span>'}</span><span>${r.active ? `<button type="button" class="btn btn-ghost xs" data-stop="${esc(r.id)}">Stop repeating</button>` : ""}</span></div>`;
      }).join("")
    : `<div class="empty"><b>No routines yet</b><span class="muted">Log a task and pick Repeat, or press New routine.</span></div>`;
}

// ---------- insights ----------
function renderInsights() {
  const td = today(), from = addDays(td, -29);
  const inR = [...tasks.values()].filter((t) => t.day >= from && t.day <= td);
  const done = inR.filter((t) => t.done).length, rate = inR.length ? Math.round((done / inR.length) * 100) : 0;
  const activeDays = new Set(inR.map((t) => t.day)).size;
  const allDays = [...new Set([...tasks.values()].map((t) => t.day))].filter((d) => d <= td).sort();
  let best = 0, cur = 0, prev = null;
  for (const d of allDays) { if (complete(d)) { cur = prev && addDays(prev, 1) === d && complete(prev) ? cur + 1 : 1; best = Math.max(best, cur); } else cur = 0; prev = d; }
  const xp = totalXp(), lv = levelOf(xp), into = xp % PER_LVL, st = streak();
  const by = (key, vals, label, cls) => vals.map((v) => { const a = inR.filter((t) => t[key] === v), d = a.filter((t) => t.done).length; return `<div class="hbar ${cls ? cls(v) : ""}"><span>${label(v)}</span><span class="tr"><i style="width:${a.length ? (d / a.length) * 100 : 0}%"></i></span><code>${d}/${a.length}</code></div>`; }).join("");
  const a = dayTasks(td), n = a.length, hiT = a.filter((t) => t.priority === 1), hiD = hiT.filter((t) => t.done).length;
  let m, dots = [];
  if (!n) m = "Add your first task for today.";
  else if (complete(td)) { m = "Mission complete. Today's dose is delivered."; dots = a.map(() => true); }
  else if (hiT.length && hiD < hiT.length) { m = `Clear every High task today (${hiD} of ${hiT.length}).`; dots = hiT.map((t) => t.done); }
  else { const dn = a.filter((t) => t.done).length; m = `Finish the whole dose for a +${BONUS} XP bonus (${dn} of ${n}).`; dots = a.map((t) => t.done).sort((x, y) => y - x); }
  $("#insights").innerHTML = `
<div class="card kpi"><small>Completion</small><b>${rate}%</b><p>${done} of ${inR.length} tasks done</p></div>
<div class="card kpi"><small>Current streak</small><b>${st}</b><p>Best: ${best} ${best === 1 ? "day" : "days"} in a row</p></div>
<div class="card kpi"><small>Active days</small><b>${activeDays}</b><p>Days with at least one task</p></div>
<div class="card kpi wide"><small>By category</small>${by("category", Object.keys(CAT), (v) => CAT[v], (v) => "c-" + v)}${inR.some((t) => !t.category) ? by("category", [null], () => "None") : ""}</div>
<div class="card kpi"><small>By priority</small>${by("priority", [1, 2, 3], (v) => PRI[v])}</div>
<div class="card kpi"><small>Level</small><b>LVL ${lv}</b><p>${xp} XP total, ${PER_LVL - into} XP to LVL ${lv + 1}</p><div class="xpbar"><i style="width:${(into / PER_LVL) * 100}%"></i></div></div>
<div class="card kpi wide"><small>Today's mission</small><p style="font-size:14px;color:var(--text);margin-top:6px">${esc(m)}</p><ol class="m-dots">${dots.slice(0, 12).map((on, i) => `<li class="${on ? "on" : ""}">${i + 1}</li>`).join("")}</ol></div>`;
}

// ---------- settings ----------
function renderSettings() {
  $("#sPri").value = String(settings.defPri); $("#sCat").value = settings.defCat || ""; $("#sWeek").value = String(settings.weekStart);
  $("#sVib").checked = !!settings.vibrate; $("#sTheme").value = settings.theme; $("#sDensity").value = settings.density;
  $("#clearRow").hidden = !DEMO; $("#signOut2").closest(".frow2").hidden = DEMO;
}

// ---------- helpers used by actions ----------
function focusTask(id) {
  const t = tasks.get(id); if (!t) return;
  sel = t.day;
  if (page !== "tasks") location.hash = "#tasks"; else render();
  setTimeout(() => {
    const li = document.querySelector(`#todo .task[data-id="${id}"]`); if (!li) return;
    li.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
    li.classList.add("flash"); setTimeout(() => li.classList.remove("flash"), 1500);
  }, 90);
}
function summaryText(k) {
  const a = byPriority(dayTasks(k)), s = dayStats(k);
  const lines = a.map((t) => `${t.done ? "[x]" : "[ ]"} ${t.title}${t.due_time ? ` (${fmtTime(t.due_time)})` : ""}${t.priority === 1 ? "  !high" : ""}`);
  return `${dayCode(k)}, ${fmt(k, { weekday: "long", day: "numeric", month: "long" })}\n${s.dn}/${s.n} done${s.planned ? `, ${fmtEst(s.planned)} planned` : ""}\n\n${lines.join("\n") || "No tasks."}`;
}
async function copySummary() {
  try { await navigator.clipboard.writeText(summaryText(sel)); toast("Summary copied"); }
  catch (e) { toast("Your browser blocked the clipboard here."); }
}
function bringUnfinished() {
  const td = today(), old = unfinishedEarlier(); if (!old.length) return;
  old.forEach((t) => patch(t.id, { day: td })); sel = td; render();
  toast(`Moved ${old.length} to today`);
}
function loadSample() {
  const k = sel, now = Date.now(), iso = (m) => new Date(now - m * 60000).toISOString();
  [["Fix the putaway rule bug", "Bin capacity check fails for mixed SKUs. Reproduce on staging first.", 1, false, "work", 120, "11:00"],
   ["Prepare sprint demo", "Five slides, one live walkthrough, ten minutes.", 1, false, "work", 60, "15:30"],
   ["Review two open pull requests", "", 2, true, "work", 45],
   ["30 quant questions", "Time and work, percentages.", 2, false, "study", 60],
   ["Reply to pending emails", "", 2, false, "work", 30],
   ["Pay electricity bill", "", 3, true, "personal", 15],
   ["Evening walk", "", 3, false, "health", 30, "19:00"]].forEach(([t, d, p, dn, c, e, tm], i) =>
    addTask(t, d, p, k, { created_at: iso(90 - i), done: !!dn, done_at: dn ? iso(30 - i) : null, category: c, estimate_min: e, due_time: tm || null }));
  render(); toast("Sample day loaded. Try Start journey.");
}
function exportJSON() {
  const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(), tasks: [...tasks.values()], routines: [...routines.values()] }, null, 2)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `dose-export-${today()}.json`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  toast("Export downloaded");
}

// ---------- command palette (Ctrl+K) ----------
let cmdItems = [], cmdIdx = 0;
function openCmd() { $("#cmdQ").value = ""; buildCmd(); $("#cmdk").showModal(); setTimeout(() => $("#cmdQ").focus(), 20); }
function buildCmd() {
  const q = $("#cmdQ").value.trim().toLowerCase();
  const acts = [["Log a new task", "N", () => openLog()], ["Start journey", "J", () => (dayTasks(sel).length ? openJourney() : toast("Add a task to this day first."))], ["Go to today", "T", () => go(today())],
    ["Overview", "", () => (location.hash = "#overview")], ["Tasks", "", () => (location.hash = "#tasks")], ["Week", "", () => (location.hash = "#week")], ["Routines", "", () => (location.hash = "#routines")], ["Insights", "", () => (location.hash = "#insights")], ["Settings", "", () => (location.hash = "#settings")],
    ["Copy day summary", "", copySummary], ["Open help", "?", () => (location.hash = "#help")], ["Switch theme", "", () => { settings.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; saveSettings(); applyTheme(); }]]
    .filter((a) => !q || a[0].toLowerCase().includes(q));
  const tk = q ? [...tasks.values()].filter((t) => (t.title + " " + t.description).toLowerCase().includes(q)).sort((a, b) => b.day.localeCompare(a.day)).slice(0, 12) : byPriority(dayTasks(sel).filter((t) => !t.done)).slice(0, 6);
  cmdItems = [...tk.map((t) => ({ label: t.title, hint: `${dayCode(t.day)}${t.due_time ? " · " + fmtTime(t.due_time) : ""}`, done: t.done, run: () => openLog({ task: t }) })), ...acts.map((a) => ({ label: a[0], hint: a[1], run: a[2] }))];
  cmdIdx = 0;
  const it = (x, i) => `<li class="it${i === cmdIdx ? " on" : ""}${x.done ? " done" : ""}" role="option" data-i="${i}"><span>${esc(x.label)}</span><small>${esc(x.hint || "")}</small></li>`;
  const nT = tk.length;
  $("#cmdList").innerHTML = ((nT ? `<li class="grp">${q ? "Tasks" : "Up next"}</li>` + cmdItems.slice(0, nT).map(it).join("") : "") + (cmdItems.length > nT ? `<li class="grp">Actions</li>` + cmdItems.slice(nT).map((x, j) => it(x, j + nT)).join("") : "")) || `<li class="none">No matches</li>`;
}
function cmdMove(d) {
  if (!cmdItems.length) return;
  cmdIdx = (cmdIdx + d + cmdItems.length) % cmdItems.length;
  document.querySelectorAll("#cmdList .it").forEach((e) => e.classList.toggle("on", +e.dataset.i === cmdIdx));
  document.querySelector(`#cmdList .it[data-i="${cmdIdx}"]`)?.scrollIntoView({ block: "nearest" });
}
function cmdRun(i) { const x = cmdItems[i]; if (!x) return; $("#cmdk").close(); x.run(); }
$("#cmdQ").addEventListener("input", buildCmd);
$("#cmdQ").addEventListener("keydown", (e) => { if (e.key === "ArrowDown") { e.preventDefault(); cmdMove(1); } else if (e.key === "ArrowUp") { e.preventDefault(); cmdMove(-1); } else if (e.key === "Enter") { e.preventDefault(); cmdRun(cmdIdx); } });
$("#cmdList").addEventListener("click", (e) => { const li = e.target.closest(".it"); if (li) cmdRun(+li.dataset.i); });
$("#cmdk").addEventListener("click", (e) => { if (e.target === $("#cmdk")) $("#cmdk").close(); });

// ---------- toast ----------
let undoFn = null, toastTimer = 0;
function toast(msg, { undo = null, xp = null } = {}) {
  undoFn = undo; $("#toastT").textContent = msg;
  $("#toastU").hidden = !undo; $("#toastXp").hidden = !xp; if (xp) $("#toastXp").textContent = xp;
  $("#toast").classList.add("on");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $("#toast").classList.remove("on"); undoFn = null; }, undo ? 5000 : 2800);
}
$("#toastU").addEventListener("click", () => { const f = undoFn; undoFn = null; $("#toast").classList.remove("on"); f && f(); });
// ======================================================================
// GLOBE — wireframe sphere, tasks as labelled cubes (canvas 2D, no library)
// ======================================================================
function makeGlobe(canvas, { onPick = null, labels = true } = {}) {
  const ctx = canvas.getContext("2d");
  if (!ctx.roundRect) ctx.roundRect = function (x, y, w, h) { this.rect(x, y, w, h); };
  let W = 0, H = 0, R = 0, cx = 0, cy = 0, dpr = 1;
  let rotY = 0.6, rotX = -0.32, vel = 0, drag = null, raf = 0, last = 0, visible = true;
  let nodes = [], code = "", hits = [];
  const BASE = 0.00018; // rad per ms
  const dots = Array.from({ length: 460 }, (_, i) => { const y = 1 - (2 * (i + 0.5)) / 460, r = Math.sqrt(1 - y * y), th = i * 2.39996; return [Math.cos(th) * r, y, Math.sin(th) * r]; });
  function size() {
    const b = canvas.getBoundingClientRect(); dpr = Math.min(2, devicePixelRatio || 1);
    W = b.width; H = b.height; canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); R = Math.min(W, H) * 0.36; cx = W / 2; cy = H / 2;
  }
  function proj(x, y, z) {
    const cY = Math.cos(rotY), sY = Math.sin(rotY), cX = Math.cos(rotX), sX = Math.sin(rotX);
    const x1 = x * cY + z * sY, z1 = -x * sY + z * cY;
    const y2 = y * cX - z1 * sX, z2 = y * sX + z1 * cX;
    return { x: cx + x1 * R, y: cy + y2 * R, z: z2 };
  }
  const sph = (lat, lon) => [Math.cos(lat) * Math.sin(lon), -Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
  function cube(x, y, s, face, top, side, stroke) {
    const d = s * 0.38;
    ctx.beginPath(); ctx.moveTo(x - s / 2, y - s / 2); ctx.lineTo(x - s / 2 + d, y - s / 2 - d); ctx.lineTo(x + s / 2 + d, y - s / 2 - d); ctx.lineTo(x + s / 2, y - s / 2); ctx.closePath();
    ctx.fillStyle = top; ctx.fill(); if (stroke) { ctx.strokeStyle = stroke; ctx.stroke(); }
    ctx.beginPath(); ctx.moveTo(x + s / 2, y - s / 2); ctx.lineTo(x + s / 2 + d, y - s / 2 - d); ctx.lineTo(x + s / 2 + d, y + s / 2 - d); ctx.lineTo(x + s / 2, y + s / 2); ctx.closePath();
    ctx.fillStyle = side; ctx.fill(); if (stroke) ctx.stroke();
    ctx.fillStyle = face; ctx.fillRect(x - s / 2, y - s / 2, s, s); if (stroke) ctx.strokeRect(x - s / 2, y - s / 2, s, s);
  }
  function pill(x, y, text, dot) {
    ctx.font = "600 12px 'JetBrains Mono', ui-monospace, monospace";
    const w = ctx.measureText(text).width + (dot ? 34 : 22), h = 28;
    x = Math.max(4, Math.min(W - w - 4, x)); y = Math.max(4, Math.min(H - h - 4, y));
    ctx.beginPath(); ctx.roundRect(x, y, w, h, 14); ctx.fillStyle = "rgba(0,24,36,.92)"; ctx.fill();
    ctx.strokeStyle = "rgba(132,192,60,.75)"; ctx.lineWidth = 1; ctx.stroke();
    if (dot) { ctx.beginPath(); ctx.arc(x + 15, y + h / 2, 4.5, 0, 7); ctx.fillStyle = "#84c03c"; ctx.fill(); }
    ctx.fillStyle = "#fff"; ctx.textBaseline = "middle"; ctx.fillText(text, x + (dot ? 26 : 11), y + h / 2 + 0.5);
    return { x, y, w, h };
  }
  function draw() {
    ctx.clearRect(0, 0, W, H);
    const g = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.5);
    g.addColorStop(0, "rgba(42,138,143,.22)"); g.addColorStop(0.65, "rgba(42,138,143,.06)"); g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    // wireframe
    const front = new Path2D(), back = new Path2D();
    const seg = (pts) => { for (let i = 1; i < pts.length; i++) { const a = pts[i - 1], b = pts[i], p = (a.z + b.z) / 2 > 0 ? front : back; p.moveTo(a.x, a.y); p.lineTo(b.x, b.y); } };
    for (let la = -67.5; la <= 67.5; la += 22.5) { const pts = []; for (let k = 0; k <= 64; k++) pts.push(proj(...sph((la * Math.PI) / 180, (k / 64) * Math.PI * 2))); seg(pts); }
    for (let lo = 0; lo < 180; lo += 22.5) { const pts = []; for (let k = 0; k <= 64; k++) { const t = (k / 64) * Math.PI * 2; pts.push(proj(Math.sin(t) * Math.sin((lo * Math.PI) / 180), Math.cos(t), Math.sin(t) * Math.cos((lo * Math.PI) / 180))); } seg(pts); }
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(132,192,60,.08)"; ctx.stroke(back);
    ctx.strokeStyle = "rgba(132,192,60,.3)"; ctx.stroke(front);
    // dotted surface
    for (const d of dots) { const p = proj(d[0], d[1], d[2]); if (p.z <= 0) continue; ctx.fillStyle = `rgba(190,235,140,${0.12 + p.z * 0.4})`; ctx.fillRect(p.x - 0.8, p.y - 0.8, 1.6, 1.6); }
    // rim
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.strokeStyle = "rgba(132,192,60,.22)"; ctx.stroke();
    // task cubes
    hits = [];
    const pts = nodes.map((nd) => ({ nd, p: proj(...nd.v) })).sort((a, b) => a.p.z - b.p.z);
    let nextPt = null;
    for (const { nd, p } of pts) {
      const fr = p.z > 0, k = 0.72 + 0.28 * Math.max(0, p.z), s = (nd.p === 1 ? 14 : nd.p === 2 ? 12 : 10) * k * (R / 200 + 0.4);
      ctx.globalAlpha = fr ? 1 : 0.28;
      if (nd.done) cube(p.x, p.y, s, "#84c03c", "#b9e483", "#5d9124");
      else if (nd.p === 1) { ctx.shadowColor = "rgba(132,192,60,.9)"; ctx.shadowBlur = 14; cube(p.x, p.y, s, "#06303c", "#0d4555", "#04222b", "#84c03c"); ctx.shadowBlur = 0; }
      else if (nd.p === 2) cube(p.x, p.y, s, "#2a8a8f", "#67c1c2", "#1a6266");
      else cube(p.x, p.y, s, "#3d5f68", "#6e8f96", "#2c464d");
      if (labels && fr && p.z > 0.12 && nd.title) {
        ctx.font = "500 11px 'JetBrains Mono', ui-monospace, monospace"; ctx.textBaseline = "middle";
        ctx.fillStyle = nd.done ? "rgba(185,228,131,.95)" : `rgba(255,255,255,${0.45 + p.z * 0.5})`;
        const tx = short(nd.title, 24), right = p.x < cx + R * 0.45;
        ctx.textAlign = right ? "left" : "right"; ctx.fillText(tx, p.x + (right ? s + 4 : -s - 2), p.y - 1); ctx.textAlign = "left";
      }
      ctx.globalAlpha = 1;
      if (fr) hits.push({ id: nd.id, x: p.x, y: p.y, r: Math.max(16, s) });
      if (nd.next) nextPt = p;
    }
    if (nextPt && labels) {
      const tx = nextPt.x + (nextPt.x < cx ? 48 : -48), ty = nextPt.y - 58;
      ctx.beginPath(); ctx.arc(nextPt.x, nextPt.y, 16 + 5 * Math.sin(performance.now() / 300), 0, 7); ctx.strokeStyle = "rgba(132,192,60,.6)"; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(nextPt.x, nextPt.y); ctx.lineTo(tx, ty + 14); ctx.strokeStyle = "rgba(255,255,255,.85)"; ctx.lineWidth = 1.4; ctx.stroke(); ctx.lineWidth = 1;
      pill(nextPt.x < cx ? tx : tx - 130, ty, `${code} · NEXT`, true);
    }
  }
  function loop(t) {
    const dt = Math.min(50, t - (last || t)); last = t;
    if (!drag) { rotY += (BASE + vel) * dt; vel *= 0.95; }
    draw();
    raf = visible && !reduced ? requestAnimationFrame(loop) : 0;
  }
  function start() { if (!raf && !reduced) { last = 0; raf = requestAnimationFrame(loop); } else if (reduced) draw(); }
  canvas.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now() }; try { canvas.setPointerCapture(e.pointerId); } catch (_) {} });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y, now = performance.now();
    rotY += dx * 0.008; rotX = Math.max(-1.1, Math.min(1.1, rotX + dy * 0.004));
    vel = (dx * 0.008) / Math.max(8, now - drag.t) * 0.6; drag.x = e.clientX; drag.y = e.clientY; drag.t = now;
    if (reduced) draw();
  });
  const up = (e) => {
    if (!drag) return;
    const moved = Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy); drag = null;
    if (moved < 6 && onPick) {
      const b = canvas.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
      let best = null, bd = 1e9; for (const h of hits) { const d = Math.hypot(h.x - x, h.y - y); if (d < h.r + 8 && d < bd) { best = h; bd = d; } }
      if (best) onPick(best.id);
    }
  };
  canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", () => (drag = null));
  new ResizeObserver(() => { size(); draw(); }).observe(canvas);
  new IntersectionObserver(([en]) => { visible = en.isIntersecting && !document.hidden; if (visible) start(); }).observe(canvas);
  document.addEventListener("visibilitychange", () => { visible = !document.hidden; if (visible) start(); });
  size(); start();
  return {
    setNodes(list, c) {
      code = c || "";
      nodes = list.map((nd) => {
        const N = Math.max(1, nd.n), lat = Math.asin(1 - (2 * (nd.i + 0.5)) / N) * 0.82, lon = nd.i * 2.39996 + 0.4;
        return { ...nd, v: sph(lat, lon) };
      });
      if (reduced) draw();
    },
  };
}
let globe = null;
// ======================================================================
// JOURNEY — full-screen focus mode: the day as a route, one stop per task
// ======================================================================
const J = { open: false, order: [], cur: null, P: [], at: 0, anim: 0, W: 0, H: 0, mx: 0, my: 0, ang: 0 };
const GAP = 400;
function jStations() { return J.order.map((id) => tasks.get(id)).filter(Boolean); }
function bez(k, t) { // cubic between P[k] and P[k+1]
  const a = J.P[k], b = J.P[k + 1], c1 = { x: a.x + GAP * 0.55, y: a.y }, c2 = { x: b.x - GAP * 0.55, y: b.y }, u = 1 - t;
  return {
    x: u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
    y: u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y,
    dx: 3 * u * u * (c1.x - a.x) + 6 * u * t * (c2.x - c1.x) + 3 * t * t * (b.x - c2.x),
    dy: 3 * u * u * (c1.y - a.y) + 6 * u * t * (c2.y - c1.y) + 3 * t * t * (b.y - c2.y),
  };
}
function pathD(upto) {
  let d = `M${J.P[0].x} ${J.P[0].y}`;
  for (let k = 0; k < Math.min(upto, J.P.length - 1); k++) { const a = J.P[k], b = J.P[k + 1]; d += ` C${a.x + GAP * 0.55} ${a.y} ${b.x - GAP * 0.55} ${b.y} ${b.x} ${b.y}`; }
  return d;
}
function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function buildScene() {
  const st = jStations(), N = st.length;
  J.P = [{ x: -GAP, y: 40 }];
  st.forEach((_, i) => J.P.push({ x: i * GAP, y: (i % 2 ? 190 : 0) + Math.sin(i * 1.7) * 40 }));
  J.P.push({ x: N * GAP, y: (N % 2 ? 190 : 0) + 20 });
  const rand = rng(+sel.replace(/-/g, ""));
  const samples = []; for (let k = 0; k < J.P.length - 1; k++) for (let t = 0; t <= 1; t += 0.08) samples.push(bez(k, t));
  let map = "";
  const C = 150, minX = -GAP - 1100, maxX = N * GAP + 1100, minY = -900, maxY = 1100;
  for (let x = minX; x < maxX; x += C) for (let y = minY; y < maxY; y += C) {
    const mx = x + C / 2, my = y + C / 2;
    if (samples.some((s) => Math.hypot(s.x - mx, s.y - my) < 125)) continue;
    const r = rand();
    if (r < 0.16) { map += `<rect class="park" x="${x + 13}" y="${y + 13}" width="${C - 26}" height="${C - 26}" rx="14"/>`; for (let i = 0; i < 4; i++) map += `<circle class="tree" cx="${x + 30 + rand() * 90}" cy="${y + 30 + rand() * 90}" r="${7 + rand() * 9}"/>`; }
    else if (r < 0.9) {
      const cls = r < 0.4 ? "blk" : r < 0.7 ? "blk b2" : "blk b3", inset = 13 + Math.floor(rand() * 10);
      map += `<rect class="${cls}" x="${x + inset}" y="${y + inset}" width="${C - inset * 2}" height="${C - inset * 2}" rx="10"/>`;
      if (rand() < 0.6) { const w = 30 + rand() * 40; map += `<rect class="roof" x="${mx - w / 2}" y="${my - w / 2}" width="${w}" height="${w}" rx="6"/>`; }
    }
  }
  const d = pathD(J.P.length);
  let stn = "";
  st.forEach((t, i) => {
    const p = J.P[i + 1], label = short(t.title, 24), w = label.length * 7.6 + 30;
    stn += `<g class="stn" data-i="${i}" transform="translate(${p.x} ${p.y})"><circle class="scan" r="70"/><circle class="scan s2" r="70"/><circle class="stn-base" r="30"/><circle class="stn-in" r="22"/><text class="num">${pad(i + 1)}</text>
<g class="stn-tag" transform="translate(${-w / 2} 46)"><rect width="${w}" height="30" rx="15"/><text x="15" y="15">${esc(label)}</text></g></g>`;
  });
  const end = J.P[J.P.length - 1], code = dayCode(sel), tw = code.length * 9.2 + 46;
  $("#cam").innerHTML = `<rect x="${minX}" y="${minY}" width="${maxX - minX}" height="${maxY - minY}" fill="#062530"/>${map}
<path class="road-edge" d="${d}"/><path class="road" d="${d}"/><path class="road-mid" d="${d}"/><path class="trail" id="trail" d=""/>
${stn}<g class="home" transform="translate(${end.x} ${end.y})"><circle class="scan" r="90"/><circle class="scan s2" r="90"/><line x1="0" y1="0" x2="0" y2="-62"/><g transform="translate(0 -84)"><rect x="-70" y="-22" width="140" height="44" rx="22"/><text>DELIVERED</text></g></g>
<g id="marker"><circle class="scan" r="56"/><g id="veh"><rect class="veh-body" x="-32" y="-16" width="64" height="32" rx="8"/><rect class="veh-stripe" x="-26" y="-3" width="34" height="6" rx="3"/><rect class="veh-cab" x="14" y="-16" width="18" height="32" rx="7"/><rect class="veh-glass" x="24" y="-11" width="5" height="22" rx="2"/></g>
<line class="tag-line" x1="0" y1="0" x2="56" y2="-58"/><g transform="translate(56 -78)"><rect class="tag-box" width="${tw}" height="40" rx="20"/><circle class="tag-dot" cx="20" cy="20" r="5"/><text class="tag-txt" x="34" y="20">${code}</text></g></g>`;
  sizeScene();
}
function sizeScene() { const b = $("#scene").getBoundingClientRect(); J.W = b.width; J.H = b.height; $("#scene").setAttribute("viewBox", `0 0 ${J.W} ${J.H}`); camera(); }
function camera() {
  const mob = J.W < 900, z = mob ? 0.72 : 1, fx = mob ? 0.5 : 0.6, fy = mob ? 0.62 : 0.56;
  $("#cam").setAttribute("transform", `translate(${J.W * fx - J.mx * z} ${J.H * fy - J.my * z}) scale(${z})`);
}
function placeMarker(x, y, ang) {
  J.mx = x; J.my = y; J.ang = ang;
  $("#marker")?.setAttribute("transform", `translate(${x} ${y})`);
  $("#veh")?.setAttribute("transform", `rotate(${(ang * 180) / Math.PI})`);
  camera();
}
function idxOf(id) { return id ? J.order.indexOf(id) + 1 : J.P.length - 1; } // P index
function driveTo(target, done) {
  cancelAnimationFrame(J.anim);
  const from = J.at;
  if (target === from || reduced) { const k = Math.max(0, Math.min(J.P.length - 2, target - 1)), p = target === 0 ? bez(0, 0) : bez(k, 1); J.at = target; placeMarker(p.x, p.y, Math.atan2(p.dy, p.dx)); afterArrive(); done && done(); return; }
  const dir = target > from ? 1 : -1, segs = [];
  for (let k = from; k !== target; k += dir) segs.push(dir > 0 ? k : k - 1);
  const per = Math.max(650, 1300 - segs.length * 120), t0 = performance.now(), total = per * segs.length;
  const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  const step = (now) => {
    const g = Math.max(0, Math.min(1, (now - t0) / total)), e = ease(g) * segs.length, i = Math.min(segs.length - 1, Math.floor(e)), f = e - i;
    const k = segs[i], t = dir > 0 ? f : 1 - f, p = bez(k, t);
    placeMarker(p.x, p.y, Math.atan2(p.dy * dir, p.dx * dir));
    if (g < 1) J.anim = requestAnimationFrame(step); else { J.at = target; afterArrive(); done && done(); }
  };
  J.anim = requestAnimationFrame(step);
}
function afterArrive() {
  $("#trail")?.setAttribute("d", pathD(Math.max(0, J.at)));
  jMarks();
}
function jMarks() {
  const st = jStations(), curI = J.cur ? J.order.indexOf(J.cur) : -1;
  document.querySelectorAll(".stn").forEach((g) => {
    const i = +g.dataset.i, t = st[i]; if (!t) return;
    g.classList.toggle("done", t.done); g.classList.toggle("cur", i === curI && !t.done);
    g.querySelector(".num").textContent = t.done ? "✓" : pad(i + 1);
  });
  document.querySelectorAll(".stn .scan").forEach((c) => (c.style.display = c.closest(".stn").classList.contains("cur") ? "" : "none"));
  const n = st.length, dn = st.filter((t) => t.done).length;
  $("#ladder").innerHTML = st.map((t, i) => `<li class="${t.done ? "done" : i === curI ? "cur" : ""}">${esc(short(t.title, 22))}</li>`).join("");
  $("#ladder").style.setProperty("--fill", (n ? (dn / n) * 100 : 0) + "%");
  $("#jSteps").innerHTML = stepperHTML(st, J.cur);
  const cur = $("#jSteps .st.cur"); if (cur) cur.parentElement.scrollLeft = cur.offsetLeft - cur.parentElement.clientWidth / 2 + cur.clientWidth / 2;
  $("#jCode").textContent = dayCode(sel);
  $("#jState").textContent = J.cur ? `Stop ${curI + 1} of ${n}` : "Delivered";
  $("#doneJ").textContent = J.cur ? "✓ Done" : "Finish";
  $("#skipJ").hidden = !J.cur || st.filter((t) => !t.done).length < 2;
}
function jCopy(instant) {
  const st = jStations(), t = J.cur ? tasks.get(J.cur) : null;
  const set = () => {
    if (t) {
      const i = J.order.indexOf(t.id);
      $("#jLabel").textContent = [pad(i + 1), `${PRI[t.priority]} priority`, t.due_time && fmtTime(t.due_time), t.estimate_min && fmtEst(t.estimate_min), t.category && CAT[t.category], `+${XPP[t.priority]} XP`].filter(Boolean).join(" · ");
      $("#jTitle").textContent = /[.!?]$/.test(t.title) ? t.title : t.title + ".";
      $("#jDesc").textContent = t.description || { 1: "Top of today's route. Clear this one first and the rest gets lighter.", 2: "A steady stop on the route. Finish it and keep moving.", 3: "A quick stop. Knock it out and roll on." }[t.priority];
    } else {
      const s = streak();
      $("#jLabel").textContent = `${dayCode(sel)} · complete`;
      $("#jTitle").textContent = "Day delivered.";
      $("#jDesc").textContent = `All ${st.length} stops done. ${dayXp(sel)} XP earned on this route${s > 1 ? `, and a ${s}-day streak` : ""}.`;
    }
    $("#jCopy").classList.remove("out");
  };
  if (instant || reduced) return set();
  $("#jCopy").classList.add("out"); setTimeout(set, 280);
}
let capT = 0;
function caption(msg) { const c = $("#jCaption"); c.textContent = msg; c.classList.add("on"); clearTimeout(capT); capT = setTimeout(() => c.classList.remove("on"), 2600); }
function openJourney(startId) {
  const order = routeOrder(sel); if (!order.length) return;
  J.order = order.map((t) => t.id);
  const first = order.find((t) => !t.done);
  J.cur = startId && tasks.get(startId) && !tasks.get(startId).done ? startId : first?.id || null;
  J.open = true; $("#journey").hidden = false; $("#journey").classList.toggle("complete", !J.cur);
  document.body.classList.add("j-open");
  buildScene();
  J.at = J.cur ? idxOf(J.cur) : J.P.length - 1;
  if (J.cur && !reduced) { // roll in from the previous stop
    J.at = Math.max(0, J.at - 1); const p = bez(J.at === 0 ? 0 : J.at - 1, J.at === 0 ? 0 : 1); placeMarker(p.x, p.y, 0);
    afterArrive(); jCopy(true); setTimeout(() => driveTo(idxOf(J.cur)), 350);
  } else { driveTo(J.at); jCopy(true); }
  caption(J.cur ? `Live route · ${dayCode(sel)} · ${order.filter((t) => !t.done).length} stops left` : "This route is already delivered.");
  setTimeout(() => $("#doneJ").focus({ preventScroll: true }), 60);
}
function closeJourney() {
  if (!J.open) return;
  cancelAnimationFrame(J.anim); J.open = false;
  $("#journey").hidden = true; document.body.classList.remove("j-open");
  holdUntil = 0; render();
}
function nextPending(afterId) {
  const st = jStations(), i = J.order.indexOf(afterId);
  for (let k = 1; k <= st.length; k++) { const t = st[(i + k) % st.length]; if (t && !t.done && t.id !== afterId) return t.id; }
  return null;
}
function jDone() {
  if (!J.cur) return closeJourney();
  const id = J.cur; toggle(id);
  const nxt = nextPending(id);
  jMarks();
  setTimeout(() => {
    J.cur = nxt;
    if (nxt) { caption(`Next stop: ${short(tasks.get(nxt).title, 40)}`); jCopy(); driveTo(idxOf(nxt)); }
    else { $("#journey").classList.add("complete"); caption("All stops done. Dose delivered."); jCopy(); driveTo(J.P.length - 1); }
    jMarks();
  }, reduced ? 0 : 450);
}
function jSkip() {
  if (!J.cur) return;
  const nxt = nextPending(J.cur); if (!nxt) return caption("This is the only stop left.");
  J.cur = nxt; caption(`Skipped ahead to: ${short(tasks.get(nxt).title, 40)}`); jCopy(); jMarks(); driveTo(idxOf(nxt));
}
function jGoto(id) {
  const t = tasks.get(id); if (!t || !J.order.includes(id)) return;
  if (t.done) return caption(`Already done: ${short(t.title, 40)}`);
  if (id === J.cur) return;
  J.cur = id; jCopy(); jMarks(); driveTo(idxOf(id));
}
$("#doneJ").addEventListener("click", jDone);
$("#skipJ").addEventListener("click", jSkip);
$("#closeJ").addEventListener("click", closeJourney);
$("#jSteps").addEventListener("click", (e) => { const s = e.target.closest(".st[data-id]"); if (s) jGoto(s.dataset.id); });
$("#scene").addEventListener("click", (e) => { const g = e.target.closest(".stn"); if (g) jGoto(J.order[+g.dataset.i]); });
new ResizeObserver(() => J.open && sizeScene()).observe($("#scene"));
// ======================================================================
// LOG / EDIT POPUP and ROUTINES (repeating tasks)
// ======================================================================
let editing = null;
const repText = (r) => (r.repeat === "weekly" ? `Every ${fmt(r.start_day, { weekday: "long" })}` : REP[r.repeat]);
function weeklyLabel() { const d = $("#fDay").value; $("#optWeekly").textContent = d ? `Every week on ${fmt(d, { weekday: "long" })}` : "Every week"; }
function openLog({ task = null, title = "", priority = null, day = null } = {}) {
  editing = task; const t = task || {};
  $("#dlgT").textContent = task ? "Edit task" : "New task";
  $("#dlgS").hidden = !task;
  $("#dlgS").textContent = task ? `${dayCode(task.day)}${task.done ? " · done" : ""}` : "";
  $("#fTitle").value = task ? t.title : title; $("#fTitle").classList.remove("bad");
  $("#fDesc").value = t.description || "";
  $("#fDay").value = task ? t.day : day || sel;
  $("#fTime").value = t.due_time || "";
  $("#fPri").value = String(task ? t.priority : priority || settings.defPri || 2);
  $("#fCat").value = task ? t.category || "" : catFilter || settings.defCat || "";
  $("#fEst").value = t.estimate_min && $(`#fEst option[value="${t.estimate_min}"]`) ? String(t.estimate_min) : "";
  const r = task?.series_id ? routines.get(task.series_id) : null, live = !!(r && r.active);
  $("#repPick").hidden = live; $("#repOn").hidden = !live; $("#fRep").value = "";
  if (live) $("#repState").textContent = `↻ ${repText(r)}, since ${fmt(r.start_day, { day: "numeric", month: "short" })}.`;
  weeklyLabel();
  $("#fSave").textContent = task ? "Save" : "Add task";
  paintPri();
  setExtras(!!(task && (t.description || t.due_time || t.category || t.estimate_min || t.series_id)));
  $("#fDel").hidden = !task; $("#fJourney").hidden = !task || task.done; $("#againWrap").hidden = !!task;
  $("#logDlg").showModal();
  setTimeout(() => { const i = $("#fTitle"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 30);
}
$("#fDay").addEventListener("change", weeklyLabel);
// minimal window: priority as three buttons, everything else behind "More options"
function paintPri() { const v = $("#fPri").value; document.querySelectorAll(".segp [data-p]").forEach((b) => b.setAttribute("aria-checked", b.dataset.p === v)); }
document.querySelector(".segp").addEventListener("click", (e) => { const b = e.target.closest("[data-p]"); if (!b) return; $("#fPri").value = b.dataset.p; paintPri(); });
function setExtras(open) { $("#logDlg").classList.toggle("mini", !open); $("#moreOpts").setAttribute("aria-expanded", open); $("#moreOpts").firstChild.textContent = open ? "Fewer options " : "More options "; $("#moreOpts").lastElementChild.textContent = open ? "▴" : "▾"; }
$("#moreOpts").addEventListener("click", () => setExtras($("#logDlg").classList.contains("mini")));
$("#fTitle").addEventListener("input", (e) => { const m = e.target.value.match(/!([123hml])\s*$/i); if (m) { $("#fPri").value = String({ 1: 1, 2: 2, 3: 3, h: 1, m: 2, l: 3 }[m[1].toLowerCase()]); paintPri(); } });
$("#fTitle").addEventListener("input", () => $("#fTitle").classList.remove("bad"));
$("#fCancel").addEventListener("click", () => $("#logDlg").close());
$("#logDlg").addEventListener("click", (e) => { if (e.target === $("#logDlg")) $("#logDlg").close(); });
$("#fDel").addEventListener("click", () => { const id = editing?.id; $("#logDlg").close(); if (id) removeTask(id); });
$("#fJourney").addEventListener("click", () => { const t = editing; $("#logDlg").close(); if (t) { if (t.day !== sel) go(t.day); openJourney(t.id); } });
$("#stopRep").addEventListener("click", async () => { const r = routines.get(editing?.series_id); if (!r) return; await stopRoutine(r); $("#repPick").hidden = false; $("#repOn").hidden = true; });
$("#logForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const raw = $("#fTitle").value.trim();
  if (!raw) { $("#fTitle").classList.add("bad"); $("#fTitle").focus(); return; }
  const [title, priority] = parsePri(raw, +$("#fPri").value);
  const f = { title, description: $("#fDesc").value.trim(), priority, day: $("#fDay").value || sel, due_time: $("#fTime").value || null, category: $("#fCat").value || null, estimate_min: +$("#fEst").value || null };
  const rep = $("#fRep").value;
  if (editing) {
    const t = editing, ch = {};
    for (const k of Object.keys(f)) if ((t[k] ?? null) !== (f[k] ?? null)) ch[k] = f[k];
    if (Object.keys(ch).length) patch(t.id, ch);
    $("#logDlg").close();
    if (rep && !t.series_id) await createRoutine({ ...f, repeat: rep }, t);
    render();
    if (ch.day) toast(`Moved to ${fmt(ch.day, { weekday: "long", day: "numeric", month: "short" })}`);
    else if (Object.keys(ch).length || rep) toast(rep ? `Now repeating: ${REP[rep].toLowerCase()}` : "Changes saved");
    return;
  }
  const again = $("#fAgain").checked;
  $("#fSave").disabled = true;
  if (rep) await createRoutine({ ...f, repeat: rep });
  else addTask(f.title, f.description, f.priority, f.day, { category: f.category, estimate_min: f.estimate_min, due_time: f.due_time });
  $("#fSave").disabled = false;
  render();
  const where = f.day === sel ? dayCode(f.day) : `${dayCode(f.day)} (${fmt(f.day, { weekday: "short", day: "numeric", month: "short" })})`;
  toast(rep ? `Routine set: ${repText({ repeat: rep, start_day: f.day }).toLowerCase()}` : `Logged to ${where}`, { xp: `${PRI[f.priority]} · +${XPP[f.priority]}` });
  if (again) { $("#fTitle").value = ""; $("#fDesc").value = ""; $("#fTime").value = ""; $("#fRep").value = ""; $("#fTitle").focus(); }
  else $("#logDlg").close();
});

async function createRoutine(f, fromTask = null) {
  const r = { id: uuid(), title: f.title, description: f.description, priority: f.priority, category: f.category, estimate_min: f.estimate_min, due_time: f.due_time, repeat: f.repeat, weekday: parse(f.day).getDay(), start_day: f.day, generated_until: fromTask ? f.day : null, active: true };
  if (!DEMO) {
    const { error } = await sb.from("routines").insert(r); // must exist before tasks point at it
    if (error) { console.error(error); toast("Couldn't save the routine. Check your connection."); return null; }
  }
  routines.set(r.id, r);
  if (fromTask) patch(fromTask.id, { series_id: r.id });
  saveLocal();
  await runRoutines();
  return r;
}
async function stopRoutine(r) {
  const td = today(), up = [...tasks.values()].filter((t) => t.series_id === r.id && !t.done && t.day > td);
  r.active = false; up.forEach((t) => tasks.delete(t.id));
  if (!DEMO) {
    const a = await sb.from("routines").update({ active: false }).eq("id", r.id);
    const b = await sb.from("tasks").delete().eq("series_id", r.id).eq("done", false).gt("day", td);
    if (a.error || b.error) { console.error(a.error || b.error); toast("Couldn't stop the routine. Reloading."); reload(); return; }
  }
  saveLocal(); render();
  toast(`Stopped repeating. Removed ${up.length} upcoming ${up.length === 1 ? "copy" : "copies"}.`);
}
// Adds one task per matching day, up to 7 days ahead. generated_until remembers
// how far each routine has been filled, so deleted copies never come back.
let routining = false;
async function runRoutines() {
  if (routining) return; routining = true;
  try {
    const to = addDays(today(), 6), rows = [], ups = [];
    for (const r of routines.values()) {
      if (!r.active) continue;
      let d = r.generated_until ? addDays(r.generated_until, 1) : r.start_day;
      if (d < r.start_day) d = r.start_day;
      const end = r.start_day > to ? r.start_day : to;
      if (d > end) continue;
      for (; d <= end; d = addDays(d, 1)) {
        const wd = parse(d).getDay();
        const ok = r.repeat === "daily" || (r.repeat === "weekdays" && wd >= 1 && wd <= 5) || (r.repeat === "weekly" && wd === r.weekday);
        if (!ok || [...tasks.values()].some((t) => t.series_id === r.id && t.day === d)) continue;
        rows.push({ id: uuid(), title: r.title, description: r.description || "", priority: r.priority, day: d, done: false, done_at: null, created_at: new Date().toISOString(), category: r.category, estimate_min: r.estimate_min, due_time: r.due_time, series_id: r.id });
      }
      r.generated_until = end; ups.push(r);
    }
    if (!ups.length) return;
    for (const t of rows) tasks.set(t.id, t);
    if (DEMO) saveLocal();
    else {
      if (rows.length) { const { error } = await sb.from("tasks").upsert(rows.map(dbRow), { onConflict: "series_id,day", ignoreDuplicates: true }); if (error) throw error; }
      for (const r of ups) { const { error } = await sb.from("routines").update({ generated_until: r.generated_until }).eq("id", r.id); if (error) throw error; }
      if (rows.length) await reload(true); // another device may have made the same copies first
    }
    if (!J.open) render();
  } catch (e) { console.error(e); } finally { routining = false; }
}

// ======================================================================
// v3 EVENTS
// ======================================================================
function parsePri(title, p) {
  const m = title.match(/\s*!([123hml])\s*$/i);
  if (m) { p = { 1: 1, 2: 2, 3: 3, h: 1, m: 2, l: 3 }[m[1].toLowerCase()]; title = title.slice(0, m.index).trim() || title; }
  return [title, p];
}
// top bar
$("#prevDay").addEventListener("click", () => go(addDays(sel, -1)));
$("#nextDay").addEventListener("click", () => go(addDays(sel, 1)));
$("#dayInput").addEventListener("click", (e) => { try { e.target.showPicker(); } catch (_) {} });
$("#dayInput").addEventListener("change", (e) => { if (e.target.value) go(e.target.value); });
$("#brand").addEventListener("click", () => { if (location.hash === "#overview" || !location.hash) go(today()); });
for (const id of ["#logBtn", "#fab", "#insertBtn"]) $(id).addEventListener("click", () => openLog());
$("#searchBtn").addEventListener("click", openCmd);
$("#bannerX").addEventListener("click", () => { bannerOff = true; renderTop(); });
$("#bannerAct").addEventListener("click", () => bannerFn && bannerFn());
$("#avatarBtn").addEventListener("click", (e) => { e.stopPropagation(); const m = $("#acctMenu"); m.hidden = !m.hidden; $("#avatarBtn").setAttribute("aria-expanded", !m.hidden); });
$("#moreBtn").addEventListener("click", (e) => { e.stopPropagation(); const s = $("#moreSheet"); s.hidden = !s.hidden; $("#moreBtn").setAttribute("aria-expanded", !s.hidden); });
document.addEventListener("click", (e) => {
  if (!e.target.closest("#acctMenu, #avatarBtn")) $("#acctMenu").hidden = true;
  if (!e.target.closest("#moreSheet, #moreBtn")) $("#moreSheet").hidden = true;
});
document.querySelectorAll("input[name=theme]").forEach((r) => r.addEventListener("change", () => { settings.theme = r.value; saveSettings(); applyTheme(); }));
$("#dlgX").addEventListener("click", () => $("#logDlg").close());

// overview
$("#rangeSel").addEventListener("change", (e) => { rangeDays = +e.target.value; renderUsage(); });
$("#copySum").addEventListener("click", copySummary);
$("#actions").addEventListener("click", (e) => {
  const b = e.target.closest(".act"); if (!b || b.disabled) return;
  ({ log: () => openLog(), journey: () => openJourney(), refill: bringUnfinished, routine: () => { openLog(); setExtras(true); $("#fRep").value = "daily"; }, copy: copySummary, sample: loadSample, week: () => (location.hash = "#week") })[b.dataset.act]();
});

// tasks page
$("#composer").addEventListener("submit", (e) => {
  e.preventDefault();
  const raw = $("#nt").value.trim(); if (!raw) return;
  const [title, p] = parsePri(raw, settings.defPri || 2);
  addTask(title, "", p, sel, { category: settings.defCat || null }); render();
  toast(`Added to ${dayCode(sel)}`, { xp: `${PRI[p]} · +${XPP[p]}` });
  $("#nt").value = ""; $("#nt").focus();
});
$("#detailsBtn").addEventListener("click", () => { const v = $("#nt").value.trim(); $("#nt").value = ""; openLog({ title: v }); });
for (const id of ["#tkSearch", "#fStatus", "#fCatSel", "#fPriSel"]) $(id).addEventListener(id === "#tkSearch" ? "input" : "change", renderTasks);
$("#refill").addEventListener("click", bringUnfinished);
$("#sample").addEventListener("click", loadSample);
for (const list of [$("#todo"), $("#ovList")]) {
  list.addEventListener("click", (e) => {
    const li = e.target.closest(".task"); if (!li || swiped) return;
    if (e.target.closest(".chk")) return toggle(li.dataset.id);
    if (e.target.closest(".row")) openLog({ task: tasks.get(li.dataset.id) });
  });
  list.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.classList.contains("bd")) { e.preventDefault(); e.target.click(); } });
}

// week page
$("#weekGrid").addEventListener("click", (e) => {
  const h = e.target.closest(".wcol-h"); if (h) { sel = h.dataset.day; location.hash = "#tasks"; return; }
  const t = e.target.closest(".wtask"); if (t) openLog({ task: tasks.get(t.dataset.id) });
});
$("#prevWeek").addEventListener("click", () => { weekAnchor = addDays(weekStartOf(weekAnchor || sel), -7); renderWeekPage(); });
$("#nextWeek").addEventListener("click", () => { weekAnchor = addDays(weekStartOf(weekAnchor || sel), 7); renderWeekPage(); });
$("#thisWeek").addEventListener("click", () => { weekAnchor = null; sel = today(); render(); });

// routines page
$("#newRoutine").addEventListener("click", () => { openLog(); setExtras(true); $("#fRep").value = "daily"; });
$("#rtList").addEventListener("click", async (e) => { const b = e.target.closest("[data-stop]"); if (!b) return; const r = routines.get(b.dataset.stop); if (r) { b.disabled = true; await stopRoutine(r); render(); } });

// settings page
const setFrom = (id, key, conv = (v) => v) => $(id).addEventListener("change", (e) => { settings[key] = conv(e.target.type === "checkbox" ? e.target.checked : e.target.value); saveSettings(); applyTheme(); toast("Setting saved"); });
setFrom("#sPri", "defPri", Number); setFrom("#sCat", "defCat"); setFrom("#sWeek", "weekStart", Number); setFrom("#sVib", "vibrate"); setFrom("#sTheme", "theme"); setFrom("#sDensity", "density");
document.querySelector(".subnav").addEventListener("click", (e) => {
  const a = e.target.closest("a[data-sec]"); if (!a) return; e.preventDefault();
  e.currentTarget.querySelectorAll("a").forEach((x) => x.classList.toggle("on", x === a));
  $("#set-" + a.dataset.sec).scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
});
$("#exportBtn").addEventListener("click", exportJSON);

// ---------- help page (manual with screenshots and clips) ----------
// Media load only when Help is first opened, so other pages cost no extra data on a phone.
// Clips play only while on screen, and never by themselves when the device asks for reduced motion.
let helpReady = false, helpIO = null;
function renderHelp() {
  if (helpReady) return; helpReady = true;
  document.querySelectorAll(".hp img[data-src]").forEach((im) => { im.loading = "lazy"; im.decoding = "async"; im.src = im.dataset.src; });
  const vids = [...document.querySelectorAll(".hp video[data-src]")];
  vids.forEach((v) => { v.preload = "none"; v.poster = v.dataset.poster; v.src = v.dataset.src; if (reduced) v.controls = true; });
  if (reduced || !("IntersectionObserver" in window)) return;
  helpIO = new IntersectionObserver((es) => es.forEach((en) => {
    const v = en.target;
    if (en.isIntersecting && page === "help") v.play().catch(() => (v.controls = true)); else v.pause();
  }), { threshold: 0.35 });
  vids.forEach((v) => helpIO.observe(v));
}
$("#hpNav").addEventListener("click", (e) => {
  const a = e.target.closest("a[data-hp]"); if (!a) return; e.preventDefault();
  document.querySelectorAll("#hpNav a").forEach((x) => x.classList.toggle("on", x === a));
  $("#hp-" + a.dataset.hp).scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
});
$("#copySum2").addEventListener("click", copySummary);
let clearArmed = 0;
$("#clearDemo").addEventListener("click", (e) => {
  if (Date.now() - clearArmed > 4000) { clearArmed = Date.now(); e.target.textContent = "Click again to confirm"; setTimeout(() => (e.target.textContent = "Clear"), 4000); return; }
  tasks = new Map(); routines = new Map(); saveLocal(); e.target.textContent = "Clear"; render(); toast("Demo data cleared");
});
$("#signOut2").addEventListener("click", () => $("#signOut").click());

// swipe right = done, swipe left = delete (phones)

// swipe right = done, swipe left = delete
let sw = null, swiped = false;
document.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || e.target.closest("input, textarea, dialog")) return;
  const row = e.target.closest(".task .row"); if (!row) return;
  sw = { row, li: row.closest(".task"), x: e.clientX, y: e.clientY, dx: 0, on: false, id: e.pointerId }; swiped = false;
});
document.addEventListener("pointermove", (e) => {
  if (!sw || e.pointerId !== sw.id) return;
  const dx = e.clientX - sw.x, dy = e.clientY - sw.y;
  if (!sw.on) {
    if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.3) { sw.on = true; sw.row.classList.add("drag"); sw.li.classList.add("sw"); try { sw.row.setPointerCapture(e.pointerId); } catch (_) {} }
    else if (Math.abs(dy) > 10) { sw = null; return; } else return;
  }
  sw.dx = dx; sw.row.style.transform = `translateX(${dx}px)`;
  sw.li.querySelector(".swbg").classList.toggle("neg", dx < 0);
});
function endSwipe() {
  if (!sw) return;
  const { row, li, dx, on } = sw; sw = null; if (!on) return;
  swiped = true; setTimeout(() => (swiped = false), 60);
  row.classList.remove("drag"); setTimeout(() => li.classList.remove("sw"), 260);
  const w = row.offsetWidth, id = li.dataset.id;
  if (dx > w * 0.28) { row.style.transform = ""; toggle(id); }
  else if (dx < -w * 0.28) { row.style.transform = `translateX(${-w}px)`; setTimeout(() => removeTask(id), 200); }
  else row.style.transform = "";
}
document.addEventListener("pointerup", endSwipe);
document.addEventListener("pointercancel", endSwipe);

document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    if ($("#app").hidden || J.open) return;
    e.preventDefault(); if ($("#cmdk").open) $("#cmdk").close(); else openCmd(); return;
  }
  if ($("#app").hidden || $("#logDlg").open || $("#cmdk").open || e.metaKey || e.ctrlKey || e.altKey) return;
  if (J.open) {
    if (e.key === "Escape") closeJourney();
    else if (e.target.tagName !== "BUTTON" && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); jDone(); }
    else if (e.key === "ArrowRight") jSkip();
    return;
  }
  if (e.key === "Escape") { $("#acctMenu").hidden = true; $("#moreSheet").hidden = true; return; }
  if (e.target.closest("input, textarea, select")) return;
  if (e.key === "n" || e.key === "N") { e.preventDefault(); openLog(); }
  else if (e.key === "/") { e.preventDefault(); openCmd(); }
  else if (e.key === "?") { e.preventDefault(); location.hash = "#help"; }
  else if (e.key === "ArrowLeft") go(addDays(sel, -1));
  else if (e.key === "ArrowRight") go(addDays(sel, 1));
  else if (e.key === "t" || e.key === "T") go(today());
  else if (e.key === "j" || e.key === "J") { if (dayTasks(sel).length) openJourney(); }
});

let lastDay = today();
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  if (today() !== lastDay) { if (sel === lastDay) sel = today(); lastDay = today(); render(); runRoutines(); }
  if (!DEMO && uid) reload();
});
addEventListener("online", () => { if (!DEMO && uid) { setSync("live"); reload(); } });
addEventListener("offline", () => setSync("offline"));
// ---------- sync status ----------
function setSync(s) {
  $("#sync").dataset.s = s;
  $("#sync").title = { live: "Synced", connecting: "Connecting", offline: "Offline", error: "Not syncing", demo: "Demo" }[s] || s;
}

// ---------- Supabase ----------
async function fetchAll() {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from("tasks").select("id,title,description,priority,day,done,done_at,created_at,category,estimate_min,due_time,series_id").order("created_at").range(from, from + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out.map(norm);
}
async function reload(skipRoutines = false) {
  try {
    const rows = await fetchAll(), old = tasks;
    const { data: rs, error: re } = await sb.from("routines").select("*");
    if (re) throw re;
    routines = new Map(rs.map((r) => [r.id, normR(r)]));
    tasks = new Map(rows.map((t) => [t.id, t]));
    for (const id of inflight.keys()) { const t = old.get(id); if (t) tasks.set(id, t); else tasks.delete(id); } // unsaved local changes win
    if (!J.open) render(); else stats();
    setSync(navigator.onLine ? "live" : "offline");
    if (!skipRoutines) runRoutines();
  } catch (e) { console.error(e); setSync(navigator.onLine ? "error" : "offline"); }
}
function subscribe() {
  if (channel) sb.removeChannel(channel);
  channel = sb.channel("tasks-" + uid)
    .on("postgres_changes", { event: "*", schema: "public", table: "tasks", filter: `user_id=eq.${uid}` }, (p) => {
      const id = p.eventType === "DELETE" ? p.old?.id : p.new?.id;
      if (!id || inflight.has(id)) return; // our own write is still in flight; local state is newer
      if (p.eventType === "DELETE") tasks.delete(id); else tasks.set(id, norm(p.new));
      if (!J.open) render(); else stats();
    })
    .subscribe((status) => {
      if (status === "SUBSCRIBED") setSync("live");
      else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") setSync(navigator.onLine ? "error" : "offline");
    });
}
async function startCloud(user) {
  uid = user.id;
  $("#auth").hidden = true; $("#app").hidden = false; $("#signOut").hidden = false;
  showWho(user, user.user_metadata?.username || "");
  loadProfile(user);
  ensureGlobe(); setSync("connecting");
  tasks = new Map(); route();
  await reload();
  subscribe();
}
function showAuth() {
  uid = null; if (channel) { sb.removeChannel(channel); channel = null; }
  tasks = new Map(); closeJourney();
  $("#app").hidden = true; $("#auth").hidden = false;
  if (!authGlobe) { authGlobe = makeGlobe($("#authGlobe"), { labels: false }); authGlobe.setNodes([0, 1, 2, 3, 4, 5].map((i) => ({ id: "d" + i, title: "", done: i < 3, p: (i % 3) + 1, i, n: 6 }))); }
  authView("signin");
}
let authGlobe = null;

// ---------- accounts: sign in, create account, confirm email, reset password ----------
// Codes arrive by email. Supabase checks them; the invite code and username are
// enforced again by database triggers (supabase/signup.sql), so skipping this form doesn't help anyone.
const PW_MIN = 8;
const HERE = () => location.origin + location.pathname;
let authEmail = "", resetVerified = false, resendUntil = 0, resendTick = null;

function showWho(user, name) {
  const email = user.email || "";
  $("#acctEmail").textContent = name ? `@${name}` : email || "Signed in";
  $("#acctEmail").title = email;
  $("#sEmail").textContent = name ? `${name} (${email})` : email || "Signed in";
  $("#avatarTxt").textContent = (name || email || "D")[0].toUpperCase();
}
async function loadProfile(user) {
  try {
    let { data, error } = await sb.from("profiles").select("username, phone").eq("id", user.id).maybeSingle();
    if (error) ({ data } = await sb.from("profiles").select("username").eq("id", user.id).maybeSingle()); // older setup without phone
    if (data?.username) showWho(user, data.username);
    $("#phoneRow").hidden = !data; // no profile row: signup.sql not run yet
    $("#sPhone").value = data?.phone || "";
  } catch (e) { /* profiles table not set up yet: keep showing the email */ }
}
// Phone numbers are saved in international format, e.g. +919876543210.
// A plain 10-digit Indian mobile number gets +91 added.
function normPhone(v) {
  let p = String(v || "").replace(/[\s\-().]/g, "");
  if (p.startsWith("00")) p = "+" + p.slice(2);
  if (/^0?[6-9]\d{9}$/.test(p)) p = "+91" + p.slice(-10);
  return p;
}
const okPhone = (p) => /^\+[1-9]\d{7,14}$/.test(p);
const PHONE_HELP = "Enter the phone with its country code, like +91 98765 43210, or leave it empty.";

function authView(v) {
  if (v !== "reset" && resetVerified) { resetVerified = false; sb?.auth.signOut(); }
  document.querySelectorAll(".auth-view").forEach((x) => (x.hidden = x.dataset.view !== v));
  document.querySelectorAll(".auth .err").forEach((e) => (e.hidden = true));
  document.querySelectorAll(".auth .em-to").forEach((b) => (b.textContent = authEmail));
  if (v === "reset") { $("#rsCode").disabled = false; $("#rsCode").closest(".auth-form").querySelector(".lbl").hidden = false; $("#rsCode").hidden = false; }
  paintResend();
  setTimeout(() => document.querySelector(`.auth-view[data-view="${v}"] input:not([disabled])`)?.focus(), 30);
}
function formErr(form, msg, field) {
  const e = form.querySelector(".err"); e.textContent = msg; e.hidden = false;
  form.querySelectorAll("[aria-invalid]").forEach((x) => x.removeAttribute("aria-invalid"));
  if (field) { field.setAttribute("aria-invalid", "true"); field.focus(); }
}
async function busy(form, label, fn) {
  const btn = form.querySelector("button[type=submit]"), was = btn.textContent;
  form.querySelector(".err").hidden = true;
  form.querySelectorAll("[aria-invalid]").forEach((x) => x.removeAttribute("aria-invalid"));
  btn.disabled = true; btn.textContent = label;
  try { return await fn(); } finally { btn.disabled = false; btn.textContent = was; }
}
// Turns Supabase errors into plain sentences.
function nice(error, where) {
  const m = String(error?.message || error || ""), code = error?.code || "";
  if (!navigator.onLine || /fetch|network/i.test(m)) return "Couldn't reach the server. Check your internet and try again.";
  if (error?.status === 429 || /rate limit|too many|security purposes/i.test(m)) return "Too many tries. Wait a minute, then try again.";
  if (/invalid login credentials/i.test(m)) return "Email or password is wrong. Try again.";
  if (/expired|invalid.*(otp|token)|token.*invalid|otp_expired/i.test(m + code)) return "That code is wrong or has expired. Check it, or send a new one.";
  if (/should be different/i.test(m)) return "Choose a password that's different from your old one.";
  if (/weak|pwned|easy to guess/i.test(m)) return "That password is too easy to guess. Choose a stronger one.";
  if (/password should be at least/i.test(m)) return `Use at least ${PW_MIN} characters.`;
  if (/database error saving new user/i.test(m)) return "Couldn't create the account. Check your invite code and username.";
  if (/signups? not allowed|signup.*disabled/i.test(m)) return "Creating accounts is switched off. Ask the admin.";
  if (/error sending|smtp|sending.*email/i.test(m)) return "We couldn't send the email. Ask the admin to check the email settings.";
  if (/unable to validate email|invalid.*email/i.test(m)) return "That email address doesn't look right.";
  return m || (where === "signup" ? "Couldn't create the account." : "Something went wrong. Try again.");
}
const okEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);

// resend cooldown, shared by both "Send a new code" links
function startResend(sec = 60) { resendUntil = Date.now() + sec * 1000; clearInterval(resendTick); resendTick = setInterval(paintResend, 1000); paintResend(); }
function paintResend() {
  const left = Math.ceil((resendUntil - Date.now()) / 1000);
  document.querySelectorAll(".auth .resend").forEach((b) => { b.disabled = left > 0; b.textContent = left > 0 ? `Send a new code (${left}s)` : "Send a new code"; });
  if (left <= 0) clearInterval(resendTick);
}

// show / hide password
document.querySelectorAll(".auth .eye").forEach((b) => b.addEventListener("click", () => {
  const inp = b.previousElementSibling, show = inp.type === "password";
  inp.type = show ? "text" : "password"; b.setAttribute("aria-pressed", show); b.setAttribute("aria-label", show ? "Hide password" : "Show password"); inp.focus();
}));
document.querySelectorAll(".auth [data-go]").forEach((b) => b.addEventListener("click", () => {
  if (b.dataset.go === "forgot") $("#fgEmail").value = $("#email").value.trim();
  if (b.dataset.go === "codein" && !$("#ciEmail").value) $("#ciEmail").value = $("#email").value.trim() || authEmail;
  if (b.dataset.go === "signin" && authEmail) $("#email").value = authEmail;
  authView(b.dataset.go);
}));
$("#suUser").addEventListener("input", (e) => { const v = e.target.value.toLowerCase().replace(/\s+/g, "_"); if (v !== e.target.value) e.target.value = v; });
for (const id of ["#vfCode", "#rsCode", "#cvCode"]) $(id).addEventListener("input", (e) => { e.target.value = e.target.value.replace(/\D/g, ""); });

// SIGN IN
$("#authForm").addEventListener("submit", async (e) => {
  e.preventDefault(); if (!sb) return;
  const f = e.currentTarget, email = $("#email").value.trim().toLowerCase(), pw = $("#password").value;
  if (!okEmail(email)) return formErr(f, "Enter the email you signed up with.", $("#email"));
  if (!pw) return formErr(f, "Enter your password.", $("#password"));
  await busy(f, "Signing in…", async () => {
    const { data, error } = await sb.auth.signInWithPassword({ email, password: pw });
    if (error) {
      if (/not confirmed/i.test(error.message)) { // signed up but never typed the code
        authEmail = email; await sb.auth.resend({ type: "signup", email }); startResend(); authView("verify");
        return formErr($("#verifyForm"), "Confirm your email first. We've sent you a new code.");
      }
      return formErr(f, nice(error), /password/i.test(error.message) ? $("#password") : null);
    }
    $("#password").value = ""; startCloud(data.user);
  });
});

// CREATE ACCOUNT
$("#signupForm").addEventListener("submit", async (e) => {
  e.preventDefault(); if (!sb) return;
  const f = e.currentTarget, user = $("#suUser").value.trim().toLowerCase(), email = $("#suEmail").value.trim().toLowerCase();
  const pw = $("#suPw").value, pw2 = $("#suPw2").value, code = $("#suCode").value.trim().toUpperCase();
  if (!/^[a-z0-9_]{3,20}$/.test(user)) return formErr(f, "Username needs 3 to 20 characters: letters, numbers or _ (no spaces).", $("#suUser"));
  if (!okEmail(email)) return formErr(f, "Enter a valid email address. You'll need it to reset your password.", $("#suEmail"));
  if (pw.length < PW_MIN) return formErr(f, `Password needs at least ${PW_MIN} characters.`, $("#suPw"));
  if (pw !== pw2) return formErr(f, "The two passwords don't match.", $("#suPw2"));
  const phone = normPhone($("#suPhone").value);
  if (phone && !okPhone(phone)) return formErr(f, PHONE_HELP, $("#suPhone"));
  if (!code) return formErr(f, "Enter the invite code the admin gave you.", $("#suCode"));
  await busy(f, "Creating account…", async () => {
    const { data: chk, error: e1 } = await sb.rpc("check_signup", { p_code: code, p_username: user });
    if (e1) return formErr(f, /could not find|does not exist|schema cache/i.test(e1.message) ? "Sign-up isn't set up yet. Ask the admin to run signup.sql." : nice(e1, "signup"));
    if (chk === "username_taken") return formErr(f, `@${user} is taken. Try another username.`, $("#suUser"));
    if (chk === "bad_username") return formErr(f, "Username needs 3 to 20 characters: letters, numbers or _.", $("#suUser"));
    if (chk === "bad_code") return formErr(f, "That invite code isn't valid, has expired or is used up. Ask the admin for a new one.", $("#suCode"));
    const { data, error } = await sb.auth.signUp({ email, password: pw, options: { data: phone ? { username: user, invite_code: code, phone } : { username: user, invite_code: code }, emailRedirectTo: HERE() } });
    if (error) return formErr(f, nice(error, "signup"));
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      return formErr(f, "An account with this email already exists. Sign in, or use Forgot password.", $("#suEmail"));
    }
    authEmail = email;
    for (const id of ["#suPw", "#suPw2", "#suCode"]) $(id).value = "";
    if (data.session) return startCloud(data.user); // email confirmation is switched off
    startResend(); authView("verify");
  });
});

// CONFIRM EMAIL WITH THE CODE
$("#verifyForm").addEventListener("submit", async (e) => {
  e.preventDefault(); if (!sb) return;
  const f = e.currentTarget, token = $("#vfCode").value.trim();
  if (token.length < 6) return formErr(f, "Enter the code from the email.", $("#vfCode"));
  await busy(f, "Checking…", async () => {
    let { data, error } = await sb.auth.verifyOtp({ email: authEmail, token, type: "email" });
    if (error) { const r = await sb.auth.verifyOtp({ email: authEmail, token, type: "signup" }); if (!r.error) ({ data, error } = r); }
    if (error) return formErr(f, nice(error), $("#vfCode"));
    $("#vfCode").value = ""; toast("Email confirmed. Welcome to Dose.");
    startCloud(data.user || data.session.user);
  });
});

// SIGN IN WITH AN EMAIL CODE (no password)
// shouldCreateUser: false means this never makes new accounts; sign-up stays behind the invite code.
async function sendLoginCode(email) {
  const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: HERE() } });
  if (error && /signups? not allowed|user not found|not found/i.test(error.message)) return "There's no account with this email. Check for typos, or create an account first.";
  return error ? nice(error) : null;
}
$("#codeinForm").addEventListener("submit", async (e) => {
  e.preventDefault(); if (!sb) return;
  const f = e.currentTarget, email = $("#ciEmail").value.trim().toLowerCase();
  if (!okEmail(email)) return formErr(f, "Enter the email of your account.", $("#ciEmail"));
  await busy(f, "Sending…", async () => {
    const msg = await sendLoginCode(email);
    if (msg) return formErr(f, msg, $("#ciEmail"));
    authEmail = email; startResend(); authView("codeverify");
  });
});
$("#codeverifyForm").addEventListener("submit", async (e) => {
  e.preventDefault(); if (!sb) return;
  const f = e.currentTarget, token = $("#cvCode").value.trim();
  if (token.length < 6) return formErr(f, "Enter the code from the email.", $("#cvCode"));
  await busy(f, "Signing in…", async () => {
    let { data, error } = await sb.auth.verifyOtp({ email: authEmail, token, type: "email" });
    if (error) { const r = await sb.auth.verifyOtp({ email: authEmail, token, type: "magiclink" }); if (!r.error) ({ data, error } = r); }
    if (error) return formErr(f, nice(error), $("#cvCode"));
    $("#cvCode").value = "";
    startCloud(data.user || data.session.user);
  });
});

// FORGOT PASSWORD: SEND THE CODE
$("#forgotForm").addEventListener("submit", async (e) => {
  e.preventDefault(); if (!sb) return;
  const f = e.currentTarget, email = $("#fgEmail").value.trim().toLowerCase();
  if (!okEmail(email)) return formErr(f, "Enter the email of your account.", $("#fgEmail"));
  await busy(f, "Sending…", async () => {
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: HERE() });
    if (error) return formErr(f, nice(error));
    authEmail = email; resetVerified = false; startResend(); authView("reset");
  });
});

// FORGOT PASSWORD: CODE + NEW PASSWORD
$("#resetForm").addEventListener("submit", async (e) => {
  e.preventDefault(); if (!sb) return;
  const f = e.currentTarget, token = $("#rsCode").value.trim(), pw = $("#rsPw").value, pw2 = $("#rsPw2").value;
  if (!resetVerified && token.length < 6) return formErr(f, "Enter the code from the email.", $("#rsCode"));
  if (pw.length < PW_MIN) return formErr(f, `Password needs at least ${PW_MIN} characters.`, $("#rsPw"));
  if (pw !== pw2) return formErr(f, "The two passwords don't match.", $("#rsPw2"));
  await busy(f, "Saving…", async () => {
    if (!resetVerified) {
      const { error } = await sb.auth.verifyOtp({ email: authEmail, token, type: "recovery" });
      if (error) return formErr(f, nice(error), $("#rsCode"));
      resetVerified = true; // the code is used up now; only the password step is left
      $("#rsCode").disabled = true;
    }
    const { data, error } = await sb.auth.updateUser({ password: pw });
    if (error) return formErr(f, "Code accepted. " + nice(error), $("#rsPw"));
    resetVerified = false;
    for (const id of ["#rsCode", "#rsPw", "#rsPw2"]) $(id).value = "";
    toast("Password changed. You're signed in.");
    startCloud(data.user);
  });
});

// SEND A NEW CODE
document.querySelectorAll(".auth .resend").forEach((b) => b.addEventListener("click", async () => {
  if (!sb || !authEmail || Date.now() < resendUntil) return;
  const form = b.closest(".auth-view").querySelector("form");
  const k = b.dataset.kind;
  if (k === "login") { const msg = await sendLoginCode(authEmail); if (msg) return formErr(form, msg); }
  else {
    const { error } = k === "signup" ? await sb.auth.resend({ type: "signup", email: authEmail, options: { emailRedirectTo: HERE() } }) : await sb.auth.resetPasswordForEmail(authEmail, { redirectTo: HERE() });
    if (error) return formErr(form, nice(error));
  }
  startResend(); toast("New code sent. Use the newest email.");
}));
$("#signOut").addEventListener("click", async () => { await sb.auth.signOut(); showAuth(); });
$("#phoneRow").addEventListener("submit", async (e) => {
  e.preventDefault(); if (!sb || !uid) return;
  const inp = $("#sPhone"), btn = $("#sPhoneSave"), phone = normPhone(inp.value);
  if (phone && !okPhone(phone)) { inp.setAttribute("aria-invalid", "true"); inp.focus(); return toast(PHONE_HELP); }
  inp.removeAttribute("aria-invalid"); btn.disabled = true;
  const { error } = await sb.from("profiles").update({ phone: phone || null }).eq("id", uid);
  btn.disabled = false;
  if (error) return toast("Couldn't save the phone. " + nice(error));
  inp.value = phone; toast(phone ? "Phone saved" : "Phone removed");
});

// ---------- boot ----------
function ensureGlobe() { if (!globe) globe = makeGlobe($("#globe"), { onPick: (id) => { const t = tasks.get(id); if (t && !t.done) openJourney(id); else focusTask(id); } }); }
function bootDone() { $("#boot").classList.add("off"); setTimeout(() => $("#boot").remove(), 600); }
async function boot() {
  if (DEMO) {
    loadLocal(); $("#app").hidden = false; setSync("demo");
    ensureGlobe(); route(); runRoutines(); bootDone(); return;
  }
  try {
    const { createClient } = await import(SUPABASE_CDN);
    sb = createClient(cfg.supabaseUrl, cfg.supabaseKey, { auth: { persistSession: true, autoRefreshToken: true } });
    const { data: { session } } = await sb.auth.getSession();
    sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_OUT" && uid) showAuth(); });
    if (session) await startCloud(session.user); else showAuth();
  } catch (e) {
    console.error(e);
    showAuth();
    $("#authErr").textContent = "Couldn't reach Supabase. Check your internet and the keys in config.js.";
    $("#authErr").hidden = false;
  }
  bootDone();
}
boot();
