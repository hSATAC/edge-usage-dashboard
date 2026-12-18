"use strict";

const FETCH_INTERVAL_MS = 30_000;
const BOARD_W = 2560;
const BOARD_H = 720;
const ICON = {
  clock: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="8" cy="8" r="6.2"/><path d="M8 4.6V8l2.4 1.6"/></svg>',
  alert: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.2 14.2 13H1.8L8 2.2Z"/><path d="M8 6.4v3.2M8 11.6v.2"/></svg>',
  reset: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 10a6.5 6.5 0 1 1 1.9 4.6"/><path d="M3.5 15v-4h4"/></svg>',
};
const STALE_ACCOUNT_MS = 15 * 60_000; // cswap may serve an old cache while it backs off; flag data older than this
const DAILY_CHART_DAYS = 14;
const MAX_STUBS = 4; // reset-credit stubs that fit next to the foot label
const STUB_WARN_MS = 3 * 86_400_000;
const PLAN_NAMES = { free: "Free", go: "Go", plus: "Plus", pro: "Pro", prolite: "Pro Lite", team: "Team", business: "Business", enterprise: "Enterprise", edu: "Edu" };

let state = null;

// ---------- formatting ----------

function pad(n) { return String(n).padStart(2, "0"); }
function clock(d) { return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }

/** "19:50" today, otherwise "Tue 04:59". */
function resetClock(iso, now) {
  const d = new Date(iso);
  const day = sameDay(d, now) ? "" : d.toLocaleDateString("en-US", { weekday: "short" }) + " ";
  return day + clock(d);
}

/** "2h 33m" / "6d 14h" / "now". */
function countdown(iso, now) {
  const ms = new Date(iso) - now;
  if (ms <= 0) return "now";
  const m = Math.floor(ms / 60_000);
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);
  if (d > 0) return `${d}d ${h % 24}h`;
  if (h > 0) return `${h}h ${m % 60}m`;
  return `${m}m`;
}

/** "23m" / "2h 5m" since the given time. */
function ageText(iso, now) {
  const m = Math.floor((now - new Date(iso)) / 60_000);
  const h = Math.floor(m / 60);
  return h > 0 ? `${h}h ${m % 60}m` : `${m}m`;
}

/** "6d" until the given time, or "today" once under a day. */
function daysLeft(iso, now) {
  const d = Math.ceil((new Date(iso) - now) / 86_400_000);
  return d >= 1 ? `${d}d` : "today";
}

/** "1.2B" / "121M" / "6.8M" / "51k". */
function tokensText(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e8) return `${Math.round(n / 1e6)}M`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

function isoDate(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

/** Fraction of the window already elapsed, from its reset time and duration. */
function elapsedFraction(w, now) {
  if (!w.resetsAt || !w.windowMinutes) return null;
  const remaining = new Date(w.resetsAt) - now;
  const total = w.windowMinutes * 60_000;
  return Math.min(1, Math.max(0, 1 - remaining / total));
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

/** Keep provider errors on one line; the full diagnostic is available on hover. */
function errorMessage(message) {
  const summary = /\b401\b|\btoken_expired\b/i.test(message) ? "Session expired; retrying authentication." : message;
  return `<div class="error" title="${escapeHtml(message)}">${escapeHtml(summary)}</div>`;
}

// ---------- severity ----------

function statusOf(w) {
  const pace = w.pace ?? {};
  if (pace.willLastToReset === false && pace.projectedExhaustionAt) {
    return { level: "critical", tag: `runs out ${resetClock(pace.projectedExhaustionAt, new Date())}`, icon: ICON.alert };
  }
  if (w.usedPercent >= 90) return { level: "critical", tag: "critical", icon: ICON.alert };
  if (pace.willLastToReset === true && w.usedPercent >= 50) return { level: "warning", tag: "lasts to reset", icon: ICON.clock };
  return { level: "ok", tag: null, icon: null };
}

// ---------- rendering ----------

function meter(w, now) {
  const status = statusOf(w);
  const elapsed = w.usedPercent === 0 ? null : elapsedFraction(w, now);
  return `
    <div class="track${status.level === "critical" ? " critical" : ""}">
      <div class="fill" style="width: ${Math.min(100, w.usedPercent)}%"></div>
      ${elapsed === null ? "" : `<div class="now" style="left: ${(elapsed * 100).toFixed(1)}%"></div>`}
    </div>`;
}

/** Idle windows report a reset time of "now + duration", so 0% is shown as idle instead of a countdown. */
function idleText(w) {
  return w.windowMinutes && w.windowMinutes > 360 ? "no usage" : "no active window";
}

function rightSide(w, now) {
  const status = statusOf(w);
  if (!w.resetsAt || w.usedPercent === 0) return `<div class="meta muted">${idleText(w)}</div>`;
  const reset = `resets <b>${resetClock(w.resetsAt, now)}</b>`;
  const left = `in <b>${countdown(w.resetsAt, now)}</b>`;
  if (!status.tag) return `<div class="meta">${reset}<br>${left}</div>`;
  return `
    <div class="row-right">
      <span class="tag ${status.level}">${status.icon}${escapeHtml(status.tag)}</span>
      <div class="meta">${reset} · ${left}</div>
    </div>`;
}

function row(label, w, now) {
  if (!w) return "";
  return `
    <div class="row">
      <div class="row-top">
        <div class="row-left">
          <div class="label">${escapeHtml(label)}</div>
          <div class="hero${w.usedPercent === 0 ? " zero" : ""}">${Math.round(w.usedPercent)}<small>%</small></div>
        </div>
        ${rightSide(w, now)}
      </div>
      ${meter(w, now)}
    </div>`;
}

function smallRow(label, w, now) {
  if (!w) return "";
  const reset = w.resetsAt && w.usedPercent > 0 ? `resets <b>${resetClock(w.resetsAt, now)}</b>` : `<span class="muted">${idleText(w)}</span>`;
  return `
    <div class="row">
      <div class="row-top">
        <div class="row-left">
          <div class="label">${escapeHtml(label)}</div>
          <div class="hero${w.usedPercent === 0 ? " zero" : ""}">${Math.round(w.usedPercent)}<small>%</small></div>
        </div>
        <div class="meta">${reset}</div>
      </div>
      ${meter(w, now)}
    </div>`;
}

/** `alignFoot`: another Claude card shows reset stubs, so this one keeps the same foot height. */
function claudeCard(a, now, alignFoot) {
  const scoped = a.scoped.map((s) => row(`Weekly · ${s.name}`, s, now)).join("");
  const foot = a.resetCredits ? resetCreditsFoot(a.resetCredits, now) : alignFoot ? emptyResetFoot() : "";
  const error = a.status && a.status !== "ok" ? errorMessage(a.status) : "";
  const stale = a.fetchedAt && now - new Date(a.fetchedAt) > STALE_ACCOUNT_MS ? `<span class="age">data ${ageText(a.fetchedAt, now)} old</span>` : "";
  return `
    <section class="card claude">
      <div class="card-head">
        <div class="card-title">
          <span class="dot${a.active ? "" : " hollow"}"></span><span class="provider">Claude</span><span class="account">${escapeHtml(a.label)}</span>
          ${a.active ? `<span class="active-tag">active</span>` : ""}
        </div>
        <div class="card-side">${stale}${a.plan ? `<span class="badge">${escapeHtml(a.plan)}</span>` : ""}</div>
      </div>
      ${error}
      ${row("Session · 5h", a.session, now)}
      ${row("Weekly · all models", a.weekly, now)}
      ${scoped}
      ${foot}
    </section>`;
}

/** A foot with one blank stub: same height as a real stub row, so sibling cards' bars line up. */
function emptyResetFoot() {
  return `
    <div class="foot">
      <div class="meta">${ICON.reset}Full reset</div>
      <div class="stubs"><span class="stub none"><span>none left</span></span></div>
    </div>`;
}

function codexCard(c, now) {
  const d = c.data;
  if (!d) {
    return `
      <section class="card codex">
        <div class="card-head"><div class="card-title"><span class="dot"></span><span class="provider">Codex</span><span class="account">${escapeHtml(c.label)}</span></div></div>
        ${errorMessage(c.error ?? "waiting for codex app-server")}
      </section>`;
  }
  const plan = d.plan ? PLAN_NAMES[d.plan] ?? d.plan : null;
  const main = [row(windowLabel(d.primary, "Weekly"), d.primary, now), row(windowLabel(d.secondary, "Weekly"), d.secondary, now)].join("");
  const subs = d.limits
    .map(
      (l) => `
      <div class="sub">
        <div class="label">${escapeHtml(l.name)}</div>
        <div class="sub-grid">
          ${smallRow(windowLabel(l.primary, "Session"), l.primary, now)}
          ${smallRow(windowLabel(l.secondary, "Weekly"), l.secondary, now)}
        </div>
      </div>`,
    )
    .join("");
  return `
    <section class="card codex">
      <div class="card-head">
        <div class="card-title"><span class="dot"></span><span class="provider">Codex</span><span class="account">${escapeHtml(c.label)}</span></div>
        ${plan ? `<span class="badge">${escapeHtml(plan)}</span>` : ""}
      </div>
      ${c.error ? errorMessage(c.error) : ""}
      ${main}
      ${subs}
      ${dailyChart(c.usage, now)}
      ${resetCreditsFoot(d.resetCredits, now)}
    </section>`;
}

/** agy can report tiny fractions even when its text output rounds to 100% remaining. */
function quotaPercent(used) {
  if (used > 0 && used < 0.01) return "&lt;0.01";
  if (used > 99.99 && used < 100) return "&gt;99.99";
  return Number(used.toFixed(used < 1 || used > 99 ? 2 : 1));
}

function quotaWindow(label, w, now) {
  if (!w) return `<div class="row"><div class="label">${label}</div><div class="meta muted">unavailable</div></div>`;
  let detail = `<span class="muted">${w.usedPercent === 0 ? idleText(w) : "reset unknown"}</span>`;
  if (w.usedPercent > 0 && w.resetsAt) {
    detail = `resets <b>${resetClock(w.resetsAt, now)}</b><br>in <b>${countdown(w.resetsAt, now)}</b>`;
  }
  return `
    <div class="row">
      <div class="label">${label}</div>
      <div class="hero${w.usedPercent === 0 ? " zero" : ""}">${quotaPercent(w.usedPercent)}<small>%</small></div>
      ${meter(w, now)}
      <div class="meta">${detail}</div>
    </div>`;
}

function antigravityCard(a, now) {
  const groups = (a.data?.groups ?? []).map((g) => `
    <div class="quota-group">
      <div class="group-name">${escapeHtml(g.name)}</div>
      <div class="sub-grid">
        ${quotaWindow("Session · 5h", g.session, now)}
        ${quotaWindow("Weekly", g.weekly, now)}
      </div>
    </div>`).join("");
  return `
    <section class="card antigravity">
      <div class="card-head">
        <div class="card-title"><span class="dot"></span><span class="account">Antigravity</span></div>
        ${a.plan ? `<span class="badge">${escapeHtml(a.plan)}</span>` : ""}
      </div>
      ${a.error ? errorMessage(a.error) : ""}
      ${groups || (a.error ? "" : '<div class="meta muted">Waiting for agy usage…</div>')}
    </section>`;
}

/** Tokens per day for the last completed days; the backend rolls up whole days, so the newest bar is yesterday. */
function dailyChart(usage, now) {
  if (!usage) return "";
  const byDate = new Map(usage.daily.map((b) => [b.date, b.tokens]));
  const days = [];
  for (let i = DAILY_CHART_DAYS; i >= 1; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    days.push({ day: d.getDate(), tokens: byDate.get(isoDate(d)) ?? 0 });
  }
  const max = Math.max(...days.map((d) => d.tokens));
  const peak = days.findIndex((d) => d.tokens === max);
  const bars = days
    .map((d, i) => {
      if (d.tokens === 0) return `<div class="bar-slot"></div>`;
      const value = i === peak || i === days.length - 1 ? `<div class="bar-value">${tokensText(d.tokens)}</div>` : "";
      return `<div class="bar-slot"><div class="bar" style="height: ${((d.tokens / max) * 100).toFixed(1)}%">${value}</div></div>`;
    })
    .join("");
  const streak = usage.streakDays ? ` · streak <b>${usage.streakDays}d</b>` : "";
  return `
    <div class="chart" style="--days: ${DAILY_CHART_DAYS}">
      <div class="row-top">
        <div class="label">Daily tokens · ${DAILY_CHART_DAYS}d</div>
        <div class="meta">yesterday <b>${tokensText(days[days.length - 1].tokens)}</b>${streak}</div>
      </div>
      <div class="plot">${bars}</div>
      <div class="axis">${days.map((d) => `<div>${d.day}</div>`).join("")}</div>
    </div>`;
}

/** One ticket stub per available "Full reset" credit, soonest expiry first; a stub turns amber inside 3 days. */
function resetCreditsFoot(rc, now) {
  if (!rc) return "";
  const stubs = rc.credits.slice(0, MAX_STUBS).map((c) => {
    if (!c.expiresAt) return `<span class="stub"><span>no expiry</span></span>`;
    const soon = new Date(c.expiresAt) - now < STUB_WARN_MS;
    const date = new Date(c.expiresAt).toLocaleDateString("en-US", { month: "short", day: "numeric" });
    return `<span class="stub${soon ? " soon" : ""}"><span>${date}</span><span class="stub-tear"></span><span class="stub-left">${daysLeft(c.expiresAt, now)}</span></span>`;
  });
  if (rc.credits.length > MAX_STUBS) stubs.push(`<span class="stub-more">+${rc.credits.length - MAX_STUBS}</span>`);
  return `
    <div class="foot">
      <div class="meta">${ICON.reset}Full reset</div>
      <div class="stubs">${stubs.join("")}</div>
    </div>`;
}

/** Codex windows are named by their duration: 300 min -> "Session · 5h", 10080 -> "Weekly". */
function windowLabel(w, fallback) {
  if (!w?.windowMinutes) return fallback;
  if (w.windowMinutes <= 360) return `Session · ${Math.round(w.windowMinutes / 60)}h`;
  if (w.windowMinutes >= 10000) return "Weekly";
  return `${Math.round(w.windowMinutes / 60)}h window`;
}

function render() {
  if (!state) return;
  const now = new Date();
  const alignFoot = state.claude.accounts.some((a) => a.resetCredits);
  const cards = [...state.claude.accounts.map((a) => claudeCard(a, now, alignFoot)), codexCard(state.codex, now)];
  if (state.antigravity) cards.push(antigravityCard(state.antigravity, now));
  const el = document.getElementById("cards");
  el.classList.toggle("compact", cards.length >= 4);
  el.style.gridTemplateColumns = `repeat(${cards.length}, minmax(0, 1fr))`;
  el.innerHTML = cards.join("");
}

function renderHeader() {
  const now = new Date();
  document.getElementById("clock").textContent = clock(now);
  document.getElementById("date").textContent = now.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  const updated = document.getElementById("updated");
  if (!state?.generatedAt) {
    updated.textContent = "connecting…";
    return;
  }
  const ageS = Math.max(0, Math.round((now - new Date(state.generatedAt)) / 1000));
  const stale = ageS > state.refreshSeconds * 3;
  const errors = [state.claude.error && "cswap", state.codex.error && "codex", state.antigravity?.error && "agy"].filter(Boolean);
  updated.textContent = `updated ${ageS}s ago${errors.length ? ` · ${errors.join(", ")} error` : ""}`;
  updated.classList.toggle("stale", stale || errors.length > 0);
}

function fitBoard() {
  const scale = Math.min(window.innerWidth / BOARD_W, window.innerHeight / BOARD_H);
  document.documentElement.style.setProperty("--scale", scale.toFixed(4));
}

async function fetchState() {
  try {
    const res = await fetch("/api/usage.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state = await res.json();
    render();
  } catch (err) {
    console.error("fetch failed", err);
  }
}

window.addEventListener("resize", fitBoard);
fitBoard();
renderHeader();
fetchState();
setInterval(fetchState, FETCH_INTERVAL_MS);
setInterval(() => {
  renderHeader();
  render();
}, 1000);
