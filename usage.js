/* Academic Debate: token and cost tracking.
   Every model call records its input and output tokens (exact figures reported by
   Anthropic and OpenAI). Costs are shown only for models whose prices you enter in
   Settings > Usage, so nothing is guessed. An optional monthly cap asks before
   sending and pauses learning once reached. Usage stays on this device. */
"use strict";

const USAGE = { data: { months: {} }, t: null };
const monthKey = (d = new Date()) => d.toISOString().slice(0, 7);
async function loadUsage() { try { USAGE.data = (await idb.get("usage")) || { months: {} }; } catch {} }
function saveUsage() { clearTimeout(USAGE.t); USAGE.t = setTimeout(() => idb.set("usage", USAGE.data).catch(() => {}), 800); }
const prices = () => S.settings.prices || {};
function costOf(model, inTok, outTok) {
  const p = prices()[model];
  if (!p || (p.in == null && p.out == null)) return null;
  return ((+p.in || 0) * inTok + (+p.out || 0) * outTok) / 1e6;
}
// tag: { purpose: "chat" | "debate" | "learn" | "fetch" | "search" | "embed" | ..., turn, side }
function trackUsage(model, inTok, outTok, tag = {}) {
  if (!model) return;
  const m = monthKey(), pid = S.profile?.id || "none";
  const row = ((USAGE.data.months[m] ||= {})[pid] ||= {})[model] ||= { in: 0, out: 0, calls: 0, purposes: {} };
  row.in += inTok || 0; row.out += outTok || 0; row.calls++;
  row.purposes[tag.purpose || "other"] = (row.purposes[tag.purpose || "other"] || 0) + (inTok || 0) + (outTok || 0);
  saveUsage();
  if (tag.turn) {
    const u = ((tag.turn.usage ||= {})[tag.side || "other"] ||= { in: 0, out: 0, models: [] });
    u.in += inTok || 0; u.out += outTok || 0; if (!u.models.includes(model)) u.models.push(model);
  }
}
function monthCost(m = monthKey()) {
  let cost = 0, known = true;
  for (const pid of Object.keys(USAGE.data.months[m] || {})) for (const [model, r] of Object.entries(USAGE.data.months[m][pid])) {
    const c = costOf(model, r.in, r.out); if (c == null) { if (r.in + r.out) known = false; } else cost += c;
  }
  return { cost, known };
}
const capUSD = () => +cfg("costCap") || 0;
function overCap() { const cap = capUSD(); return cap > 0 && monthCost().cost >= cap; }
const fmtTok = (n) => n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n);
const fmtUSD = (c) => c < 0.01 ? "<$0.01" : "$" + c.toFixed(c < 10 ? 2 : 0);
function usageLabel(u) {
  if (!u) return "";
  let c = 0, known = true;
  for (const m of u.models) { const share = costOf(m, u.in / u.models.length, u.out / u.models.length); if (share == null) known = false; else c += share; }
  return `${fmtTok(u.in)} in · ${fmtTok(u.out)} out${known && u.models.length ? " · " + fmtUSD(c) : ""}`;
}
function turnUsage(t) {
  if (!t.usage) return null;
  const all = { in: 0, out: 0, models: [] };
  for (const u of Object.values(t.usage)) { all.in += u.in; all.out += u.out; u.models.forEach((m) => !all.models.includes(m) && all.models.push(m)); }
  return all;
}

function renderUsage() {
  const box = $("usageBox"); if (!box) return;
  const m = monthKey(), rows = {};
  for (const [pid, models] of Object.entries(USAGE.data.months[m] || {})) for (const [model, r] of Object.entries(models)) {
    const x = (rows[model] ||= { in: 0, out: 0, calls: 0 }); x.in += r.in; x.out += r.out; x.calls += r.calls;
  }
  const used = new Set([...Object.keys(rows), cfg("claudeModel"), cfg("gptModel"), "text-embedding-3-small"].filter(Boolean));
  const { cost, known } = monthCost();
  const mine = USAGE.data.months[m]?.[S.profile.id] || {};
  const pc = Object.entries(mine).reduce((a, [model, r]) => a + (costOf(model, r.in, r.out) || 0), 0);
  box.innerHTML = `<div class="usage-top"><div class="learn-num">${known ? fmtUSD(cost) : fmtTok(Object.values(rows).reduce((a, r) => a + r.in + r.out, 0)) + "<span> tokens</span>"}<span> this month, all profiles</span></div>
      <div class="learn-sub">${esc(S.profile.name)}: ${known ? fmtUSD(pc) : "enter prices below to see costs"}${capUSD() ? ` · cap ${fmtUSD(capUSD())}` : ""}${!known ? " · some models have no price yet" : ""}</div></div>
    <table class="usage-tbl"><thead><tr><th>Model</th><th>Tokens in</th><th>Tokens out</th><th>$ / 1M in</th><th>$ / 1M out</th></tr></thead><tbody>
    ${[...used].map((model) => { const r = rows[model] || { in: 0, out: 0 }, p = prices()[model] || {};
      return `<tr><td>${esc(model)}</td><td class="num">${fmtTok(r.in)}</td><td class="num">${fmtTok(r.out)}</td>
        <td><input class="price" data-model="${escA(model)}" data-k="in" inputmode="decimal" value="${p.in ?? ""}" placeholder="?"></td>
        <td><input class="price" data-model="${escA(model)}" data-k="out" inputmode="decimal" value="${p.out ?? ""}" placeholder="?"></td></tr>`; }).join("")}
    </tbody></table>`;
  box.querySelectorAll("input.price").forEach((inp) => inp.addEventListener("change", () => {
    const pr = (S.settings.prices ||= {}), m2 = inp.dataset.model, v = inp.value.trim();
    (pr[m2] ||= {})[inp.dataset.k] = v === "" ? null : +v;
    store.set("dr.settings", S.settings); renderUsage(); render();
  }));
}
