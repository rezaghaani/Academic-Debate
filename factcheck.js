/* Academic Debate: fact-check a manuscript against the profile's library.
   Every sentence that states something checkable is compared with the most
   relevant passages (and with the document it cites, if it cites one from the
   library). A model labels it supported, partly supported, unsupported or
   contradicted, quoting the evidence; the quote is then checked against the
   document, and a verdict whose quote can't be found is downgraded. Results are
   highlighted in the paper; click a highlighted sentence for the evidence and a
   one-click "Ask to fix". */
"use strict";

const FC_LABEL = { supported: "Supported", partial: "Partly supported", unsupported: "No support in the library", contradicted: "Contradicted by the library", unverified: "Evidence quote not found" };
const FC_CLASS = { supported: "fc-ok", partial: "fc-part", unverified: "fc-part", unsupported: "fc-none", contradicted: "fc-bad" };
const textOf = (latex) => { const el = document.createElement("div"); el.innerHTML = inline(latex); return el.textContent.replace(/\s+/g, " ").trim(); };

function manuscriptSentences(d) {
  const out = [];
  d.parsed.blocks.forEach((b, i) => {
    if (!["para", "textenv", "list"].includes(b.kind)) return;
    const body = b.kind === "list" ? b.src.replace(/\\item\b/g, "\n\n") : b.src.replace(/^\\begin\{[^}]+\}(\[[^\]]*\])?|\\end\{[^}]+\}$/g, "");
    for (const s of sentenceTokens(body)) {
      if (s === "¶") continue;
      const text = textOf(s);
      if (text.split(" ").length < 6) continue;
      out.push({ block: i, latex: s, text });
    }
  });
  return out;
}
function bestChunkOfSource(sid, query) {
  const q = new Set(tokens(query)); let best = null, bs = -1;
  for (const c of KB.chunks) if (c.sid === sid) { const s = tokens(c.t).reduce((a, w) => a + (q.has(w) ? 1 : 0), 0); if (s > bs) { bs = s; best = c; } }
  return best;
}
async function evidenceFor(items) {
  await buildKB();
  let vecs = null;
  if (KB.emb && cfg("oaiKey")) { vecs = []; for (let i = 0; i < items.length; i += 96) vecs.push(...await embed(items.slice(i, i + 96).map((x) => x.text))); }
  const p = S.profile;
  return items.map((it, k) => {
    const lex = bm25(it.text, 20);
    let sem = [];
    if (vecs) { const qv = vecs[k], rows = KB.embRows.length, sc = new Float32Array(rows); for (let r = 0; r < rows; r++) { let d = 0; const o = r * EMB_DIM; for (let j = 0; j < EMB_DIM; j++) d += KB.emb[o + j] * qv[j]; sc[r] = d; } sem = [...sc.keys()].sort((a, b) => sc[b] - sc[a]).slice(0, 20).map((r) => KB.embRows[r]); }
    const fused = new Map(); [lex, sem].forEach((l) => l.forEach((idx, r) => fused.set(idx, (fused.get(idx) || 0) + 1 / (60 + r))));
    const per = new Map(), ev = [];
    for (const [idx] of [...fused.entries()].sort((a, b) => b[1] - a[1])) { const c = KB.chunks[idx]; if ((per.get(c.sid) || 0) >= 2) continue; per.set(c.sid, (per.get(c.sid) || 0) + 1); ev.push(c); if (ev.length >= 4) break; }
    // documents the sentence cites (S-numbers or BibTeX keys matched to library documents)
    const cites = citedKeys(it.latex).map((key) => p.sources.find((s) => "S" + s.n === key || s.ref?.key === key)).filter(Boolean);
    for (const s of cites) { const c = bestChunkOfSource(s.id, it.text); if (c && !ev.includes(c)) ev.unshift(c); }
    it.cites = cites.map((s) => s.n);
    return ev;
  });
}
const FC_PROMPT = `You check sentences from a researcher's manuscript against passages from their own library. For each numbered sentence decide:
- "none": the sentence makes no checkable factual claim (aims, structure, opinion, method description of this work)
- "supported": a passage clearly states it
- "partial": a passage supports part of it, or states it with different numbers, conditions or scope
- "unsupported": none of the passages address it
- "contradicted": a passage states the opposite or a clearly different value
For supported, partial and contradicted, give the source number and a quote copied word for word from that passage (under 40 words). If the sentence cites a document, judge first whether THAT document supports it, and say so in the note.
Return ONLY JSON in a \`\`\`json block: {"results":[{"i":1,"verdict":"supported","source":3,"quote":"...","note":"one short sentence"}]}`;

async function runFactCheck() {
  const d = S.doc; flushEdits();
  const p = S.profile;
  if (!p.sources.some((s) => s.learn?.indexed)) { status("The library has no learned documents yet. Add papers in the Library first.", true); return; }
  const items = manuscriptSentences(d);
  if (!items.length) { status("No sentences to check.", true); return; }
  const side = readerSide(), batches = Math.ceil(items.length / 12);
  if (!confirm(`Check ${items.length} sentences against ${p.sources.length} library documents? This takes about ${batches} call${batches > 1 ? "s" : ""} to ${sideName(side)}.`)) return;
  setBusy(true);
  try {
    status("Finding evidence for each sentence…");
    const evs = await evidenceFor(items);
    const results = [];
    for (let b = 0; b < items.length; b += 12) {
      if (!S.busy) break;
      status(`Checking sentences ${b + 1}–${Math.min(b + 12, items.length)} of ${items.length}…`);
      const chunk = items.slice(b, b + 12), seen = new Map();
      const lines = chunk.map((it, k) => {
        const refs = evs[b + k].map((c) => { const key = c.sid + ":" + c.at; if (!seen.has(key)) seen.set(key, c); return `P${[...seen.keys()].indexOf(key) + 1}`; });
        return `${k + 1}. ${it.latex}${it.cites.length ? ` (cites S${it.cites.join(", S")})` : ""}\n   evidence: ${refs.join(", ") || "none"}`;
      }).join("\n");
      const passages = [...seen.values()].map((c, k) => `<passage id="P${k + 1}" source="S${c.n}"${c.page ? ` page="${c.page}"` : ""}>\n${c.t}\n</passage>`).join("\n");
      const text = await askSide(side, FC_PROMPT, `<passages>\n${passages}\n</passages>\n\n<sentences>\n${lines}\n</sentences>`, { reader: true, maxTokens: 6000 });
      let out; try { out = parseJson(text).results || []; } catch { out = []; }
      for (const r of out) {
        const it = chunk[(+r.i || 0) - 1]; if (!it || !r.verdict || r.verdict === "none") continue;
        let verdict = r.verdict, n = +r.source || null, q = r.quote || "";
        const src = n && p.sources.find((s) => s.n === n);
        if (verdict !== "unsupported") { const hit = src?.text && q ? locateQuote(src.text, q) : null; if (!hit) verdict = verdict === "contradicted" ? "unsupported" : "unverified"; }
        results.push({ id: uid(), block: it.block, text: it.text, latex: it.latex, verdict, n, q, note: String(r.note || "").slice(0, 300), cites: it.cites });
      }
    }
    d.factcheck = { at: Date.now(), by: sideName(side), checked: items.length, items: results };
    saveDocs(); renderPaper(); showFactSummary();
  } catch (e) { status("Fact-check failed: " + e.message, true); }
  finally { setBusy(false); }
}

// ---------- highlights (CSS Custom Highlight API: no change to the editable text) ----------
const FC_RANGES = [];
function textRange(root, needle) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = []; let all = "";
  while (walker.nextNode()) { const t = walker.currentNode; if (t.parentElement.closest(".ax-hide")) continue; nodes.push([t, all.length]); all += t.nodeValue; }
  const norm = all.replace(/\s/g, " "), key = needle.slice(0, 60).replace(/\s/g, " ");
  let at = norm.indexOf(key);
  if (at < 0) at = norm.replace(/ /g, " ").indexOf(key.replace(/ /g, " "));
  if (at < 0) return null;
  const end = Math.min(all.length, at + needle.length);
  const pos = (off) => { for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i][1] <= off) return [nodes[i][0], Math.min(off - nodes[i][1], nodes[i][0].nodeValue.length)]; return null; };
  const s = pos(at), e = pos(end); if (!s || !e) return null;
  const r = document.createRange(); r.setStart(...s); r.setEnd(...e); return r;
}
function paintFactCheck() {
  FC_RANGES.length = 0;
  if (!window.CSS?.highlights) return;
  for (const c of Object.values(FC_CLASS)) CSS.highlights.delete(c);
  const d = S.doc; if (!d?.factcheck || ED.view !== "text") return;
  const groups = {};
  for (const it of d.factcheck.items) {
    const el = $("paper").querySelector(`[data-i="${it.block}"]`); if (!el) continue;
    const r = textRange(el, it.text); if (!r) continue;
    (groups[FC_CLASS[it.verdict]] ||= []).push(r); FC_RANGES.push([r, it]);
  }
  for (const [c, rs] of Object.entries(groups)) CSS.highlights.set(c, new Highlight(...rs));
}
function factAt(x, y) {
  const pos = document.caretPositionFromPoint ? document.caretPositionFromPoint(x, y) : null;
  const cr = pos ? (() => { const r = document.createRange(); r.setStart(pos.offsetNode, pos.offset); return r; })() : document.caretRangeFromPoint?.(x, y);
  if (!cr) return null;
  return FC_RANGES.find(([r]) => r.isPointInRange(cr.startContainer, cr.startOffset))?.[1] || null;
}
function showFact(it) {
  const src = it.n && S.profile.sources.find((s) => s.n === it.n);
  modal(`<h3>${esc(FC_LABEL[it.verdict])}</h3><blockquote class="ev-ctx">${esc(it.text)}</blockquote>
    ${it.note ? `<p class="small" style="margin-top:10px">${esc(it.note)}</p>` : ""}
    ${it.q && src ? `<p class="small" style="margin-top:8px"><span class="ev ev-${it.verdict === "unverified" ? "notfound" : "ok"}" data-s="${it.n}" data-q="${encodeURIComponent(it.q)}">S${it.n}</span> “${esc(it.q)}” · ${esc(src.title.slice(0, 80))}</p>` : ""}
    <div class="row"><button class="ghost" id="fcDismiss">Dismiss</button><span style="flex:1"></span><button class="ghost" onclick="closeModal()">Close</button>${it.verdict !== "supported" ? `<button class="primary" id="fcFix">Ask to fix</button>` : ""}</div>`);
  $("modalBody").querySelector(".ev[data-s]")?.addEventListener("click", (e) => showEvidence(e.target.dataset.s, decodeURIComponent(e.target.dataset.q)));
  $("fcDismiss").onclick = () => { S.doc.factcheck.items = S.doc.factcheck.items.filter((x) => x !== it); saveDocs(); closeModal(); paintFactCheck(); };
  $("fcFix")?.addEventListener("click", () => {
    closeModal();
    S.target = { from: it.block, to: it.block, text: it.text }; renderTarget();
    $("input").value = it.verdict === "contradicted" ? `This sentence is contradicted by the library (${it.note}). Revise it so it matches the evidence, with citations.`
      : it.verdict === "unsupported" ? `This sentence has no support in the library. Revise it to what the library supports, or mark what needs a source.`
      : `This sentence is only partly supported (${it.note}). Revise it to match the evidence exactly, with citations.`;
    autoGrow(); document.body.classList.add("show-chat"); $("input").focus();
  });
}
function showFactSummary() {
  const fc = S.doc.factcheck, by = (v) => fc.items.filter((x) => x.verdict === v);
  const problems = [...by("contradicted"), ...by("unsupported"), ...by("unverified"), ...by("partial")];
  modal(`<h3>Fact-check</h3><p class="muted small">${fc.checked} sentences checked by ${esc(fc.by)} against the library, ${new Date(fc.at).toLocaleString()}. Highlighted sentences in the paper: double-click one for its evidence and "Ask to fix".</p>
    <div class="fc-counts"><span class="fc-k fc-ok">${by("supported").length} supported</span><span class="fc-k fc-part">${by("partial").length + by("unverified").length} partly / unverified</span><span class="fc-k fc-none">${by("unsupported").length} without support</span><span class="fc-k fc-bad">${by("contradicted").length} contradicted</span></div>
    <div class="group list" style="margin-top:12px">${problems.map((it) => `<div class="li"><div class="li-main"><div class="li-title fnd">${esc(it.text.slice(0, 200))}</div><div class="li-meta">${esc(FC_LABEL[it.verdict])}${it.note ? " · " + esc(it.note) : ""}</div></div><div class="li-btns"><button data-fcgo="${it.id}">Show</button></div></div>`).join("") || `<div class="li"><div class="li-meta">No problems found.</div></div>`}</div>
    <div class="row"><button class="primary" onclick="closeModal()">Done</button></div>`);
  $("modalBody").querySelectorAll("[data-fcgo]").forEach((b) => (b.onclick = () => {
    const it = fc.items.find((x) => x.id === b.dataset.fcgo); closeModal();
    const el = $("paper").querySelector(`[data-i="${it.block}"]`); el?.scrollIntoView({ behavior: "smooth", block: "center" }); el?.classList.add("flash"); setTimeout(() => el?.classList.remove("flash"), 1800);
  }));
}
function initFactCheck() {
  $("edFact").onclick = () => { if (S.doc?.factcheck && !confirm("Run the fact-check again? (Cancel shows the last results.)")) { showFactSummary(); return; } runFactCheck(); };
  $("edRefs").onclick = openReferences;
  $("paper").addEventListener("dblclick", (e) => { const it = factAt(e.clientX, e.clientY); if (it) { getSelection().removeAllRanges(); showFact(it); } });
}
