/* Academic Debate: research gap finder.
   Reads the profile's knowledge graph for four kinds of gap:
     - conflicts: studies report opposite effects for the same measure
     - thin evidence: a topic many claims touch, but backed by only one or two papers
     - untested combinations: a material and a condition each well studied, never together
     - narrow ranges: a condition only ever tested within a small range (pH, temperature...)
   These candidates are computed without any model. "Explain and rank" then asks one
   model to rank them, cite the evidence with checked quotes, and suggest a study. */
"use strict";

const PARAM_RE = /\b(pH|ionic strength|temperature|concentration|flow rate|velocity|particle size|size|dose)\s*(?:of|=|:|at|was)?\s*(-?\d+(?:\.\d+)?)\s*(°C|K|mM|M|mg\/L|µg\/L|ug\/L|nm|µm|m\/d|cm\/min|mL\/min|%)?/gi;
function gapCandidates(p) {
  const out = [], ents = p.entities || [];
  const papersOf = (e) => new Set(claimsOf(p, e).map((f) => f.n));
  // conflicts
  for (const e of ents) for (const c of conflictsOf(p, e)) out.push({ kind: "conflict", title: `Conflicting evidence: ${c.measure} for ${e.name}`, detail: `Rises in ${[...new Set(c.up.map((f) => "S" + f.n))].join(", ")}; falls in ${[...new Set(c.down.map((f) => "S" + f.n))].join(", ")}.`, claims: [...c.up, ...c.down].slice(0, 6), weight: 3 + c.up.length + c.down.length });
  // thin evidence
  for (const e of ents) { const n = papersOf(e).size, k = claimsOf(p, e).length; if (n <= 2 && k >= 3) out.push({ kind: "thin", title: `Thin evidence: ${e.name}`, detail: `${k} claims, but all from ${n} paper${n > 1 ? "s" : ""}.`, claims: claimsOf(p, e).slice(0, 4), weight: 1 + k / 3 }); }
  // untested combinations
  const mats = ents.filter((e) => ["material", "organism"].includes(e.type) && papersOf(e).size >= 2);
  const conds = ents.filter((e) => ["condition", "process", "method"].includes(e.type) && papersOf(e).size >= 2);
  for (const m of mats) for (const c of conds) {
    const both = claimsOf(p, m).filter((f) => (f.about || []).includes(c.id)).length;
    if (!both) out.push({ kind: "untested", title: `Not studied together: ${m.name} × ${c.name}`, detail: `${m.name} appears in ${papersOf(m).size} papers and ${c.name} in ${papersOf(c).size}, but no claim covers both.`, claims: [claimsOf(p, m)[0], claimsOf(p, c)[0]].filter(Boolean), weight: Math.min(papersOf(m).size, papersOf(c).size) });
  }
  // narrow ranges per material and parameter
  for (const m of mats) {
    const vals = {};
    for (const f of claimsOf(p, m)) for (const x of `${f.conditions || ""} ${f.claim}`.matchAll(PARAM_RE)) { const name = /^ph$/i.test(x[1]) ? "pH" : x[1].toLowerCase(); const key = name + (x[3] ? " (" + x[3] + ")" : ""); (vals[key] ||= []).push(+x[2]); }
    for (const [param, v] of Object.entries(vals)) if (v.length >= 3) { const lo = Math.min(...v), hi = Math.max(...v); out.push({ kind: "range", title: `Narrow range: ${param} for ${m.name}`, detail: `Only tested between ${lo} and ${hi} (${v.length} values in the claims).`, claims: claimsOf(p, m).slice(0, 3), weight: 1 + v.length / 3 }); }
  }
  return out.sort((a, b) => b.weight - a.weight).slice(0, 25);
}
const GAP_KIND = { conflict: "Conflict", thin: "Thin evidence", untested: "Untested combination", range: "Narrow range" };
async function explainGaps(cands) {
  const p = S.profile, side = readerSide();
  const list = cands.slice(0, 15).map((g, i) => `${i + 1}. [${GAP_KIND[g.kind]}] ${g.title}. ${g.detail}\n${g.claims.map(claimLine).join("\n")}`).join("\n\n");
  const text = await askSide(side, `You help a researcher find research gaps in their field "${p.name}" from their own knowledge base.`,
    `Below are candidate gaps detected automatically, each with supporting claims. Choose the 5 most promising for a new study. For each: a one-line title, why it matters (2 to 3 sentences, citing the claims with their [S#: "quote"] markers copied exactly), what could explain it if it is a conflict, and a concrete study design (one or two sentences). Drop candidates that are artefacts of how the data were extracted. Use Markdown with a ### heading per gap.\n\n${list}`, { reader: true, maxTokens: 4000 });
  return text;
}
function showGaps() {
  const p = S.profile, cands = gapCandidates(p);
  modal(`<h3>Research gaps</h3><p class="muted small">Found in ${esc(p.name)}'s knowledge graph (${(p.findings || []).length} claims, ${(p.entities || []).length} topics), without any model. "Explain and rank" asks ${esc(sideName(readerSide()))} to pick the strongest and suggest studies.</p>
    <div id="gapAi"></div>
    <div class="group list" style="margin-top:12px">${cands.map((g) => `<div class="li"><div class="li-main"><div class="li-title">${esc(g.title)} <span class="acc ${g.kind === "conflict" ? "acc-part" : "acc-full"}">${GAP_KIND[g.kind]}</span></div><div class="li-meta">${esc(g.detail)}</div></div></div>`).join("") || `<div class="li"><div class="li-meta">No gaps detected yet. Gaps appear as more documents are deep-read and topics accumulate claims.</div></div>`}</div>
    <div class="row"><button class="ghost" id="gapChat" ${cands.length ? "" : "disabled"}>Discuss in chat</button><span style="flex:1"></span><button class="ghost" onclick="closeModal()">Close</button><button class="primary" id="gapGo" ${cands.length ? "" : "disabled"}>Explain and rank</button></div>`);
  $("gapGo").onclick = async () => {
    $("gapGo").disabled = true; $("gapGo").textContent = "Working…";
    try { const text = await explainGaps(cands); p.gapsReport = { at: Date.now(), text }; saveProfiles(); const box = $("gapAi"); box.className = "topic-summary"; box.innerHTML = ""; box.appendChild(md(text));
      box.querySelectorAll(".ev[data-s]").forEach((x) => (x.onclick = () => showEvidence(x.dataset.s, decodeURIComponent(x.dataset.q || "")))); $("gapGo").textContent = "Done"; }
    catch (e) { $("gapGo").disabled = false; $("gapGo").textContent = "Explain and rank"; status(e.message, true); }
  };
  $("gapChat").onclick = () => {
    closeModal(); closeSheets();
    $("input").value = `Help me choose a research question. These gaps were found in my knowledge base:\n${cands.slice(0, 8).map((g) => `- ${g.title}: ${g.detail}`).join("\n")}\nWhich is most promising for a new study, and what design would test it?`;
    autoGrow(); $("input").focus();
  };
  if (p.gapsReport) { const box = $("gapAi"); box.className = "topic-summary"; box.appendChild(md(p.gapsReport.text)); box.insertAdjacentHTML("beforeend", `<div class="li-meta">From ${new Date(p.gapsReport.at).toLocaleDateString()}</div>`); box.querySelectorAll(".ev[data-s]").forEach((x) => (x.onclick = () => showEvidence(x.dataset.s, decodeURIComponent(x.dataset.q || "")))); }
}
