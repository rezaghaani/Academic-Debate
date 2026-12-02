/* Academic Debate: extraction tables (the core of a systematic review).
   You name the columns (for example particle size, pH, removal %, sample size).
   Claude, ChatGPT or both fill one row per document, every cell backed by a
   word-for-word quote that is checked against the document. With both models,
   cells where they agree are marked, and disagreements show both answers so you
   can decide. Filling runs in the background with learning (pausing while you
   write) and the table exports to CSV for Excel, R or Python. */
"use strict";

const tablesOf = (p) => (p.tables ||= []);
function tableJobs(p) {
  for (const t of tablesOf(p)) {
    if (t.paused) continue;
    for (const sid of t.docs) {
      const s = p.sources.find((x) => x.id === sid); if (!s?.text) continue;
      for (const side of t.sides) { const row = (t.rows[sid] ||= {}); if (!row["_" + side] && !(row["_fail_" + side] >= 2)) return { t, s, side }; }
    }
  }
  return null;
}
const TABLE_PROMPT = (cols) => `Extract data from one research document into a table row. Columns:
${cols.map((c, i) => `${i + 1}. ${c.name}${c.hint ? ` (${c.hint})` : ""}`).join("\n")}
For each column give the value as reported (with units), or "NR" if the document doesn't report it. If several values are reported, give them all, separated by "; ". For every value except NR, give a quote copied word for word from the document (under 40 words) that states it; it is checked automatically.
Return ONLY JSON in a \`\`\`json block: {"cells": {"<column name>": {"value": "", "quote": ""}}}`;
async function fillRow({ t, s, side }) {
  const row = t.rows[s.id];
  const doc = `<document title="${esc(s.title)}">\n${s.text.length > 60000 ? s.text.slice(0, 60000) + "\n[truncated]" : s.text}\n</document>`;
  let out;
  try { out = parseJson(await askSide(side, TABLE_PROMPT(t.columns), doc, { maxTokens: 4000 })).cells || {}; }
  catch (e) { row["_fail_" + side] = (row["_fail_" + side] || 0) + 1; throw e; }
  for (const c of t.columns) {
    const v = out[c.name] || Object.entries(out).find(([k]) => normName(k) === normName(c.name))?.[1] || {};
    const value = String(v.value ?? "NR").trim() || "NR", quote = String(v.quote || "");
    const hit = value !== "NR" && quote ? locateQuote(s.text, quote) : null;
    ((row[c.name] ||= {})[side] = { value, quote, check: value === "NR" ? "nr" : hit ? (hit.exact ? "ok" : "partial") : "notfound" });
  }
  row["_" + side] = Date.now();
}
const numsIn = (v) => (String(v).match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
function cellAgree(a, b) {
  if (!a || !b) return null;
  if (a.value === "NR" || b.value === "NR") return a.value === b.value;
  const na = numsIn(a.value), nb = numsIn(b.value);
  if (na.length && nb.length) return na.length === nb.length && na.every((x, i) => Math.abs(x - nb[i]) <= Math.max(1e-9, Math.abs(x) * 0.01));
  return normName(a.value) === normName(b.value);
}
function cellHtml(t, sid, c) {
  const cell = t.rows[sid]?.[c.name]; if (!cell) return `<td class="pend">…</td>`;
  const sides = t.sides.filter((x) => cell[x]);
  const chk = (x) => x.check === "ok" ? "ev-ok" : x.check === "partial" ? "ev-partial" : x.check === "nr" ? "" : "ev-notfound";
  const n = S.profile.sources.find((s) => s.id === sid)?.n;
  const one = (x, side) => `<span class="cellv ${chk(x)}" data-s="${n}" data-q="${encodeURIComponent(x.quote)}" title="${esc(side === "gpt" ? "ChatGPT" : "Claude")}: ${esc(x.quote || "not reported")}">${esc(x.value)}</span>`;
  if (sides.length === 2) {
    const ag = cellAgree(cell.claude, cell.gpt);
    return ag ? `<td class="agree">${one(cell.claude, "claude")}</td>` : `<td class="disagree"><div><span class="who c"></span>${one(cell.claude, "claude")}</div><div><span class="who g"></span>${one(cell.gpt, "gpt")}</div></td>`;
  }
  return `<td>${one(cell[sides[0]], sides[0])}</td>`;
}
function showTable(id) {
  const p = S.profile, t = tablesOf(p).find((x) => x.id === id); if (!t) return;
  const docs = t.docs.map((sid) => p.sources.find((s) => s.id === sid)).filter(Boolean);
  const done = docs.filter((s) => t.sides.every((x) => t.rows[s.id]?.["_" + x])).length;
  const dis = docs.reduce((a, s) => a + (t.sides.length === 2 ? t.columns.filter((c) => { const cl = t.rows[s.id]?.[c.name]; return cl?.claude && cl?.gpt && !cellAgree(cl.claude, cl.gpt); }).length : 0), 0);
  modal(`<h3>${esc(t.name)}</h3><p class="muted small">${done} of ${docs.length} documents filled by ${t.sides.map(sideName).join(" and ")}${t.sides.length === 2 ? ` · ${dis} disagreement${dis === 1 ? "" : "s"} (orange: both answers shown)` : ""}. Click a value to see its quote in the document.</p>
    <div class="cmp-wrap"><table class="cmp xt"><thead><tr><th>Document</th>${t.columns.map((c) => `<th>${esc(c.name)}</th>`).join("")}</tr></thead><tbody>
    ${docs.map((s) => `<tr><td><b>S${s.n}</b><div class="cmp-src">${esc((s.meta?.authors || "").split(";")[0])} ${esc(s.meta?.year || "")}</div></td>${t.columns.map((c) => cellHtml(t, s.id, c)).join("")}</tr>`).join("")}
    </tbody></table></div>
    <div class="row"><button class="ghost" id="xtCsv">Download CSV</button><button class="ghost" id="xtPlot">Plot</button><button class="ghost" id="xtPause">${t.paused ? "Resume filling" : "Pause filling"}</button><button class="ghost" id="xtDel" style="color:var(--danger)">Delete table</button><span style="flex:1"></span><button class="primary" onclick="closeModal()">Done</button></div>`);
  $("modalBody").querySelectorAll(".cellv[data-s]").forEach((x) => x.addEventListener("click", () => x.dataset.q && showEvidence(x.dataset.s, decodeURIComponent(x.dataset.q))));
  $("xtPlot").onclick = () => {
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const pick = (cl) => cl?.claude?.value ?? cl?.gpt?.value ?? "";
    const csv = [["document", "year", ...t.columns.map((c) => c.name)], ...docs.map((s) => [`S${s.n}`, s.meta?.year || "", ...t.columns.map((c) => pick(t.rows[s.id]?.[c.name]))])].map((r) => r.map(q).join(",")).join("\n");
    closeModal(); closeSheets(); openFigureMaker({ name: slugify(t.name) + ".csv", csv });
  };
  $("xtPause").onclick = () => { t.paused = !t.paused; saveProfiles(); showTable(id); if (!t.paused) kickLearning(); };
  $("xtDel").onclick = () => { if (!confirm(`Delete the table "${t.name}"?`)) return; p.tables = p.tables.filter((x) => x !== t); tomb(p, t.id); saveProfiles(); closeModal(); renderTables(); };
  $("xtCsv").onclick = () => {
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const head = ["source", "title", "authors", "year", "doi"];
    for (const c of t.columns) for (const side of t.sides) head.push(`${c.name}${t.sides.length > 1 ? " (" + sideName(side) + ")" : ""}`, `${c.name} quote${t.sides.length > 1 ? " (" + sideName(side) + ")" : ""}`, `${c.name} check${t.sides.length > 1 ? " (" + sideName(side) + ")" : ""}`);
    if (t.sides.length === 2) for (const c of t.columns) head.push(`${c.name} models agree`);
    const rows = docs.map((s) => { const r = [`S${s.n}`, s.title, s.meta?.authors, s.meta?.year, s.ref?.doi || s.meta?.doi];
      for (const c of t.columns) for (const side of t.sides) { const x = t.rows[s.id]?.[c.name]?.[side]; r.push(x?.value, x?.quote, x?.check); }
      if (t.sides.length === 2) for (const c of t.columns) { const cl = t.rows[s.id]?.[c.name]; r.push(cl ? (cellAgree(cl.claude, cl.gpt) ? "yes" : "no") : ""); }
      return r; });
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["﻿" + [head, ...rows].map((r) => r.map(q).join(",")).join("\n")], { type: "text/csv" })); a.download = slugify(t.name) + ".csv"; a.click();
  };
}
function newTable() {
  const p = S.profile, docs = p.sources.filter((s) => s.text && s.access !== "abstract");
  modal(`<h3>New extraction table</h3><p class="muted small">One row per document. Write one column per line, with an optional hint after a colon.</p>
    <label>Table name<input id="xtName" placeholder="Removal efficiency studies"></label>
    <label>Columns<textarea id="xtCols" style="min-height:140px;font-family:inherit;font-size:14px" placeholder="Nanoparticle: material and coating\nParticle size: nm, as measured\npH\nIonic strength: mM and salt\nRemoval efficiency: %\nSample size"></textarea></label>
    <label>Documents<select id="xtDocs"><option value="all">All ${docs.length} full-text documents</option><option value="search">Documents matching a search…</option></select></label>
    <input id="xtQ" class="hidden" placeholder="Search words, e.g. column OR retention" style="margin-top:6px">
    <label>Filled by<select id="xtBy">${cfg("anthKey") ? `<option value="claude">Claude</option>` : ""}${cfg("oaiKey") ? `<option value="gpt">ChatGPT</option>` : ""}${cfg("anthKey") && cfg("oaiKey") ? `<option value="both" selected>Both, with disagreements shown</option>` : ""}</select></label>
    <p class="muted small">This makes one model call per document${cfg("anthKey") && cfg("oaiKey") ? " per model" : ""}; filling runs in the background and pauses while you write.</p>
    <div class="row"><button class="ghost" onclick="closeModal()">Cancel</button><button class="primary" id="xtGo">Create and fill</button></div>`);
  $("xtDocs").onchange = () => $("xtQ").classList.toggle("hidden", $("xtDocs").value !== "search");
  $("xtGo").onclick = () => {
    const cols = $("xtCols").value.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => { const [n, ...h] = l.split(":"); return { name: n.trim().slice(0, 60), hint: h.join(":").trim() }; });
    if (!cols.length) { $("xtCols").focus(); return; }
    let list = docs;
    if ($("xtDocs").value === "search") { const words = $("xtQ").value.toLowerCase().split(/\s+or\s+|,/).map((x) => x.trim()).filter(Boolean); list = docs.filter((s) => words.some((w) => (s.title + " " + s.text.slice(0, 20000)).toLowerCase().includes(w))); }
    const by = $("xtBy").value;
    const t = { id: uid(), name: $("xtName").value.trim() || "Extraction table", columns: cols, docs: list.map((s) => s.id), sides: by === "both" ? ["claude", "gpt"] : [by], rows: {}, created: Date.now() };
    tablesOf(p).push(t); saveProfiles(); closeModal(); renderTables(); kickLearning();
    status(`Filling "${t.name}" for ${list.length} documents in the background.`);
  };
}
function renderTables() {
  const box = $("tableList"); if (!box || box.classList.contains("hidden")) return;
  const p = S.profile;
  box.innerHTML = `<div class="li"><div class="li-main"><div class="li-meta">Extraction tables pull the same fields from every document, each value with its quote.</div></div><div class="li-btns"><button id="xtNew">New table</button></div></div>`
    + tablesOf(p).map((t) => { const n = t.docs.length, done = t.docs.filter((sid) => t.sides.every((x) => t.rows[sid]?.["_" + x])).length;
      return `<div class="li topic" data-xt="${t.id}"><div class="li-main"><div class="li-title">${esc(t.name)}</div><div class="li-meta">${t.columns.length} columns · ${done} of ${n} documents filled by ${t.sides.map(sideName).join(" and ")}${t.paused ? " · paused" : ""}</div></div></div>`; }).join("");
  $("xtNew").onclick = newTable;
}
function initTables() { $("tableList").addEventListener("click", (e) => { const r = e.target.closest("[data-xt]"); if (r) showTable(r.dataset.xt); }); }
