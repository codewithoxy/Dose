// Dose : Task Engine — app logic.
// Storage modes:
//   cloud: Supabase (login + Postgres + realtime sync across devices)
//   demo:  localStorage, used automatically while config.js still has placeholder keys
//   guest: localStorage, for someone who starts without an account; moved into the account when they sign in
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
let guest = false;                       // using Dose without an account
const isLocal = () => DEMO || guest;     // tasks live in this browser, not in Supabase
const G_ON = "dose.guest.on", G_TASKS = "dose.guest.tasks.v1", G_ROUT = "dose.guest.routines.v1";
const chains = new Map(), inflight = new Map();

// ---------- storage ----------
const hm = (t) => (t ? String(t).slice(0, 5) : null);
const norm = (r) => ({ id: r.id, title: r.title, description: r.description || "", priority: r.priority || 2, day: r.day, done: !!r.done, done_at: r.done_at || null, created_at: r.created_at || new Date().toISOString(), category: r.category || null, estimate_min: r.estimate_min || null, due_time: hm(r.due_time), series_id: r.series_id || null });
const normR = (r) => ({ ...r, due_time: hm(r.due_time), category: r.category || null, estimate_min: r.estimate_min || null });
const dbRow = (t) => ({ id: t.id, title: t.title, description: t.description, priority: t.priority, day: t.day, done: t.done, done_at: t.done_at, category: t.category, estimate_min: t.estimate_min, due_time: t.due_time, series_id: t.series_id });
const localKeys = () => (guest ? [G_TASKS, G_ROUT] : [LS_KEY, LS_ROUT]);
function saveLocal() { if (!isLocal()) return; const [kt, kr] = localKeys(); try { localStorage.setItem(kt, JSON.stringify(real())); localStorage.setItem(kr, JSON.stringify([...routines.values()])); } catch (e) { toast("This browser is blocking storage, so tasks can't be saved here."); } }
function loadLocal() { const [kt, kr] = localKeys(); try { for (const t of JSON.parse(localStorage.getItem(kt) || "[]")) if (t && t.id) tasks.set(t.id, norm(t)); for (const r of JSON.parse(localStorage.getItem(kr) || "[]")) if (r && r.id) routines.set(r.id, normR(r)); } catch (e) {} }
let sbReadyResolve; const sbReady = new Promise((r) => (sbReadyResolve = r)); // writes made while Today shows the saved copy wait for the connection
let cacheT = 0;
const real = () => [...tasks.values()].filter((t) => !t.demo);   // everything except practice tasks from the tour
function write(id, op) {
  if (tasks.get(id)?.demo) return;
  if (isLocal()) { saveLocal(); nudgeSoon(); return; }
  clearTimeout(cacheT); cacheT = setTimeout(saveCache, 400);
  inflight.set(id, (inflight.get(id) || 0) + 1);
  const p = (chains.get(id) || Promise.resolve())
    .then(async () => { if (!sb) await sbReady; const { error } = await op(); if (error) throw error; })
    .catch((e) => { console.error(e); toast(navigator.onLine ? "Couldn't save. Reloading your tasks." : "You're offline. Change not saved."); reload(); })
    .finally(() => { const n = (inflight.get(id) || 1) - 1; n ? inflight.set(id, n) : inflight.delete(id); });
  chains.set(id, p);
}
function addTask(title, description, priority, day, extra = {}) {
  const t = { id: uuid(), title, description, priority, day, done: false, done_at: null, created_at: new Date().toISOString(), category: null, estimate_min: null, due_time: null, series_id: null, ...extra };
  if (tour) t.demo = true;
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
  if (t.demo) { tasks.delete(id); render(); return tourDid("done", id); }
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
  const lis = document.querySelectorAll(`.task[data-id="${CSS.escape(id)}"]`);
  lis.forEach((li) => { li.classList.toggle("done", done); li.querySelector(".chk").setAttribute("aria-pressed", done); });
  if (done && !quiet) burstAt([...lis].map((li) => li.querySelector(".chk i")).find((x) => x && x.getBoundingClientRect().width));
  hold(700);
  lastChanged = id; stats(); lastChanged = null;
  if (done && dayStats(t.day).left === 1) { const i = new Image(); i.src = MEDIA.done; } // fetch the celebration before the last tick
  if (done) tourDid("done", id);
  if (!done || quiet) return;
  const lvAfter = levelOf(totalXp());
  const gain = XPP[t.priority] + (!wasComplete && complete(t.day) ? BONUS : 0);
  if (lvAfter > lvBefore) toast(`Level up. You're LVL ${lvAfter} now.`, { xp: `+${gain} XP` });
  else if (!wasComplete && complete(t.day) && !tour) celebrate(t.day, gain);
  else toast(`Done: ${short(t.title, 34)}`, { xp: `+${gain} XP` });
}
function hold(ms) { holdUntil = Date.now() + ms; clearTimeout(holdTimer); holdTimer = setTimeout(glide, ms + 10); }
// Re-draw with a short glide so finished tasks slide down instead of jumping (Chrome 111+, Safari 18+).
function glide() {
  if (!document.startViewTransition || REDUCE.matches || page !== "overview" || document.hidden) return render();
  // only rows on screen glide (each moving row costs work every frame); the rest just update
  const H = innerHeight, onScreen = (li) => { const r = li.getBoundingClientRect(); return r.bottom > 0 && r.top < H; };
  const tag = (ids) => { let n = 0; document.querySelectorAll("#tdNext .task, #tdList .task").forEach((li) => {
    if (n < 12 && (ids ? ids.has(li.dataset.id) : onScreen(li))) { li.style.viewTransitionName = "t" + li.dataset.id.replace(/[^a-zA-Z0-9_-]/g, ""); n++; } }); };
  const before = new Set([...document.querySelectorAll("#tdNext .task, #tdList .task")].filter(onScreen).slice(0, 12).map((li) => li.dataset.id));
  if (!before.size) return render();
  tag(before);
  try { document.startViewTransition(() => { render(); tag(before); }); } catch (e) { render(); }
}

// ======================================================================
// v3 SCREENS — dashboard layout (top bar, icon rail, pages)
// ======================================================================
const ICONS = {
  overview: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  tasks: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 10v10"/>',
  week: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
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
const NAV = [["overview", "Today"], ["tasks", "Tasks"], ["week", "Week"], null, ["routines", "Routines"], ["insights", "Insights"]];
let page = "overview", weekAnchor = null, bannerOff = false, guestOff = false, bannerFn = null;

// ---------- settings (per device) ----------
const settings = { defPri: 2, defCat: "", weekStart: 1, vibrate: true, theme: "dark", density: "comfortable", visual: "auto" };
try { Object.assign(settings, JSON.parse(localStorage.getItem("dose.settings.v1") || "{}")); } catch (e) {}
// Dark is the default. One time only, move anyone on Light/System back to Dark; after that their choice sticks.
if (settings.themeV !== 2) { settings.theme = "dark"; settings.themeV = 2; try { localStorage.setItem("dose.settings.v1", JSON.stringify(settings)); } catch (e) {} }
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
  if (h === "journey") { history.replaceState(null, "", "#overview"); h = "overview"; } // Journey was retired; old links land on Today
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
  ({ today: renderToday, tasks: renderTasks, week: renderWeekPage, routines: renderRoutines, insights: renderInsights, settings: renderSettings, help: renderHelp })[page === "overview" ? "today" : page]();
}
function stats() { // counts only; keeps task rows in place so the strike-through can animate
  renderTop();
  if (page === "overview") renderToday(true);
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
  else if (guest && tasks.size && !guestOff) { msg = "Saved on this device only."; act = "Save to an account"; bannerFn = () => showAuth(); }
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

// ---------- today (the home screen) ----------
// One number first ("5 left"), a daily visual beside it, then the next task and the list.
let tdCat = "", lastChanged = null, syncing = false;
const REDUCE = matchMedia("(prefers-reduced-motion: reduce)");
const anim = (el, kf, opt) => (REDUCE.matches || !el.animate ? null : el.animate(kf, opt));
const MEDIA = { burst: "media/task-done.webp", done: "media/day-complete.webp", empty: "media/empty-day.webp", train: "media/train.webp", trainPoster: "media/train-poster.webp" };

const LOADER = '<span class="ld" aria-hidden="true"><i></i><i></i><i></i><i></i></span>';
function renderToday(skipList) {
  const loading = syncing && !tasks.size;
  $("#tdLoad").hidden = !loading; $(".today").classList.toggle("is-loading", loading);
  if (loading) { $("#tdLeft").textContent = "Today"; $("#tdLeft").classList.add("sm"); $("#tdSub").textContent = fmt(sel, { weekday: "long", day: "numeric", month: "long" }); for (const id of ["#tdMeta", "#tdLine", "#tdList", "#tdNext"]) $(id).innerHTML = ""; $("#tdEmpty").hidden = true; $("#tdSeg").hidden = true; $("#tdChips").hidden = true; $("#tdNext").hidden = true; return; }
  const s = dayStats(sel), td = today(), all = s.a;
  const next = byPriority(all.filter((t) => !t.done))[0];
  $("#tdLeft").textContent = !s.n ? "Nothing planned" : s.left ? `${s.left} left` : "All done";
  $("#tdLeft").classList.toggle("sm", !s.n || !s.left);
  $("#tdSub").innerHTML = s.n ? `of ${s.n} · <b>${s.pct}%</b> to go` : esc(sel === td ? "A fresh day." : fmt(sel, { weekday: "long", day: "numeric", month: "long" }));
  $("#tdMeta").textContent = s.n ? [s.dn ? `${s.dn} done` : "", s.planned ? `${fmtEst(s.estLeft) || "0m"} of ${fmtEst(s.planned)} left` : ""].filter(Boolean).join(" · ") : "";
  // segment bar: lit segments are what's left, so the bar shrinks as you finish
  const seg = $("#tdSeg");
  seg.hidden = !s.n;
  seg.setAttribute("aria-label", `${s.left} of ${s.n} tasks left`);
  seg.innerHTML = s.n > 24 ? `<i class="cont"><i style="width:${s.pct}%"></i></i>` : all.map((_, i) => `<i class="${i < s.left ? "" : "off"}"></i>`).join("");
  seg.style.setProperty("--n", Math.min(s.n, 24) || 1);
  const st = streak(), xp = dayXp(sel);
  $("#tdLine").innerHTML = s.n ? `<span>${st ? `${st}-day streak` : "No streak yet"}</span><span>${xp ? `+${xp} XP ${sel === td ? "today" : "this day"}` : `Up to ${all.reduce((a, t) => a + XPP[t.priority], 0) + BONUS} XP`}</span>` : "";
  // category chips (only categories used today)
  const cats = Object.keys(CAT).filter((c) => all.some((t) => t.category === c));
  if (tdCat && !cats.includes(tdCat)) tdCat = "";
  $("#tdChips").hidden = cats.length < 1;
  $("#tdChips").innerHTML = [["", `All ${s.n}`], ...cats.map((c) => [c, `${CAT[c]} ${all.filter((t) => t.category === c).length}`])]
    .map(([c, l]) => `<button type="button" data-cat="${c}" aria-pressed="${tdCat === c}">${esc(l)}</button>`).join("");
  // daily visual
  drawVisual(s);
  // empty state
  const empty = !s.n;
  $("#tdEmpty").hidden = !empty;
  if (empty) {
    const img = $("#tdEmptyImg"); if (!img.getAttribute("src")) img.src = MEDIA.empty;
    const old = unfinishedEarlier().length;
    $("#tdBring").hidden = !old || sel !== td; $("#tdBring").textContent = `Bring ${old} to today`;
    $("#tdSample").hidden = !(DEMO && !tasks.size);
  }
  if (skipList) return;   // right after a tick: keep the rows (and Next up) in place so the strike-through plays
  // next up
  $("#tdNext").innerHTML = next && !tdCat ? `<p class="lbl-next">Next up${next.due_time ? ` · ${fmtTime(next.due_time)}` : ""}</p>${taskRow(next)}` : "";
  $("#tdNext").hidden = !next || !!tdCat;
  const list = (tdCat ? all.filter((t) => t.category === tdCat) : all).filter((t) => tdCat || t !== next);
  const open = byPriority(list.filter((t) => !t.done)), done = list.filter((t) => t.done).sort((a, b) => (a.done_at || "").localeCompare(b.done_at || ""));
  patchList($("#tdList"), [...open, ...done]);
}
// Update a task list in place: unchanged rows are kept (just moved), only changed rows are rebuilt.
// Much less work per tick than re-creating every row, which keeps long lists smooth on phones.
const tpl = document.createElement("template");
function patchList(ul, list) {
  const old = new Map(); for (const li of ul.children) if (li.dataset.id) old.set(li.dataset.id, li);
  let prev = null;
  for (const t of list) {
    const html = taskRow(t); let li = old.get(t.id);
    if (!li || li._sig !== html) { tpl.innerHTML = html.trim(); const fresh = tpl.content.firstElementChild; fresh._sig = html; if (li) li.replaceWith(fresh); li = fresh; }
    old.delete(t.id);
    const want = prev ? prev.nextElementSibling : ul.firstElementChild;
    if (want !== li) ul.insertBefore(li, want);
    prev = li;
  }
  for (const li of old.values()) li.remove();
  while (prev && prev.nextElementSibling) prev.nextElementSibling.remove();
  if (!prev) ul.replaceChildren();
}

// ---------- daily visual: one per weekday, drawn live from the day's tasks ----------
// Sun..Sat. Mon capsule, Tue hourglass, Wed gauge, Thu blocks, Fri rings, weekend capsule.
const VIS_DAYS = ["capsule", "capsule", "hourglass", "gauge", "blocks", "rings", "capsule"];
const VIS_NAMES = { capsule: "Capsule", hourglass: "Hourglass", gauge: "Pressure gauge", blocks: "Task blocks", rings: "Rings" };
const visualFor = (k) => (settings.visual && settings.visual !== "auto" ? settings.visual : VIS_DAYS[parse(k).getDay()]);
const NS = "http://www.w3.org/2000/svg";
const sv = (tag, attrs = {}, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; };
const PCOL = { 1: "#ef5350", 2: "#e5a00d", 3: "#8f8f8f" }, LIME = "#84c03c";
const SH = { 1: ["#ff8a87", "#ef5350", "#a83532"], 2: ["#ffc95c", "#e5a00d", "#9c6c04"], 3: ["#cfcfcf", "#8f8f8f", "#5a5a5a"] };
let visKey = "", vis = null;
function drawVisual(s) {
  const key = visualFor(sel), box = $("#tdVis");
  if (key !== visKey) {
    visKey = key; box.replaceChildren();
    const svg = sv("svg", { viewBox: "0 0 160 160", class: "vis-svg", "aria-hidden": "true" }, box);
    vis = { ...VISUALS[key], svg }; vis.mount(svg);
    box.dataset.vis = key;
  }
  const items = [...s.a].sort((a, b) => (a.created_at || "").localeCompare(b.created_at || "") || a.id.localeCompare(b.id));
  const hi = items.filter((t) => t.priority === 1), tot = items.reduce((a, t) => a + (t.estimate_min || 0), 0);
  const ctx = { n: s.n, left: s.left, pct: s.n ? s.left / s.n : 0, items, changed: lastChanged,
    hiFrac: hi.length ? hi.filter((t) => !t.done).length / hi.length : 0, tFrac: tot ? s.estLeft / tot : (s.n ? s.left / s.n : 0) };
  box.setAttribute("aria-label", `${VIS_NAMES[key]}: ${s.left} of ${s.n} tasks left`);
  vis.update(ctx);
}
const puff = (svg, x, y, n = 5) => {
  if (REDUCE.matches) return;
  for (let k = 0; k < n; k++) {
    const c = sv("circle", { cx: x, cy: y, r: 4, fill: "#e4e4e4", opacity: 0 }, svg), dx = (k - (n - 1) / 2) * 9, dy = -18 - (k % 2) * 8;
    const a = anim(c, [{ transform: "translate(0,0) scale(.6)", opacity: .8 }, { transform: `translate(${dx}px,${dy}px) scale(2.2)`, opacity: 0 }], { duration: 900 + k * 60, easing: "ease-out", delay: k * 40 });
    if (a) a.onfinish = () => c.remove(); else c.remove();
  }
};
const pill = (g, color) => {
  sv("path", { d: "M0 -3.4 H4 A3.4 3.4 0 0 1 4 3.4 H0 Z", fill: "#f2f2f2" }, g);
  sv("path", { d: "M0 -3.4 H-4 A3.4 3.4 0 0 0 -4 3.4 H0 Z", fill: color, class: "pc" }, g);
};
const HG_TOP = [[80, 66], [71, 57], [89, 57], [62, 48], [80, 48], [98, 48], [71, 39], [89, 39], [80, 30], [62, 30], [98, 30], [80, 21]];
const HG_BOT = [[80, 142], [68, 142], [92, 142], [56, 142], [104, 142], [74, 134], [86, 134], [62, 134], [98, 134], [80, 126], [68, 126], [92, 126]];
const A0 = 150, A1 = 390, gAng = (v) => A0 + (A1 - A0) * v;
const arcD = (cx, cy, r, a, b) => { const p = (d) => [cx + r * Math.cos(d * Math.PI / 180), cy + r * Math.sin(d * Math.PI / 180)]; const [x0, y0] = p(a), [x1, y1] = p(b); return `M${x0} ${y0} A${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${x1} ${y1}`; };
const ISO = (i, j, z = 0, s = 22, ox = 80, oy = 76) => [ox + (i - j) * s, oy + (i + j) * s / 2 - z];
const boxPts = (i, j, h, s = 22) => { const [x, y] = ISO(i, j), t = y - h, q = (a) => a.map((p) => p.join(",")).join(" ");
  return { top: q([[x, t - s / 2], [x + s, t], [x, t + s / 2], [x - s, t]]), left: q([[x - s, t], [x, t + s / 2], [x, y + s / 2], [x - s, y]]), right: q([[x + s, t], [x, t + s / 2], [x, y + s / 2], [x + s, y]]) }; };
const TILES = [[0, 0], [1, 0], [0, 1], [2, 0], [1, 1], [0, 2], [2, 1], [1, 2], [2, 2]];

const VISUALS = {
  capsule: {
    mount(svg) {
      const d = sv("defs", {}, svg), cp = sv("clipPath", { id: "capc" }, d);
      sv("rect", { x: 52, y: 6, width: 56, height: 148, rx: 28 }, cp);
      sv("rect", { x: 52, y: 6, width: 56, height: 148, rx: 28, class: "v-glass" }, svg);
      const g = sv("g", { "clip-path": "url(#capc)" }, svg);
      this.lvl = sv("g", { class: "v-move" }, g);
      this.wave = sv("g", {}, this.lvl);
      let dd = "M0 0"; for (let x = 0; x < 240; x += 24) dd += " q6 -5 12 0 t12 0"; dd += " V170 H0 Z";
      sv("path", { d: dd, fill: LIME }, this.wave);
      sv("rect", { x: 52, y: 6, width: 56, height: 148, rx: 28, fill: "none", class: "v-edge", "stroke-width": 3 }, svg);
      sv("rect", { x: 62, y: 20, width: 6, height: 44, rx: 3, fill: "#fff", opacity: .08 }, svg);
    },
    update(c) {
      this.lvl.style.transform = `translateY(${6 + 148 * (1 - c.pct)}px)`;
      if (c.changed) {
        anim(this.wave, [{ transform: "translateX(0)" }, { transform: "translateX(-48px)" }], { duration: 700, iterations: 3 });
        for (let k = 0; k < 3; k++) { const b = sv("circle", { cx: 68 + k * 12, cy: 150, r: 2.4, fill: "#d9f2b8" }, this.svg);
          const a = anim(b, [{ transform: "translateY(0)", opacity: .9 }, { transform: `translateY(-${40 + k * 12}px)`, opacity: 0 }], { duration: 1200, delay: k * 150 }); if (a) a.onfinish = () => b.remove(); else b.remove(); }
      }
    },
  },
  hourglass: {
    mount(svg) {
      const glass = "M42 14 C42 52 76 66 77 80 C76 94 42 108 42 146 L118 146 C118 108 84 94 83 80 C84 66 118 52 118 14 Z";
      sv("path", { d: glass, class: "v-glass2" }, svg);
      this.g = sv("g", {}, svg); this.pills = new Map();
      sv("path", { d: glass, fill: "none", class: "v-edge2", "stroke-width": 2 }, svg);
      for (const y of [6, 146]) sv("rect", { x: 34, y, width: 92, height: 8, rx: 2, fill: LIME }, svg);
    },
    update(c) {
      const shown = c.items.slice(0, 12), keep = new Set(shown.map((t) => t.id));
      for (const [id, g] of this.pills) if (!keep.has(id)) { g.remove(); this.pills.delete(id); }
      let ti = 0, bi = 0;
      shown.forEach((t, i) => {
        let g = this.pills.get(t.id);
        if (!g) { g = sv("g", { class: "v-pill" }, this.g); pill(g, PCOL[t.priority]); this.pills.set(t.id, g); }
        const p = t.done ? HG_BOT[bi++] : HG_TOP[ti++], to = `translate(${p[0]}px,${p[1]}px) rotate(${(i * 37) % 60 - 30}deg)`;
        g.querySelector(".pc").setAttribute("fill", t.done ? LIME : PCOL[t.priority]);
        if (t.id === c.changed && t.done && g.style.transform) {
          const from = g.style.transform; g.style.transition = "none";
          anim(g, [{ transform: from }, { transform: "translate(80px,80px) rotate(90deg)", offset: .4 }, { transform: to }], { duration: 900, easing: "ease-in" });
          g.style.transform = to; requestAnimationFrame(() => (g.style.transition = ""));
        } else g.style.transform = to;
      });
    },
  },
  gauge: {
    mount(svg) {
      sv("circle", { cx: 80, cy: 88, r: 70, class: "v-dial", stroke: LIME, "stroke-width": 3 }, svg);
      for (const [a, b, col] of [[0, .35, LIME], [.35, .7, "#e5a00d"], [.7, 1, "#ef5350"]]) sv("path", { d: arcD(80, 88, 56, gAng(a), gAng(b)), fill: "none", stroke: col, "stroke-width": 7 }, svg);
      for (let k = 0; k <= 20; k++) { const a = gAng(k / 20) * Math.PI / 180, r1 = k % 5 ? 47 : 44;
        sv("line", { x1: 80 + Math.cos(a) * r1, y1: 88 + Math.sin(a) * r1, x2: 80 + Math.cos(a) * 50, y2: 88 + Math.sin(a) * 50, stroke: k % 5 ? "#555" : "#bbb", "stroke-width": k % 5 ? 1 : 2 }, svg); }
      sv("rect", { x: 75, y: 8, width: 10, height: 12, fill: "#5a5a5a" }, svg);
      sv("rect", { x: 70, y: 5, width: 20, height: 5, fill: LIME }, svg);
      this.needle = sv("g", { class: "v-needle" }, svg);
      sv("path", { d: "M70 86 L124 87.2 L124 88.8 L70 90 Z", class: "v-needle-p" }, this.needle);
      sv("circle", { cx: 80, cy: 88, r: 6, fill: LIME }, svg);
      this.txt = sv("text", { x: 80, y: 128, "text-anchor": "middle", class: "v-txt" }, svg);
    },
    update(c) {
      this.needle.style.transform = `rotate(${gAng(c.pct)}deg)`;
      this.txt.textContent = Math.round(c.pct * 100) + "%";
      const t = c.items.find((x) => x.id === c.changed); if (t && t.done) puff(this.svg, 80, 4, 6);
    },
  },
  blocks: {
    mount(svg) { for (const [i, j] of TILES) sv("polygon", { points: boxPts(i, j, 0).top, class: "v-tile" }, svg); this.g = sv("g", {}, svg); },
    update(c) {
      this.g.replaceChildren();
      c.items.slice(0, 9).forEach((t, i) => {
        const [ti, tj] = TILES[i], h = t.done ? 2 : { 1: 38, 2: 26, 3: 16 }[t.priority], b = boxPts(ti, tj, h), col = t.done ? ["#84c03c30", "#84c03c20", "#84c03c18"] : SH[t.priority];
        const g = sv("g", { class: "v-block" }, this.g), st = t.done ? { stroke: LIME, "stroke-dasharray": "3 2" } : { stroke: "#0e0e0e" };
        sv("polygon", { points: b.left, fill: col[1], ...st }, g); sv("polygon", { points: b.right, fill: col[2], ...st }, g); sv("polygon", { points: b.top, fill: col[0], ...st }, g);
        if (t.id === c.changed) anim(g, t.done ? [{ transform: "scaleY(8)", opacity: .5 }, { transform: "scaleY(1)", opacity: 1 }] : [{ transform: "translateY(-16px)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 450, easing: "cubic-bezier(.3,1.4,.5,1)" });
      });
    },
  },
  rings: {
    mount(svg) {
      this.r = [];
      [[66, LIME], [50, "#ef5350"], [34, "#5b9cff"]].forEach(([r, col]) => {
        sv("circle", { cx: 80, cy: 80, r, fill: "none", stroke: col, "stroke-opacity": .16, "stroke-width": 13 }, svg);
        this.r.push(sv("circle", { cx: 80, cy: 80, r, fill: "none", stroke: col, "stroke-width": 13, "stroke-linecap": "round", pathLength: 100, "stroke-dasharray": "100 100", transform: "rotate(-90 80 80)", class: "v-ring" }, svg));
      });
    },
    update(c) { [c.pct, c.hiFrac, c.tFrac].forEach((v, k) => (this.r[k].style.strokeDashoffset = 100 - Math.max(v * 100, .01))); },
  },
};

// ---------- moments: tick burst, day-complete celebration ----------
let burstN = 0;
function burstAt(el) {
  if (REDUCE.matches || !el) return;
  const r = el.getBoundingClientRect(); if (!r.width) return;
  const img = new Image(120, 120);
  img.className = "burst"; img.alt = ""; img.decoding = "async";
  img.style.left = r.left + r.width / 2 - 60 + "px"; img.style.top = r.top + r.height / 2 - 69 + "px";
  img.src = `${MEDIA.burst}#${++burstN}`;
  document.body.appendChild(img); setTimeout(() => img.remove(), 950);
}
function celebrate(k, gain) {
  const dlg = $("#doneDlg"), s = dayStats(k), st = streak();
  $("#ddImg").src = `${MEDIA.done}#${Date.now()}`;
  $("#ddSub").textContent = `All ${s.n} ${s.n === 1 ? "task" : "tasks"} done.${st > 1 ? ` That's ${st} days in a row.` : ""}`;
  $("#ddXp").textContent = `+${gain} XP`; $("#ddLvl").textContent = `Level ${levelOf(totalXp())} · ${totalXp()} XP`;
  if (!dlg.open) dlg.showModal();
}
$("#ddClose").addEventListener("click", () => $("#doneDlg").close());
$("#ddNext").addEventListener("click", () => { $("#doneDlg").close(); go(addDays(sel, 1)); });

// today page events
$("#tdChips").addEventListener("click", (e) => { const b = e.target.closest("button[data-cat]"); if (!b) return; tdCat = b.dataset.cat; renderToday(); });
$("#tdQa").addEventListener("submit", (e) => {
  e.preventDefault();
  const raw = $("#tdQaIn").value.trim(); if (!raw) return;
  const [title, p] = parsePri(raw, settings.defPri || 2);
  const t = addTask(title, "", p, sel, { category: tdCat || settings.defCat || null }); render(); tourDid("add", t.id);
  toast(`Added: ${short(title, 30)}`, { xp: `${PRI[p]} · +${XPP[p]}` });
  $("#tdQaIn").value = "";
});
$("#tdAdd").addEventListener("click", () => openLog());
// ---------- phone keyboard ----------
const isTyping = (el) => el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !/^(checkbox|radio|button|submit|date|time|range|color|file)$/.test(el.type)) || el.isContentEditable);
const narrow = matchMedia("(max-width: 767px)");
document.addEventListener("focusin", (e) => { if (narrow.matches && isTyping(e.target)) document.documentElement.classList.add("kb"); });
document.addEventListener("focusout", () => setTimeout(() => { if (!isTyping(document.activeElement)) document.documentElement.classList.remove("kb"); }, 60));
if (window.visualViewport) {
  // iPhone keeps the page height when the keyboard opens; measure the gap so the add box can sit on the keyboard
  let kbRaf = 0;
  const kb = () => { kbRaf = 0; const v = visualViewport, gap = Math.max(0, Math.round(innerHeight - v.height - v.offsetTop)); document.documentElement.style.setProperty("--kb", (gap > 80 ? gap : 0) + "px"); };
  const queue = () => { if (!kbRaf) kbRaf = requestAnimationFrame(kb); };
  visualViewport.addEventListener("resize", queue, { passive: true }); visualViewport.addEventListener("scroll", queue, { passive: true });
}
$("#tdBring").addEventListener("click", bringUnfinished);
$("#tdSample").addEventListener("click", loadSample);

// ---------- week: the pill organiser ----------
function renderOrganiser(start) {
  const td = today(); let h = "";
  for (let i = 0; i < 7; i++) {
    const k = addDays(start, i), s = dayStats(k), full = s.n && !s.left, cls = [full ? "full" : s.n ? "part" : "none", k === td ? "today" : "", k === sel ? "sel" : ""].join(" ");
    const lbl = `${fmt(k, { weekday: "long", day: "numeric", month: "long" })}: ${s.n ? `${s.dn} of ${s.n} done` : "no tasks"}`;
    h += `<button type="button" class="org-c ${cls}" data-day="${k}" aria-label="${esc(lbl)}"><span class="org-lid">${full ? "✓" : ""}</span><span class="org-box"><i style="height:${s.n ? (s.dn / s.n) * 100 : 0}%"></i><b>${s.n ? `${s.dn}/${s.n}` : "–"}</b></span><span class="org-d">${esc(fmt(k, { weekday: "narrow" }))}</span></button>`;
  }
  $("#wkOrg").innerHTML = h;
}
$("#wkOrg").addEventListener("click", (e) => { const b = e.target.closest(".org-c"); if (b) { sel = b.dataset.day; location.hash = "#overview"; } });

// ---------- insights: 15-week heatmap ----------
function heatmapHTML() {
  const td = today(), start = addDays(weekStartOf(td), -7 * 14); let cells = "";
  for (let i = 0; i < 105; i++) {
    const k = addDays(start, i), s = dayStats(k);
    const lvl = k > td ? "fut" : !s.n ? "l0" : !s.left ? "l3" : s.dn / s.n >= 0.5 ? "l2" : "l1";
    cells += `<i class="${lvl}${k === td ? " now" : ""}" title="${esc(fmt(k, { weekday: "short", day: "numeric", month: "short" }))}: ${s.n ? `${s.dn}/${s.n}` : "no tasks"}"></i>`;
  }
  const names = settings.weekStart === 1 ? ["M", "", "W", "", "F", "", "S"] : ["S", "", "T", "", "T", "", "S"];
  return `<div class="card kpi wide heat"><small>Last 15 weeks</small><div class="hm"><div class="hm-d" aria-hidden="true">${names.map((n) => `<span>${n}</span>`).join("")}</div><div class="hm-g" role="img" aria-label="Daily completion for the last 15 weeks">${cells}</div></div><div class="hm-k"><span>Less</span><i class="l0"></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><span>All done</span></div></div>`;
}

// ---------- sign-in: Task Engine train (still frame first, animation once the page has loaded) ----------
function loadTrain() {
  for (const img of document.querySelectorAll(".train-img")) {
    if (!img.offsetParent || img.dataset.on) continue;
    img.dataset.on = "1"; img.src = MEDIA.trainPoster;
    const go2 = () => { if (!REDUCE.matches) { const big = new Image(); big.onload = () => (img.src = MEDIA.train); big.src = MEDIA.train; } };
    if (document.readyState === "complete") setTimeout(go2, 300); else addEventListener("load", () => setTimeout(go2, 300), { once: true });
  }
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
  renderOrganiser(start);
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
  $("#insights").innerHTML = heatmapHTML() + `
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
  $("#sVib").checked = !!settings.vibrate; $("#sTheme").value = settings.theme; $("#sVis").value = settings.visual || "auto"; $("#sDensity").value = settings.density;
  $("#clearRow").hidden = !isLocal(); $("#signOut2").closest(".frow2").hidden = isLocal(); $("#signInRow").hidden = !guest;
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
  render(); toast("Sample day loaded. Tick a task to see it react.");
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
  const acts = [["Log a new task", "N", () => openLog()], ["Go to today", "T", () => go(today())],
    ["Today", "", () => (location.hash = "#overview")], ["Tasks", "", () => (location.hash = "#tasks")], ["Week", "", () => (location.hash = "#week")], ["Routines", "", () => (location.hash = "#routines")], ["Insights", "", () => (location.hash = "#insights")], ["Settings", "", () => (location.hash = "#settings")],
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
  cal.start = cal.end = $("#fDay").value; cal.mode = "one"; cal.pending = null; $("#fWd").checked = false;
  $("#calMode").hidden = !!task;   // an existing task lives on one day
  $("#fTime").value = t.due_time || "";
  $("#fPri").value = String(task ? t.priority : priority || settings.defPri || 2);
  $("#fCat").value = task ? t.category || "" : catFilter || settings.defCat || "";
  $("#fEst").value = t.estimate_min && $(`#fEst option[value="${t.estimate_min}"]`) ? String(t.estimate_min) : "";
  const r = task?.series_id ? routines.get(task.series_id) : null, live = !!(r && r.active);
  $("#repPick").hidden = live; $("#repOn").hidden = !live; $("#fRep").value = "";
  if (live) $("#repState").textContent = `↻ ${repText(r)}, since ${fmt(r.start_day, { day: "numeric", month: "short" })}.`;
  weeklyLabel();
  $("#fSave").textContent = task ? "Save" : "Add task";
  paintPri(); openCal(false); paintCal();
  setExtras(!!(task && (t.description || t.due_time || t.category || t.estimate_min || t.series_id)));
  $("#fDel").hidden = !task; $("#againWrap").hidden = !!task;
  $("#logDlg").showModal();
  setTimeout(() => { const i = $("#fTitle"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 30);
}
$("#fDay").addEventListener("change", weeklyLabel);
// ---------- date picker in the task window: one day, or drag across several days ----------
const MAX_RANGE = 62;
const cal = { start: null, end: null, month: null, mode: "one", pending: null, drag: null };
const rangeDays = () => { if (!cal.start) return []; const out = []; let k = cal.start; const wd = $("#fWd").checked && cal.end !== cal.start;
  while (k <= cal.end) { const g = parse(k).getDay(); if (!wd || (g !== 0 && g !== 6)) out.push(k); k = addDays(k, 1); } return out; };
const multi = () => cal.start && cal.end && cal.end !== cal.start;
function setRange(a, b) {
  let [x, y] = a <= b ? [a, b] : [b, a];
  if ((parse(y) - parse(x)) / 864e5 + 1 > MAX_RANGE) { if (a <= b) y = addDays(x, MAX_RANGE - 1); else x = addDays(y, -(MAX_RANGE - 1)); toast(`Up to ${MAX_RANGE} days at a time`); }
  cal.start = x; cal.end = y; $("#fDay").value = x; weeklyLabel(); paintCal();
}
function chipText() {
  if (!cal.start) return "Pick a day";
  if (!multi()) { const t = today(); return cal.start === t ? "Today" : cal.start === addDays(t, 1) ? "Tomorrow" : cal.start === addDays(t, -1) ? "Yesterday" : fmt(cal.start, { weekday: "short", day: "numeric", month: "short" }); }
  const a = parse(cal.start), b = parse(cal.end), same = a.getMonth() === b.getMonth();
  const span = same ? `${a.getDate()}–${fmt(cal.end, { day: "numeric", month: "short" })}` : `${fmt(cal.start, { day: "numeric", month: "short" })} – ${fmt(cal.end, { day: "numeric", month: "short" })}`;
  const n = rangeDays().length; return `${span} · ${n} day${n === 1 ? "" : "s"}`;
}
function paintCal() {
  const chip = $("#dateChip"); $("#dateChipTxt").textContent = chipText(); chip.classList.toggle("multi", !!multi());
  // repeating and several days don't mix: one or the other
  $("#fRep").disabled = !!multi(); $("#repNote").hidden = !multi();
  $("#fSave").textContent = editing ? "Save" : multi() ? `Add to ${rangeDays().length} days` : "Add task";
  if ($("#calPop").hidden) return;
  const m = parse(cal.month), first = keyOf(new Date(m.getFullYear(), m.getMonth(), 1)), td = today();
  $("#calMonth").textContent = m.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
  const start = addDays(first, -((parse(first).getDay() - settings.weekStart + 7) % 7));
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  $("#calDow").innerHTML = Array.from({ length: 7 }, (_, i) => `<span>${names[(settings.weekStart + i) % 7]}</span>`).join("");
  const wd = $("#fWd").checked && multi(); let h = "";
  for (let i = 0; i < 42; i++) {
    const k = addDays(start, i), d = parse(k), inR = cal.start && k >= cal.start && k <= cal.end;
    const cls = ["cal-d", d.getMonth() !== m.getMonth() && "out", k === td && "now", inR && "in", k === cal.start && "first", k === cal.end && "last", inR && wd && (d.getDay() === 0 || d.getDay() === 6) && "skip"].filter(Boolean).join(" ");
    h += `<button type="button" class="${cls}" data-k="${k}" aria-pressed="${!!inR}" aria-label="${esc(fmt(k, { weekday: "long", day: "numeric", month: "long" }))}"><span>${d.getDate()}</span></button>`;
  }
  $("#calGrid").innerHTML = h;
  $("#wdWrap").hidden = !multi();
  $("#calTip").textContent = cal.mode === "range" ? (cal.pending ? "Now tap the last day (or drag)." : "Tap the first day, then the last. Or drag across them.") : "Tap a day. To add the task to several days, drag across them.";
  $("#calSum").innerHTML = multi() ? `Adds this task to <b>${rangeDays().length} days</b>: ${esc(fmt(cal.start, { weekday: "short", day: "numeric", month: "short" }))} to ${esc(fmt(cal.end, { weekday: "short", day: "numeric", month: "short" }))}.` : `<b>${esc(fmt(cal.start, { weekday: "long", day: "numeric", month: "long" }))}</b>`;
  document.querySelectorAll("#calMode [data-m]").forEach((b) => b.setAttribute("aria-checked", b.dataset.m === cal.mode));
}
function openCal(open) {
  $("#calPop").hidden = !open; $("#dateChip").setAttribute("aria-expanded", open);
  if (open) { cal.month = (cal.start || sel).slice(0, 8) + "01"; document.activeElement?.blur?.(); paintCal(); }
}
$("#dateChip").addEventListener("click", () => openCal($("#calPop").hidden));
$("#calDone").addEventListener("click", () => { openCal(false); $("#dateChip").focus(); });
const shiftMonth = (n) => { const m = parse(cal.month); cal.month = keyOf(new Date(m.getFullYear(), m.getMonth() + n, 1)); paintCal(); };
$("#calPrev").addEventListener("click", () => shiftMonth(-1));
$("#calNext").addEventListener("click", () => shiftMonth(1));
$("#fWd").addEventListener("change", paintCal);
$("#calMode").addEventListener("click", (e) => { const b = e.target.closest("[data-m]"); if (!b) return; cal.mode = b.dataset.m; cal.pending = null; if (cal.mode === "one" && cal.start) setRange(cal.start, cal.start); else paintCal(); });
// pointer: press on a day, drag to another, let go. Works the same for finger, pen and mouse.
const dayAt = (x, y) => document.elementFromPoint(x, y)?.closest?.("#calGrid .cal-d")?.dataset.k;
$("#calGrid").addEventListener("pointerdown", (e) => {
  const k = e.target.closest(".cal-d")?.dataset.k; if (!k || editing && e.button !== 0) return;
  e.preventDefault(); cal.drag = { from: k, moved: false, id: e.pointerId };
  $("#calGrid").setPointerCapture?.(e.pointerId); $("#calPop").classList.add("dragging");
});
$("#calGrid").addEventListener("pointermove", (e) => {
  if (!cal.drag || editing) return; const k = dayAt(e.clientX, e.clientY);
  if (!k || (k === cal.drag.from && !cal.drag.moved)) return;
  if (k !== cal.end || k !== cal.start) { cal.drag.moved = true; cal.mode = "range"; cal.pending = null; setRange(cal.drag.from, k); }
});
const endDrag = (e) => {
  if (!cal.drag) return; const d = cal.drag; cal.drag = null; $("#calPop").classList.remove("dragging");
  if (d.moved) { try { navigator.vibrate?.(8); } catch (_) {} return; }
  pickDay(d.from);
};
$("#calGrid").addEventListener("pointerup", endDrag);
$("#calGrid").addEventListener("pointercancel", () => { cal.drag = null; $("#calPop").classList.remove("dragging"); });
// keyboard (Enter/Space on a day) and plain taps
$("#calGrid").addEventListener("click", (e) => { if (e.detail === 0) { const k = e.target.closest(".cal-d")?.dataset.k; if (k) pickDay(k); } });
function pickDay(k) {
  if (cal.mode === "range" && !editing) {
    if (cal.pending && cal.pending !== k) { setRange(cal.pending, k); cal.pending = null; paintCal(); return; }
    cal.pending = k; setRange(k, k); return;
  }
  setRange(k, k);
  if (parse(k).getMonth() !== parse(cal.month).getMonth()) { cal.month = k.slice(0, 8) + "01"; paintCal(); }
  setTimeout(() => openCal(false), 160);   // one day picked: close, back to the title
}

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
  const days = rangeDays();
  if (days.length > 1) {
    for (const d of days) addTask(f.title, f.description, f.priority, d, { category: f.category, estimate_min: f.estimate_min, due_time: f.due_time });
    render();
    toast(`Added to ${days.length} days: ${fmt(days[0], { day: "numeric", month: "short" })} to ${fmt(days[days.length - 1], { day: "numeric", month: "short" })}`, { xp: `${PRI[f.priority]} · +${XPP[f.priority]} each` });
    if (again) { $("#fTitle").value = ""; $("#fDesc").value = ""; $("#fTime").value = ""; $("#fTitle").focus(); } else $("#logDlg").close();
    return;
  }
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
  if (!isLocal()) {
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
  if (!isLocal()) {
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
    if (isLocal()) saveLocal();
    else {
      if (rows.length) { const { error } = await sb.from("tasks").upsert(rows.map(dbRow), { onConflict: "series_id,day", ignoreDuplicates: true }); if (error) throw error; }
      for (const r of ups) { const { error } = await sb.from("routines").update({ generated_until: r.generated_until }).eq("id", r.id); if (error) throw error; }
      if (rows.length) await reload(true); // another device may have made the same copies first
    }
    render();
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
$("#bannerX").addEventListener("click", () => { if (guest && !guestOff && tasks.size) guestOff = true; else bannerOff = true; renderTop(); });
$("#bannerAct").addEventListener("click", () => bannerFn && bannerFn());
$("#avatarBtn").addEventListener("click", (e) => { e.stopPropagation(); const m = $("#acctMenu"); m.hidden = !m.hidden; $("#avatarBtn").setAttribute("aria-expanded", !m.hidden); });
$("#moreBtn").addEventListener("click", (e) => { e.stopPropagation(); const s = $("#moreSheet"); s.hidden = !s.hidden; $("#moreBtn").setAttribute("aria-expanded", !s.hidden); });
document.addEventListener("click", (e) => {
  if (!e.target.closest("#acctMenu, #avatarBtn")) $("#acctMenu").hidden = true;
  if (!e.target.closest("#moreSheet, #moreBtn")) $("#moreSheet").hidden = true;
});
document.querySelectorAll("input[name=theme]").forEach((r) => r.addEventListener("change", () => { settings.theme = r.value; saveSettings(); applyTheme(); }));
$("#dlgX").addEventListener("click", () => $("#logDlg").close());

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
for (const list of [$("#todo"), $("#tdList"), $("#tdNext")]) {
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
setFrom("#sPri", "defPri", Number); setFrom("#sCat", "defCat"); setFrom("#sWeek", "weekStart", Number); setFrom("#sVib", "vibrate"); setFrom("#sTheme", "theme"); setFrom("#sDensity", "density"); setFrom("#sVis", "visual");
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
    if ($("#app").hidden) return;
    e.preventDefault(); if ($("#cmdk").open) $("#cmdk").close(); else openCmd(); return;
  }
  if ($("#app").hidden || $("#logDlg").open || $("#cmdk").open || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "Escape") { $("#acctMenu").hidden = true; $("#moreSheet").hidden = true; return; }
  if (e.target.closest("input, textarea, select")) return;
  if (e.key === "n" || e.key === "N") { e.preventDefault(); openLog(); }
  else if (e.key === "/") { e.preventDefault(); openCmd(); }
  else if (e.key === "?") { e.preventDefault(); location.hash = "#help"; }
  else if (e.key === "ArrowLeft") go(addDays(sel, -1));
  else if (e.key === "ArrowRight") go(addDays(sel, 1));
  else if (e.key === "t" || e.key === "T") go(today());
});

let lastDay = today();
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  if (today() !== lastDay) { if (sel === lastDay) sel = today(); lastDay = today(); render(); runRoutines(); }
  if (!DEMO && uid) reload();
  nudgeSoon(2500);
});
addEventListener("online", () => { if (!DEMO && uid) { setSync("live"); reload(); } });
addEventListener("offline", () => { if (!isLocal()) setSync("offline"); });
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
    for (const t of old.values()) if (t.demo) tasks.set(t.id, t);
    for (const id of inflight.keys()) { const t = old.get(id); if (t) tasks.set(id, t); else tasks.delete(id); } // unsaved local changes win
    render();
    setSync(navigator.onLine ? "live" : "offline");
    saveCache();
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
      render();
    })
    .subscribe((status) => {
      if (status === "SUBSCRIBED") setSync("live");
      else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") setSync(navigator.onLine ? "error" : "offline");
    });
}
async function startCloud(user) {
  uid = user.id; guest = false; clearPending();
  $("#auth").hidden = true; $("#app").hidden = false; $("#signOut").hidden = false; $("#signIn").hidden = true;
  showWho(user, user.user_metadata?.username || "");
  loadProfile(user);
  setSync("connecting");
  if (cacheUid() !== uid) { tasks = new Map(); routines = new Map(); }
  syncing = !tasks.size;   // nothing saved on this device yet: show the loader until the first fetch lands
  route();
  try { await moveGuestTasks(); await reload(); } finally { if (syncing) { syncing = false; render(); } }
  subscribe(); maybeTour(user);
}

// ---------- guest: use Dose first, add an email later ----------
const guestOn = () => { try { return localStorage.getItem(G_ON) === "1"; } catch (e) { return false; } };
const guestCount = () => { try { return JSON.parse(localStorage.getItem(G_TASKS) || "[]").length; } catch (e) { return 0; } };
function startGuest(focus) {
  guest = true; uid = null; clearPending();
  try { localStorage.setItem(G_ON, "1"); } catch (e) {}
  tasks = new Map(); routines = new Map(); loadLocal();
  $("#auth").hidden = true; $("#app").hidden = false; $("#signOut").hidden = true; $("#signIn").hidden = false;
  $("#acctEmail").textContent = $("#sEmail").textContent = "Not signed in"; $("#acctEmail").title = ""; $("#avatarTxt").textContent = "D"; $("#phoneRow").hidden = true;
  setSync("demo"); $("#sync").title = "Saved on this device only";
  route(); runRoutines(); idleMedia(); nudgeSoon();
  if (focus && page === "overview") $("#tdQaIn").focus();   // straight to typing, like a notes app
  maybeTour(null);
}
// ---------- first-time tour ----------
// Learning by doing: add a real task, tick it, then three short pointers. To change the tour, edit STEPS.
//   at    the control to light up (first visible match)     live  the control works during this step
//   on    the action that moves the tour on by itself       skip  leave this step out when it returns true
const touch = matchMedia("(pointer: coarse)"), seen = (el) => el && el.getClientRects().length;
const STEPS = [
  { at: () => ["#tdQaIn"], live: true, on: "add", t: () => "This is where you add tasks",
    p: () => `Try typing one and press ${touch.matches ? "Done" : "Enter"}, or just press Next to see an example. It's only practice: nothing here is saved.` },
  { at: () => [`.today .task[data-id="${tour.id}"] .row`], live: true, on: "done",
    t: () => (touch.matches ? "Finished it? Tap the box" : "Finished it? Click the box"),
    p: () => (touch.matches ? "Try it on this practice task. On your own tasks, tap the name to edit, or swipe left to delete." : "Try it on this practice task. On your own tasks, click the name to edit or delete.") },
  { at: () => [".daypick"], t: () => "Each day has its own list", p: () => `Use the arrows for yesterday and tomorrow, or ${touch.matches ? "tap" : "click"} the date to jump to any day.` },
  { at: () => ["#fab", "#logBtn"], t: () => "Want a time, category or repeat?", p: () => "This opens the full form. You can also add one task to several days at once." },
  { at: () => [".tabbar", "#rail"], t: () => (seen($(".tabbar")) ? "The rest is down here" : "The rest is in this menu"),
    p: () => (seen($(".tabbar")) ? "Tasks is your full list, Week shows seven days, and More has routines, insights and Help, where you can replay this tour. Your practice task is cleared now." : "Tasks, Week, Routines and Insights are at the top. Help is at the bottom, and you can replay this tour from there. Your practice task is cleared now."), btn: () => "Start using Dose" },
];
const T_GUEST = "dose.tour.guest";
let tour = null;
// Tasks made during the tour are practice: they carry demo: true, are never written anywhere, and go when it ends.
function startTour() {
  if (tour) return;
  if (page !== "overview") { history.replaceState(null, "", "#overview"); route(); }
  tdCat = ""; sel = today(); render();
  tour = { i: -1, id: null, raf: 0, last: "" };
  document.documentElement.classList.add("touring"); $("#tour").hidden = false;
  tourNext(); tourFrame();
}
function tourNext() {
  if (!tour) return;
  clearTimeout(tour.wait); tour.wait = 0;
  do tour.i++; while (STEPS[tour.i]?.skip?.());
  const s = STEPS[tour.i]; if (!s) return endTour();
  $("#trT").textContent = s.t(); $("#trP").textContent = s.p(); $("#trNext").textContent = s.btn ? s.btn() : "Next";
  $("#trN").textContent = `${tour.i + 1} of ${STEPS.length}`; $("#trHole").classList.toggle("shut", !s.live);
  $("#trNext").className = "btn " + (s.on === "done" ? "btn-ghost" : "btn-brand");   // when there's something to try, let that stand out
  $("#trSkip").hidden = tour.i === STEPS.length - 1;
  const c = $("#trCard"); c.classList.remove("in"); void c.offsetWidth; c.classList.add("in");
  if (s.on === "add") { if (!touch.matches) $("#tdQaIn").focus({ preventScroll: true }); }
  else { document.activeElement?.blur(); $("#trNext").focus({ preventScroll: true }); }
  tourTarget()?.scrollIntoView({ block: "center" });
}
const tourTarget = () => { for (const q of STEPS[tour.i].at()) { const el = [...document.querySelectorAll(q)].find(seen); if (el) return el; } return null; };
// Follows the control every frame, so the spotlight stays right when the keyboard opens, the list moves or the phone turns.
function tourFrame() {
  if (!tour) return;
  tour.raf = requestAnimationFrame(tourFrame);
  const el = tourTarget(), v = window.visualViewport, W = innerWidth, H = innerHeight, vt = v ? v.offsetTop : 0, vh = v ? v.height : H;
  const r = el ? el.getBoundingClientRect() : { left: W / 2, top: vh / 3, width: 0, height: 0 }, pd = 5;
  const x = Math.max(3, r.left - pd), y = Math.max(3, r.top - pd), w = Math.min(W - 3, r.left + r.width + pd) - x, h = Math.min(H - 3, r.top + r.height + pd) - y;
  const c = $("#trCard"), cw = c.offsetWidth, ch = c.offsetHeight, key = [x, y, w, h, cw, ch, vt, vh, W].map(Math.round).join();
  if (key === tour.last) return; tour.last = key;
  const put = (e, l, t, ww, hh) => { e.style.left = l + "px"; e.style.top = t + "px"; if (ww != null) { e.style.width = Math.max(0, ww) + "px"; e.style.height = Math.max(0, hh) + "px"; } };
  put($("#trHole"), x, y, w, h);
  const [a, b, d, e] = $("#trBlock").children; put(a, 0, 0, W, y); put(b, 0, y + h, W, H - y - h); put(d, 0, y, x, h); put(e, x + w, y, W - x - w, h);
  const side = h > vh * .5, gap = 16;                                         // a tall control (the laptop menu): card goes beside it
  const cx = side ? x + w + gap : x + w / 2 - cw / 2, below = y + h / 2 < vt + vh / 2;
  const cy = side ? vt + vh / 2 - ch / 2 : below ? y + h + gap : y - ch - gap;
  put(c, Math.min(Math.max(12, cx), W - cw - 12), Math.min(Math.max(vt + 8, cy), vt + vh - ch - 8));
}
function tourDid(what, id) {   // called when a task is added or ticked
  if (!tour || tour.wait || STEPS[tour.i].on !== what) return;
  if (what === "add") tour.id = id;
  // leave a moment to enjoy the tick; and someone already typing a second task is really using Dose: step aside and keep what they typed
  tour.wait = setTimeout(() => (what === "add" && ($("#tdQaIn").value || demos().length > 1) ? endTour(true) : tourNext()), what === "done" ? 1000 : 500);
}
const demos = () => [...tasks.values()].filter((t) => t.demo);
function endTour(keep) {
  if (!tour) return;
  cancelAnimationFrame(tour.raf); clearTimeout(tour.wait); tour = null;
  $("#tour").hidden = true; document.documentElement.classList.remove("touring"); $("#toast").classList.remove("on");
  for (const t of demos()) { if (keep === true) { delete t.demo; write(t.id, () => sb.from("tasks").insert(dbRow(t))); } else tasks.delete(t.id); }
  holdUntil = 0;
  if (!$("#app").hidden) markTour();
  render(); nudgeSoon();
}
// "Seen" is kept with the account, so a second device doesn't show the tour again.
function markTour() {
  try { localStorage.setItem(uid ? "dose.tour." + uid : T_GUEST, "1"); } catch (e) {}
  if (uid && sb) sb.auth.updateUser({ data: { tour_seen: true } }).catch(() => {});
}
function maybeTour(user) {   // only for someone new: never seen it, and nothing in their list yet
  let g = null, mine = null;
  try { g = localStorage.getItem(T_GUEST); mine = user && localStorage.getItem("dose.tour." + user.id); if (user) localStorage.removeItem(T_GUEST); } catch (e) { return; }
  if (user && g && !user.user_metadata?.tour_seen) return markTour();          // took it before signing in
  if (g || mine || user?.user_metadata?.tour_seen || $("#app").hidden) return;
  if (tasks.size || routines.size) return void setTimeout(inviteTour, 1500);   // used Dose before the tour existed: ask, don't interrupt
  if (user && $("#sync").dataset.s === "error" || user && !navigator.onLine) return;   // list didn't load: can't tell if they're new
  startTour();
}
function inviteTour(tries = 0) {   // asked once per account, whatever they answer
  if ($("#app").hidden || tour) return;
  if (document.hidden || document.querySelector("dialog[open]") || Date.now() - lastTouch < 3000 || document.activeElement?.value) return void (tries < 40 && setTimeout(inviteTour, 3000, tries + 1));
  markTour(); $("#invDlg").showModal();
}
$("#ivGo").addEventListener("click", () => { $("#invDlg").close(); startTour(); });
$("#ivNo").addEventListener("click", () => $("#invDlg").close());
$("#trNext").addEventListener("click", () => {
  if (tour?.wait) return;
  if (tour && STEPS[tour.i].on === "add" && !tour.id) { const t = addTask("Example: drink a glass of water", "", 2, sel); render(); return tourDid("add", t.id); }
  tourNext();
});
$("#trSkip").addEventListener("click", () => endTour());
document.addEventListener("click", (e) => { if (tour && e.target.closest(".task .bd")) { e.preventDefault(); e.stopPropagation(); } }, true);   // no editing during practice
$("#tourAgain").addEventListener("click", () => startTour());
addEventListener("hashchange", () => { if (tour && page !== "overview") endTour(); });
addEventListener("keydown", (e) => {   // Esc leaves the tour; page shortcuts wait until it's over
  if (!tour) return;
  if (e.key === "Escape") { e.preventDefault(); endTour(); }
  e.stopPropagation();
}, true);

// Reminder to save: at most 3 a day and 3 hours apart, only when there is something to lose,
// and never while someone is typing, tapping or looking at another window.
const NUDGE = "dose.nudge.v1", NUDGE_MAX = 3, NUDGE_GAP = 3 * 36e5, NUDGE_IDLE = 4000;
let lastTouch = 0, nudgeT = 0;
for (const ev of ["keydown", "pointerdown"]) document.addEventListener(ev, () => { lastTouch = Date.now(); }, true);
function nudgeSoon(ms = 5000) { if (guest) { clearTimeout(nudgeT); nudgeT = setTimeout(nudge, ms); } }
function nudge() {
  if (!guest || document.hidden || !tasks.size) return;
  let s = {}; try { s = JSON.parse(localStorage.getItem(NUDGE) || "{}") || {}; } catch (e) { return; }
  const n = s.day === today() ? s.n : 0;
  if (n >= NUDGE_MAX || Date.now() - (s.at || 0) < NUDGE_GAP) return;
  if (!s.at && tasks.size < 3) return;                       // very first time: let them try Dose before asking
  if (tour || document.querySelector("dialog[open]") || Date.now() - lastTouch < NUDGE_IDLE || document.activeElement?.value) return nudgeSoon();
  try { localStorage.setItem(NUDGE, JSON.stringify({ day: today(), n: n + 1, at: Date.now() })); } catch (e) { return; }
  const c = tasks.size;
  $("#svSub").textContent = `Your ${c === 1 ? "task is" : `${c} tasks are`} only in this browser. If its data gets cleared, they can't be recovered. Add your email to save them and see them on any device.`;
  $("#svErr").hidden = true; $("#saveDlg").showModal();
}
setInterval(nudge, 6e4);
$("#svLater").addEventListener("click", () => $("#saveDlg").close());
$("#svForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = $("#svEmail").value.trim();
  if (!okEmail(v)) { $("#svErr").textContent = "Enter your full email, like you@example.com."; $("#svErr").hidden = false; return $("#svEmail").focus(); }
  $("#saveDlg").close(); showAuth(); $("#stEmail").value = v;
  if (!pending() || pending().email !== v.toLowerCase()) { clearPending(); authView("start"); $("#startForm").requestSubmit(); }   // goes straight on to the code screen
});

// After sign-in: copy the tasks made without an account into the account. The device copy is deleted only
// once everything is saved. Ids stay the same, so a retry after a dropped connection can't make doubles.
let moveTold = false;
async function moveGuestTasks() {
  let ts = [], rs = [];
  try { ts = JSON.parse(localStorage.getItem(G_TASKS) || "[]").map(norm); rs = JSON.parse(localStorage.getItem(G_ROUT) || "[]").map(normR); } catch (e) {}
  if (ts.length || rs.length) {
    try {
      const once = { onConflict: "id", ignoreDuplicates: true };
      if (rs.length) { const { error } = await sb.from("routines").upsert(rs, once); if (error) throw error; }   // tasks point at routines, so routines go first
      for (let i = 0; i < ts.length; i += 500) {
        const rows = ts.slice(i, i + 500).map((t) => dbRow({ ...t, title: t.title.slice(0, 200), description: t.description.slice(0, 2000) }));
        const { error } = await sb.from("tasks").upsert(rows, once); if (error) throw error;
      }
      if (ts.length) toast(`${ts.length} ${ts.length === 1 ? "task" : "tasks"} saved to your account`);
    } catch (e) { console.error(e); 
      if (!moveTold) { moveTold = true; toast("Your tasks are safe on this device. Still moving them to your account…"); }
      const me = uid; setTimeout(() => { if (uid === me && uid) moveGuestTasks().then(() => reload()); }, 8000);   // keep trying until it works
      return;
    }
  }
  try { [G_ON, G_TASKS, G_ROUT, NUDGE].forEach((k) => localStorage.removeItem(k)); } catch (e) {}
}

// Loads the Supabase library once. After a failure, the next call tries again.
let connecting = null, tries = 0;
function connect() {
  if (sb) return Promise.resolve();
  return (connecting ||= import(SUPABASE_CDN + (tries ? `?retry=${tries}` : "")).then(({ createClient }) => {
    sb = createClient(cfg.supabaseUrl, cfg.supabaseKey, { auth: { persistSession: true, autoRefreshToken: true } }); sbReadyResolve();
    sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_OUT" && uid) showAuth(); });
  }).catch((e) => { connecting = null; tries++; throw e; }));
}
// If someone submits an auth form before the library has arrived, hold it and submit again once it's ready.
const NO_NET = "Couldn't reach the server. Check your internet and try again.";
$("#auth").addEventListener("submit", (e) => {
  if (sb || DEMO) return;
  e.preventDefault(); e.stopImmediatePropagation();
  const f = e.target, btn = f.querySelector("button[type=submit]"); if (btn) btn.disabled = true;
  connect().then(() => { if (btn) btn.disabled = false; f.requestSubmit(); }, () => { if (btn) btn.disabled = false; formErr(f, NO_NET); });
}, true);
document.addEventListener("click", (e) => {
  const b = e.target.closest("#auth button.resend"); if (!b || sb || DEMO) return;
  e.preventDefault(); e.stopImmediatePropagation(); b.disabled = true;
  connect().then(() => { b.disabled = false; b.click(); }, () => { b.disabled = false; toast(NO_NET); });
}, true);
// Waiting for a code: remembered for 15 minutes, because phones often reload the page while you're in the mail app.
const PENDING = "dose.signin.v1";
function setPending() { try { localStorage.setItem(PENDING, JSON.stringify({ email: authEmail, at: Date.now() })); } catch (e) {} }
function clearPending() { try { localStorage.removeItem(PENDING); } catch (e) {} }
function pending() { try { const p = JSON.parse(localStorage.getItem(PENDING) || "null"); return p && p.email && Date.now() - p.at < 9e5 ? p : null; } catch (e) { return null; } }
function showAuth() {
  endTour(); uid = null; guest = false; if (channel && sb) { sb.removeChannel(channel); channel = null; }
  tasks = new Map(); routines = new Map(); dropCache();
  $("#app").hidden = true; $("#auth").hidden = false; $("#acctMenu").hidden = true;
  requestAnimationFrame(loadTrain);
  // coming from "without an account": say what the email is for, and keep the way back
  const g = guestOn(), n = guestCount();
  $("#stTitle").textContent = g && n ? "Save your tasks" : "What's your email?";
  $("#stSub").textContent = g && n ? `Enter your email and type the code we send. Your ${n === 1 ? "task moves" : `${n} tasks move`} into your account.` : "We'll send you a code to sign in. No password, and it's the same step if you're new.";
  $("#guestBtn").textContent = g ? "Back to my tasks" : "Start without an account";
  $("#guestHint").hidden = g;
  const p = pending();
  if (p) { authEmail = p.email; startResend(Math.max(0, 60 - Math.floor((Date.now() - p.at) / 1000))); }
  authView(p ? "codeverify" : "start");
}

// ---------- accounts: email code for everyone, password for accounts that have one ----------
// Codes arrive by email and Supabase checks them. A new email gets an account on its first code;
// a database trigger (supabase/signup.sql) makes its username from the email.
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
  document.querySelector(`.auth-view[data-view="${v}"] input:not([disabled])`)?.focus();   // at once: a delay could steal the cursor from someone already typing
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
  btn.disabled = true; btn.classList.add("is-busy"); btn.innerHTML = LOADER + `<span>${esc(label)}</span>`;
  try { return await fn(); } finally { btn.disabled = false; btn.classList.remove("is-busy"); btn.textContent = was; }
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
  if (/database error saving new user/i.test(m)) return "Couldn't create the account. Try again, or tell the admin.";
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
  if (b.dataset.go === "signin" && !$("#email").value) $("#email").value = $("#stEmail").value.trim() || authEmail;
  if (b.dataset.go === "start") { clearPending(); if (!$("#stEmail").value) $("#stEmail").value = $("#email").value.trim() || authEmail; }
  authView(b.dataset.go);
}));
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

// EMAIL CODE: the main way in, for new and returning people alike.
// Supabase makes the account on the first code, but it stays unconfirmed (and unusable) until the code is typed.
let codeSent = { email: "", at: 0 };
async function sendLoginCode(email) {
  const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: HERE() } });
  if (error && /signups? not allowed|signup.*disabled/i.test(error.message)) return "New accounts are switched off right now. If you already have one, check the email for typos.";
  if (error) return nice(error);
  codeSent = { email, at: Date.now() }; return null;
}
$("#startForm").addEventListener("submit", async (e) => {
  e.preventDefault(); if (!sb) return;
  const f = e.currentTarget, email = $("#stEmail").value.trim().toLowerCase();
  if (!okEmail(email)) return formErr(f, "Enter your full email, like you@example.com.", $("#stEmail"));
  if (email === codeSent.email && Date.now() - codeSent.at < 6e4) { authEmail = email; setPending(); return authView("codeverify"); }   // a code is already on its way
  await busy(f, "Sending…", async () => {
    const msg = await sendLoginCode(email);
    if (msg) return formErr(f, msg, $("#stEmail"));
    authEmail = email; setPending(); startResend(); authView("codeverify");
  });
});
$("#guestBtn").addEventListener("click", () => startGuest(true));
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
  if (k === "login") { const msg = await sendLoginCode(authEmail); if (msg) return formErr(form, msg); setPending(); }
  else {
    const { error } = k === "signup" ? await sb.auth.resend({ type: "signup", email: authEmail, options: { emailRedirectTo: HERE() } }) : await sb.auth.resetPasswordForEmail(authEmail, { redirectTo: HERE() });
    if (error) return formErr(form, nice(error));
  }
  startResend(); toast("New code sent. Use the newest email.");
}));
for (const id of ["#signIn", "#signIn2"]) $(id).addEventListener("click", () => showAuth());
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
// Cloud mode keeps a copy of your tasks on this device, so Today can paint before the network answers.
// It's only used when this browser also holds a Supabase sign-in, and it's removed on sign-out.
const CACHE = "dose.cache.v1";
const hasSession = () => { try { return Object.keys(localStorage).some((k) => /^sb-.+-auth-token$/.test(k)); } catch (e) { return false; } };
function cacheUid() { try { return JSON.parse(localStorage.getItem(CACHE) || "{}").uid || null; } catch (e) { return null; } }
function saveCache() { if (DEMO || !uid) return; try { localStorage.setItem(CACHE, JSON.stringify({ uid, at: Date.now(), tasks: real(), routines: [...routines.values()] })); } catch (e) {} }
function dropCache() { try { localStorage.removeItem(CACHE); } catch (e) {} }
function paintFromCache() {
  if (!hasSession()) return false;
  try {
    const c = JSON.parse(localStorage.getItem(CACHE) || "null"); if (!c || !c.uid || !Array.isArray(c.tasks)) return false;
    uid = c.uid; tasks = new Map(c.tasks.map((t) => [t.id, t])); routines = new Map((c.routines || []).map((r) => [r.id, r]));
    $("#auth").hidden = true; $("#app").hidden = false; setSync("connecting"); route(); return true;
  } catch (e) { return false; }
}
// warm the cache for the tick burst once the app is idle, so the first tick plays at once
function idleMedia() { (window.requestIdleCallback || ((f) => setTimeout(f, 1500)))(() => { const i = new Image(); i.src = MEDIA.burst; }); }
function bootDone() { const b = $("#boot"); if (!b || b.classList.contains("off")) return; b.classList.add("off"); setTimeout(() => b.remove(), 600); }
async function boot() {
  if (DEMO) {
    loadLocal(); $("#app").hidden = false; setSync("demo");
    route(); runRoutines(); bootDone(); idleMedia(); return;
  }
  const cached = paintFromCache();
  if (cached) bootDone();   // show last-known tasks at once; the network catches up below
  // no saved sign-in on this device: carry on without an account, or show the sign-in screen now while the library loads
  const early = !cached && !hasSession();
  if (early) { if (guestOn() && !pending()) startGuest(); else showAuth(); bootDone(); }
  try {
    await connect();
    const { data: { session } } = await sb.auth.getSession();
    if (session) { await startCloud(session.user); idleMedia(); } else if (!early || uid) showAuth();
  } catch (e) {
    console.error(e);
    if (cached) { setSync("offline"); toast("You're offline. Showing your saved tasks."); }   // keep working from the copy
    else if (!early) { showAuth(); formErr($("#startForm"), NO_NET); }
    // otherwise nothing is lost: guests keep working, and the sign-in form tries the connection again when used
  }
  bootDone();
}
boot();
