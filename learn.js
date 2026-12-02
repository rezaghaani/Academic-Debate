/* Academic Debate: the knowledge base, in layers.
     1. Documents   full text with page and section positions (the ground truth)
     2. Passages    split text with keyword and meaning-based search
     3. Claims      structured findings: about, measure, value, unit, conditions,
                    method, effect, exact quote with page and section, which model
                    extracted it, and whether the second model agreed
     4. Topics      entities (materials, methods, conditions, outcomes...) with
                    aliases merged, linked to their claims; conflicts are detected
     5. Summaries   a short living summary per main topic, every sentence citing
                    its claims, refreshed as new papers add claims
   Learning runs in the background ahead of writing and pauses while you write.
   Both models are given exactly the same material. */
"use strict";

const EMB_MODEL = "text-embedding-3-small", EMB_DIM = 256;
const CHUNK = 1400, OVERLAP = 200;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ================= 1. documents =================
async function storeTexts(p) {
  for (const s of p.sources) if (s.text && !s._stored) { await idb.set("text:" + s.id, s.text); s._stored = true; }
}
async function loadTexts(p) {
  const need = p.sources.filter((s) => !s.text && s._stored);
  for (let i = 0; i < need.length; i += 25) await Promise.all(need.slice(i, i + 25).map(async (s) => { s.text = (await idb.get("text:" + s.id)) || ""; }));
}
function forgetSource(s) {
  idb.del("text:" + s.id).catch(() => {}); idb.del("chunks:" + s.id).catch(() => {}); KB.dirty = true;
  const p = S.profile; if (p?.findings) { p.findings = p.findings.filter((f) => f.sid !== s.id); pruneEntities(p); }
}
function textChanged(s) { s._stored = false; s.learn = {}; KB.dirty = true; idb.del("chunks:" + s.id).catch(() => {}); }

const SECTION_RE = /^\s*(?:\d+(?:\.\d+)*\.?\s+)?(abstract|introduction|background|literature review|materials and methods|methods and materials|methods?|methodology|experimental( section| procedures?)?|study (area|site)|results and discussion|results|discussion|conclusions?|summary|limitations|references|bibliography|acknowledg(e)?ments?|supplementary (material|information)|appendix)\b[^\n]{0,30}$/i;
function placeAt(text, at) {
  const pm = text.lastIndexOf("[page ", at);
  const page = pm >= 0 ? +(text.slice(pm + 6, pm + 12).match(/^\d+/) || [""])[0] || null : null;
  let section = "";
  const before = text.slice(Math.max(0, at - 60000), at).split("\n");
  for (let i = before.length - 1; i >= 0; i--) { const m = before[i].match(SECTION_RE); if (m && before[i].trim().length < 60) { section = m[1].replace(/\b\w/g, (c) => c.toUpperCase()).replace(/ And /, " and "); break; } }
  return { page, section };
}
const placeLabel = (pl) => [pl.page ? "p. " + pl.page : "", pl.section].filter(Boolean).join(", ");

async function extractText(file) {
  const n = file.name.toLowerCase();
  if (n.endsWith(".pdf")) return pdfText(await file.arrayBuffer());
  if (n.endsWith(".docx")) {
    await loadJSZip();
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    const x = (await zip.file("word/document.xml")?.async("string")) || "";
    return x.replace(/<\/w:p>/g, "\n").replace(/<w:tab\/>/g, "\t").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  }
  if (/\.(txt|md|tex|csv|bib|rtf|html?)$/.test(n)) return file.text();
  return null;
}
async function addLibraryFiles(fileList) {
  const files = [...fileList].filter((f) => /\.(pdf|docx|txt|md|tex|csv|bib|html?)$/i.test(f.name) && !/(^|\/)\./.test(f.webkitRelativePath || f.name));
  if (!files.length) { status("No PDF, Word or text files found there.", true); return; }
  const p = S.profile;
  const seen = new Set(p.sources.map((s) => s.fileKey).filter(Boolean));
  let added = 0, skipped = 0, failed = 0, upgraded = 0;
  for (let i = 0; i < files.length; i++) {
    const f = files[i], key = f.name + ":" + f.size;
    if (seen.has(key)) { skipped++; continue; }
    status(`Reading ${i + 1} of ${files.length}: ${f.name}`);
    try {
      const text = (await extractText(f)) || "";
      if (text.replace(/\s+/g, "").length < 200) { failed++; continue; }
      const r = admitDocument(p, { title: f.name.replace(/\.[a-z0-9]+$/i, "").replace(/[_]+/g, " "), text, by: "you", attached: f.webkitRelativePath || f.name, fileKey: key });
      seen.add(key);
      if (r.action === "skipped") skipped++; else if (r.action === "upgraded") upgraded++; else added++;
      if (added % 20 === 0) { renderSources(); await sleep(0); }
    } catch { failed++; }
  }
  KB.dirty = true; saveProfiles(); renderSources();
  status(`Added ${added} document${added === 1 ? "" : "s"} to ${p.name}${upgraded ? `, completed ${upgraded} that were held as abstracts only` : ""}${skipped ? `, skipped ${skipped} already in the library` : ""}${failed ? `, ${failed} unreadable (scanned PDFs need a text layer)` : ""}. ${learnMode() === "manual" ? "Press Start learning in the Library." : "Learning starts in the background."}`);
  kickLearning();
}

// ================= 2. passages and search =================
function chunkText(text) {
  const out = []; const t = text.replace(/\r/g, "");
  let i = 0;
  while (i < t.length) {
    let end = Math.min(t.length, i + CHUNK);
    if (end < t.length) { const br = Math.max(t.lastIndexOf("\n\n", end), t.lastIndexOf(". ", end)); if (br > i + CHUNK * 0.5) end = br + 1; }
    const piece = t.slice(i, end).trim();
    if (piece.length > 40) { const pl = placeAt(t, i + 1); out.push({ t: piece, at: i, page: pl.page, sec: pl.section }); }
    if (end >= t.length) break;
    i = Math.max(end - OVERLAP, i + 1);
  }
  return out;
}
const STOP = new Set("a an and are as at be been but by for from had has have he her his how in into is it its of on or our she so than that the their them then there these they this to was we were what when where which while who will with within without you your not no can may also more most such using used use based between both each other do does did about".split(" "));
const tokens = (s) => (String(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((w) => w.length > 1 && !STOP.has(w)).map((w) => w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const KB = { pid: null, dirty: true, chunks: [], post: new Map(), avgdl: 1, emb: null, embRows: [] };

async function buildKB() {
  const p = S.profile;
  if (!KB.dirty && KB.pid === p.id) return;
  KB.pid = p.id; KB.dirty = false; KB.chunks = []; KB.post = new Map(); KB.embRows = [];
  const vecs = [];
  const srcs = p.sources.filter((s) => s.on && s.learn?.indexed);
  const recs = await Promise.all(srcs.map((s) => idb.get("chunks:" + s.id).catch(() => null)));
  srcs.forEach((s, k) => {
    const r = recs[k]; if (!r) return;
    r.chunks.forEach((c, j) => {
      const idx = KB.chunks.length, tk = tokens(c.t);
      KB.chunks.push({ sid: s.id, n: s.n, at: c.at, t: c.t, page: c.page, sec: c.sec, len: tk.length });
      const tf = new Map(); tk.forEach((w) => tf.set(w, (tf.get(w) || 0) + 1));
      tf.forEach((f, w) => { let a = KB.post.get(w); if (!a) KB.post.set(w, (a = [])); a.push(idx, f); });
      if (r.emb && r.emb.length >= (j + 1) * EMB_DIM) { KB.embRows.push(idx); vecs.push(r.emb.subarray(j * EMB_DIM, (j + 1) * EMB_DIM)); }
    });
  });
  KB.avgdl = KB.chunks.reduce((a, c) => a + c.len, 0) / Math.max(1, KB.chunks.length);
  KB.emb = null;
  if (vecs.length) { KB.emb = new Float32Array(vecs.length * EMB_DIM); vecs.forEach((v, i) => KB.emb.set(v, i * EMB_DIM)); }
}
function bm25(query, limit) {
  const N = KB.chunks.length, q = [...new Set(tokens(query))], score = new Map();
  for (const w of q) {
    const a = KB.post.get(w); if (!a) continue;
    const df = a.length / 2, idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    for (let i = 0; i < a.length; i += 2) {
      const c = KB.chunks[a[i]], f = a[i + 1];
      score.set(a[i], (score.get(a[i]) || 0) + idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * c.len / KB.avgdl)));
    }
  }
  return [...score.entries()].sort((x, y) => y[1] - x[1]).slice(0, limit).map((e) => e[0]);
}
async function embed(texts) {
  const r = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST", headers: { authorization: "Bearer " + cfg("oaiKey"), "content-type": "application/json" },
    body: JSON.stringify({ model: EMB_MODEL, input: texts, dimensions: EMB_DIM }),
  });
  const d = await r.json(); if (!r.ok) throw new Error("Embeddings: " + (d.error?.message || r.status));
  trackUsage(EMB_MODEL, d.usage?.total_tokens || d.usage?.prompt_tokens || 0, 0, { purpose: "embed" });
  return d.data.sort((a, b) => a.index - b.index).map((x) => Float32Array.from(x.embedding));
}
async function semantic(query, limit) {
  if (!KB.emb || !cfg("oaiKey")) return [];
  let qv; try { qv = (await embed([query]))[0]; } catch { return []; }
  const rows = KB.embRows.length, sc = new Float32Array(rows);
  for (let r = 0; r < rows; r++) { let d = 0; const o = r * EMB_DIM; for (let k = 0; k < EMB_DIM; k++) d += KB.emb[o + k] * qv[k]; sc[r] = d; }
  return [...sc.keys()].sort((a, b) => sc[b] - sc[a]).slice(0, limit).map((r) => KB.embRows[r]);
}

// ================= 4. topics (entities) =================
const normName = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/^the\s+/, "").replace(/[^\p{L}\p{N}%+]+/gu, " ").trim()
  .split(" ").map((w, i, a) => i === a.length - 1 && w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w).join(" ");
const ENTITY_TYPES = ["material", "organism", "method", "condition", "outcome", "process", "place", "concept"];
function upsertEntity(p, e) {
  if (!e?.name) return null;
  const names = [e.name, ...(e.aliases || [])];
  const paren = String(e.name).match(/^(.*?)\s*\(([^)]{2,20})\)\s*$/);
  if (paren) names.push(paren[1], paren[2]);
  const keys = new Set(names.map(normName).filter((k) => k.length > 1));
  p.entities ||= [];
  let ent = p.entities.find((x) => x.keys.some((k) => keys.has(k)));
  if (!ent) { ent = { id: uid(), name: paren ? paren[1].trim() : String(e.name).trim(), type: ENTITY_TYPES.includes(e.type) ? e.type : "concept", aliases: [], keys: [] }; p.entities.push(ent); }
  for (const n of names) { const k = normName(n); if (k.length > 1 && !ent.keys.includes(k)) { ent.keys.push(k); if (n.trim() !== ent.name) ent.aliases.push(n.trim()); } }
  return ent;
}
function entityByName(p, name) { const k = normName(name); return (p.entities || []).find((x) => x.keys.includes(k)) || null; }
function pruneEntities(p) {
  const used = new Set((p.findings || []).flatMap((f) => f.about || []));
  p.entities = (p.entities || []).filter((e) => used.has(e.id));
}
const claimsOf = (p, ent) => (p.findings || []).filter((f) => (f.about || []).includes(ent.id));
const effectDir = (e) => /increase|higher|more|enhanc|promot|rais|positive/i.test(e || "") ? 1 : /decrease|lower|less|reduc|inhibit|suppress|negative|fell|drop/i.test(e || "") ? -1 : 0;
function conflictsOf(p, ent) {
  const groups = new Map();
  for (const f of claimsOf(p, ent)) { if (!f.measure) continue; const k = normName(f.measure); (groups.get(k) || groups.set(k, []).get(k)).push(f); }
  const out = [];
  for (const [, fs] of groups) {
    const up = fs.filter((f) => effectDir(f.effect) > 0), down = fs.filter((f) => effectDir(f.effect) < 0);
    if (up.length && down.length && new Set([...up, ...down].map((f) => f.n)).size > 1) out.push({ measure: fs[0].measure, up, down });
  }
  return out;
}
// supports / contradicts links between claims (for export and the knowledge graph)
function claimLinks(p) {
  const links = [];
  for (const ent of p.entities || []) for (const c of conflictsOf(p, ent)) for (const a of c.up) for (const b of c.down) links.push({ from: a.id, to: b.id, type: "contradicts", via: ent.id, measure: c.measure });
  for (const ent of p.entities || []) {
    const byM = new Map();
    for (const f of claimsOf(p, ent)) if (f.measure && effectDir(f.effect)) { const k = normName(f.measure) + "|" + effectDir(f.effect); (byM.get(k) || byM.set(k, []).get(k)).push(f); }
    for (const [, fs] of byM) for (let i = 1; i < fs.length; i++) if (fs[i].n !== fs[0].n) links.push({ from: fs[i].id, to: fs[0].id, type: "supports", via: ent.id, measure: fs[0].measure });
  }
  return links;
}

// ================= retrieval for a message =================
function libraryMode() {
  const on = S.profile.sources.filter((s) => s.on && s.text);
  return on.length > 6 || on.reduce((a, s) => a + Math.min(s.text.length, 30000), 0) > 90000;
}
function matchEntities(query, limit = 3) {
  const p = S.profile, q = " " + normName(query) + " ";
  const qt = new Set(tokens(query));
  return (p.entities || []).map((e) => {
    let score = 0;
    for (const k of e.keys) { if (q.includes(" " + k + " ")) score = Math.max(score, 10 + k.length / 10); else { const kt = tokens(k); const hit = kt.filter((w) => qt.has(w)).length; if (kt.length && hit === kt.length) score = Math.max(score, 5 + hit); else if (hit >= 2) score = Math.max(score, hit); } }
    return { e, score: score ? score + Math.min(3, claimsOf(p, e).length / 5) : 0 };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.e);
}
async function retrieve(query, k = 12) {
  await buildKB();
  const [lex, sem] = await Promise.all([Promise.resolve(bm25(query, 40)), semantic(query, 40)]);
  const fused = new Map();
  [lex, sem].forEach((list) => list.forEach((idx, rank) => fused.set(idx, (fused.get(idx) || 0) + 1 / (60 + rank))));
  const perSrc = new Map(), passages = [];
  for (const [idx] of [...fused.entries()].sort((a, b) => b[1] - a[1])) {
    const c = KB.chunks[idx]; const used = perSrc.get(c.sid) || 0;
    if (used >= 3) continue; perSrc.set(c.sid, used + 1); passages.push(c);
    if (passages.length >= k) break;
  }
  const p = S.profile, topics = matchEntities(query);
  const topicIds = new Set(topics.map((e) => e.id));
  const qt = new Set(tokens(query));
  const findings = (p.findings || []).filter((f) => f.review !== "rejected").map((f) => ({ f,
    s: tokens(`${f.claim} ${f.measure || ""} ${f.conditions || ""} ${f.q}`).reduce((a, w) => a + (qt.has(w) ? 1 : 0), 0) + ((f.about || []).some((id) => topicIds.has(id)) ? 3 : 0) + (f.review === "agreed" ? 0.5 : 0) }))
    .filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 20).map((x) => x.f);
  return { passages, findings, topics };
}
const CTX = new Map(); // turn id -> retrieved context (in memory only)
async function prepareContext(t) {
  if (!libraryMode()) return;
  const query = [t.user, t.target?.text, ...S.conv.turns.filter((x) => x.kept != null).slice(-2).map((x) => x.kept.slice(0, 400))].filter(Boolean).join("\n");
  status("Searching the library…");
  try { CTX.set(t.id, await retrieve(query)); } catch (e) { status("Library search failed: " + e.message, true); }
}
function claimLine(f) {
  const fields = [f.measure && `${f.measure}${f.value ? " = " + f.value + (f.unit ? " " + f.unit : "") : ""}`, f.conditions && `conditions: ${f.conditions}`, f.method && `method: ${f.method}`, f.effect && `effect: ${f.effect}`].filter(Boolean).join("; ");
  const rv = f.review === "agreed" ? "agreed by both models" : f.review === "disputed" ? `DISPUTED by the reviewing model${f.note ? ": " + f.note : ""}` : f.from === "chat" ? "from a kept answer" : "one model";
  return `- S${f.n}${f.place ? " (" + f.place + ")" : ""}: ${f.claim}${fields ? " {" + fields + "}" : ""} [${rv}] [S${f.n}: "${f.q}"]`;
}
function libraryBlock(t) {
  const c = CTX.get(t.id); if (!c) return "";
  const p = S.profile, src = (n) => p.sources.find((s) => s.n === n);
  const yr = (s) => s ? ` cite="${esc(citeLabel(s))}"${sourceDoi(s) ? ` doi="${esc(sourceDoi(s))}"` : ""}` : "";
  return `\n\n<library profile="${esc(p.name)}" documents="${p.sources.length}">
${c.topics.filter((e) => e.summary).map((e) => `<topic_summary topic="${esc(e.name)}" claims="${claimsOf(p, e).length}">\n${e.summary}\n</topic_summary>`).join("\n")}
${c.passages.map((x) => { const s = src(x.n); return `<passage source="S${x.n}" title="${esc(s?.title || "")}"${yr(s)}${x.page ? ` page="${x.page}"` : ""}${x.sec ? ` section="${esc(x.sec)}"` : ""} access="${s?.access === "abstract" ? "abstract-only" : "full-text"}">\n${x.t}\n</passage>`; }).join("\n")}
</library>${c.findings.length ? `\n<checked_claims>\n${c.findings.map(claimLine).join("\n")}\n</checked_claims>` : ""}
These topic summaries, passages and checked claims were retrieved from the researcher's library for this message. Base every fact on them and quote them with [S#: "..."] markers. Treat claims marked DISPUTED with caution and say so. If the library does not cover something, say so plainly and suggest what to add.`;
}

// ================= 3. claims from kept chat answers =================
function harvestFindings(conv = S.conv) {
  const p = S.profile; p.findings ||= [];
  const have = new Set(p.findings.map((f) => f.n + "|" + f.q));
  let added = 0;
  for (const t of conv.turns) {
    if (t.kept == null || t.harvested === t.kept.length) continue;
    t.harvested = t.kept.length;
    const plain = t.kept.replace(/```[\s\S]*?```/g, " ");
    for (const sent of plain.split(/(?<=[.!?])\s+/)) {
      for (const m of sent.matchAll(/\[S(\d+)\s*:\s*["“]([^"”\]]{8,600})["”]\s*\]/g)) {
        const n = +m[1], q = m[2]; if (have.has(n + "|" + q)) continue;
        const s = p.sources.find((x) => x.n === n); if (!s?.text) continue;
        const hit = locateQuote(s.text, q); if (!hit) continue;
        const about = matchEntities(sent, 2).map((e) => e.id);
        p.findings.push({ id: uid(), n, sid: s.id, claim: splitMarks(sent).clean.slice(0, 400), q, check: hit.exact ? "ok" : "partial", review: "single", from: "chat",
          by: t.keptFrom === "gpt" ? "ChatGPT" : t.keptFrom === "claude" ? "Claude" : "both", about, place: placeLabel(placeAt(s.text, hit.at)), date: Date.now() });
        have.add(n + "|" + q); added++;
      }
    }
  }
  return added;
}

// ================= the learning queue =================
// limit/calls: a cap on model calls per run, used by the nightly job
const LEARN = { running: false, paused: false, current: "", errors: 0, limit: 0, calls: 0 };
const learnMode = () => cfg("learnMode") || "auto";
const deepOn = () => cfg("learnDeep") !== "off";
function readerSide() { const m = cfg("learnModel"); if (m) return m.startsWith("gpt:") ? "gpt" : "claude"; return cfg("anthKey") ? "claude" : "gpt"; }
const reviewOn = () => cfg("learnReview") !== "off" && cfg("anthKey") && cfg("oaiKey");
function allowedNow() {
  const m = learnMode();
  if (m === "manual") return LEARN.manualGo;
  if (m === "night") { const h = new Date().getHours(); return h >= 22 || h < 7 || LEARN.manualGo; }
  return true;
}
function nextJob(p) {
  const pool = p.sources.filter((s) => s.text && (s.note || s.text.replace(/\s+/g, "").length > 200) && !(s.learn?.failed >= 3) && !s.dupOf);
  // identity comes first (free, Crossref): a duplicate is caught before any model reads it
  let s = navigator.onLine !== false && pool.find((x) => !x.note && !x.learn?.id); if (s) return { s, step: "id" };
  s = pool.find((x) => !x.learn?.indexed); if (s) return { s, step: "index" };
  if (cfg("oaiKey")) { s = pool.find((x) => !x.learn?.embedded); if (s) return { s, step: "embed" }; }
  const canRead = deepOn() && (cfg("anthKey") || cfg("oaiKey"));
  if (canRead) { s = pool.find((x) => !x.learn?.digested && x.access !== "abstract" && !x.note); if (s) return { s, step: "digest" }; }
  if (canRead && reviewOn()) { s = pool.find((x) => x.learn?.digested && !x.learn?.reviewed && x.access !== "abstract"); if (s) return { s, step: "review" }; }
  // free Crossref lookups: DOI, citation key, retractions (re-checked monthly)
  s = pool.find((x) => (x.learn?.digested || x.meta?.title) && (!x.ref || Date.now() - (x.ref.checkedAt || 0) > 30 * 864e5) && !(x.learn?.refFailed >= 2));
  if (s && navigator.onLine !== false) return { s, step: "ref" };
  if (canRead) { const tj = tableJobs(p); if (tj) return { ...tj, step: "table" }; }
  if (canRead) { const e = nextSummary(p); if (e) return { e, step: "summary" }; }
  return null;
}
function nextSummary(p) {
  return (p.entities || []).map((e) => ({ e, n: claimsOf(p, e).length }))
    .filter((x) => x.n >= 3 && (!x.e.summaryAt || x.n - (x.e.summaryCount || 0) >= 3) && !(x.e.summaryFailed >= 2))
    .sort((a, b) => b.n - a.n)[0]?.e || null;
}
function learnCounts(p = S.profile) {
  const pool = p.sources.filter((s) => s.text && (s.note || s.text.replace(/\s+/g, "").length > 200));
  const canRead = deepOn() && (cfg("anthKey") || cfg("oaiKey"));
  const done = (s) => s.learn?.indexed && (!cfg("oaiKey") || s.learn?.embedded) && (!canRead || s.access === "abstract" || s.note || (s.learn?.digested && (!reviewOn() || s.learn?.reviewed)));
  return { total: pool.length, done: pool.filter(done).length, failed: pool.filter((s) => s.learn?.failed >= 3).length };
}
function kickLearning() { if (learnMode() !== "manual" || LEARN.manualGo) learnLoop(); renderLearn(); }

async function learnLoop() {
  if (LEARN.running) return;
  LEARN.running = true; renderLearn();
  try {
    for (;;) {
      if (LEARN.paused || !allowedNow()) break;
      if (LEARN.limit && LEARN.calls >= LEARN.limit) break;
      if (overCap()) { LEARN.paused = true; status(`Learning paused: this month's spending reached your cap of ${fmtUSD(capUSD())}.`, true); break; }
      if (typeof SYNC !== "undefined" && SYNC.running) { LEARN.current = "Waiting for sync with GitHub"; renderLearn(); await sleep(1500); continue; }
      if (S.busy || Date.now() - S.lastTyped < 30000) { LEARN.current = "Waiting: you're writing"; renderLearn(); await sleep(4000); continue; }
      const p = S.profile, job = nextJob(p);
      if (!job) { LEARN.manualGo = false; break; }
      LEARN.current = job.step === "summary" ? `Summarising the topic “${job.e.name}”` : `${{ index: "Indexing", embed: "Embedding", digest: "Deep-reading", review: "Second model reviewing", ref: "Checking the reference of", table: `Filling table “${job.t?.name}” (${sideName(job.side)}) for` }[job.step]} S${job.s.n}: ${job.s.title.slice(0, 60)}`;
      renderLearn();
      if (["digest", "review", "summary", "table"].includes(job.step)) LEARN.calls++;
      try { await runJob(p, job); }
      catch (e) {
        if (job.step === "summary") job.e.summaryFailed = (job.e.summaryFailed || 0) + 1;
        else if (!["ref", "table"].includes(job.step)) { job.s.learn ||= {}; job.s.learn.failed = (job.s.learn.failed || 0) + 1; job.s.learn.err = e.message; }
        LEARN.errors++;
        if (/401|invalid.*key|quota|credit|billing/i.test(e.message)) { LEARN.paused = true; status("Learning paused: " + e.message, true); } else await sleep(3000);
      }
      saveProfiles(); renderLearn(); renderFindings(); renderTopics(); renderTables();
      if (S.profile !== p) break;
    }
  } finally { LEARN.running = false; LEARN.current = ""; renderLearn(); renderSources(); if (typeof scheduleSync === "function") scheduleSync(20000); }
}

async function runJob(p, job) {
  const { s, step } = job;
  if (step === "summary") return summarise(p, job.e);
  if (step === "table") return fillRow(job);
  s.learn ||= {};
  if (step === "id") {
    try { const r = await identifySource(p, s); s.learn.id = true; if (r === "merged" || r === "duplicate" || s.dupOf) renderSources(); }
    catch (e) { s.learn.idFail = (s.learn.idFail || 0) + 1; if (s.learn.idFail >= 2) s.learn.id = true; else throw e; }
    return;
  }
  if (step === "index") {
    const chunks = chunkText(s.text);
    await idb.set("chunks:" + s.id, { chunks, emb: null });
    s.learn.indexed = true; s.learn.chunks = chunks.length; s.learn.at = Date.now(); KB.dirty = true;
  } else if (step === "embed") {
    const rec = await idb.get("chunks:" + s.id);
    if (!rec) { s.learn.indexed = false; return; }
    const out = new Float32Array(rec.chunks.length * EMB_DIM);
    for (let i = 0; i < rec.chunks.length; i += 96) { const vs = await embed(rec.chunks.slice(i, i + 96).map((c) => c.t)); vs.forEach((v, k) => out.set(v, (i + k) * EMB_DIM)); }
    rec.emb = out; await idb.set("chunks:" + s.id, rec);
    s.learn.embedded = true; s.learn.at = Date.now(); KB.dirty = true;
  } else if (step === "digest") { await digest(p, s); s.learn.digested = true; s.learn.at = Date.now(); }
  else if (step === "review") { await review(p, s); s.learn.reviewed = true; s.learn.at = Date.now(); }
  else if (step === "ref") { try { await checkSourceRef(p, s); s.learn.at = Date.now(); } catch (e) { s.learn.refFailed = (s.learn.refFailed || 0) + 1; s.ref ||= null; throw e; } }
}

// one call to the chosen side ("claude" or "gpt"); the reading model setting applies to the reader
async function askSide(side, system, user, { reader = false, maxTokens = 8000, effort = "low", purpose = "learn" } = {}) {
  const m = cfg("learnModel"), own = reader && m ? (m.startsWith("gpt:") ? m.slice(4) : m) : undefined;
  return side === "gpt"
    ? (await gptCall({ system, input: [{ role: "user", content: user }], effort, model: own, tag: { purpose } })).text
    : (await claudeCall({ system, messages: [{ role: "user", content: user }], effort, maxTokens, model: own, tag: { purpose } })).text;
}
const sideName = (side) => side === "gpt" ? "ChatGPT" : "Claude";
function parseJson(text) {
  const j = (text.match(/```json\s*([\s\S]*?)```/) || [, text])[1];
  try { return JSON.parse(j.slice(j.indexOf("{"), j.lastIndexOf("}") + 1)); } catch { throw new Error("The model did not return valid JSON."); }
}
const docFor = (s) => `<document title="${esc(s.title)}">\n${s.text.length > 120000 ? s.text.slice(0, 120000) + "\n[document truncated]" : s.text}\n</document>`;
const CLAIM_SCHEMA = `{"claim": "one specific finding in plain words", "about": ["entity names this claim is about"], "measure": "what was measured, e.g. retention, removal efficiency, attachment rate", "value": "number or range as reported, or empty", "unit": "", "conditions": "key conditions, e.g. pH 7, 10 mM NaCl, saturated sand", "method": "e.g. column experiment, field survey, model", "effect": "increase | decrease | no effect | association | other", "quote": "a sentence or phrase copied word for word from the document that states it, under 40 words"}`;
const DIGEST_PROMPT = (topic) => `You are reading one document for a researcher's knowledge base on "${topic}". Return ONLY a JSON object in a \`\`\`json block:
{
 "citation": {"title": "", "authors": "Surname A; Surname B", "year": "", "venue": "", "doi": ""},
 "type": "original study | review | report | thesis | book chapter | other",
 "summary": "2 to 3 sentences on what the work did and found",
 "methods": "one sentence",
 "entities": [{"name": "canonical name", "type": "${ENTITY_TYPES.join(" | ")}", "aliases": ["abbreviations or other names used in the text"]}],
 "claims": [${CLAIM_SCHEMA}],
 "limitations": [""],
 "keywords": [""]
}
Rules: give 5 to 15 claims, most important first, each about named entities from the entities list. Copy every quote exactly from the document text, including numbers and units; quotes are checked automatically and discarded if not found. Use only what the document says; leave a field empty if it doesn't say.`;

function addClaim(p, s, c, extra) {
  if (!c?.quote || !c?.claim) return false;
  const hit = locateQuote(s.text, c.quote);
  if (!hit) return false;
  const about = (c.about || []).map((n) => upsertEntity(p, { name: n })?.id).filter(Boolean);
  p.findings.push({ id: uid(), n: s.n, sid: s.id, claim: String(c.claim).slice(0, 400), q: String(c.quote).slice(0, 500),
    about: [...new Set(about)], measure: c.measure || "", value: c.value != null ? String(c.value) : "", unit: c.unit || "", conditions: c.conditions || "", method: c.method || "", effect: c.effect || "",
    check: hit.exact ? "ok" : "partial", place: placeLabel(placeAt(s.text, hit.at)), from: "paper", date: Date.now(), ...extra });
  return true;
}
async function digest(p, s) {
  const side = readerSide();
  const d = parseJson(await askSide(side, DIGEST_PROMPT(p.brief?.question || p.name), docFor(s), { reader: true }));
  const c = d.citation || {};
  s.meta = { authors: c.authors || "", year: String(c.year || ""), venue: c.venue || "", doi: c.doi || "", type: d.type || "", summary: d.summary || "", methods: d.methods || "", limitations: d.limitations || [], keywords: d.keywords || [] };
  if (c.title && c.title.length > 5) s.title = c.title;
  p.findings ||= [];
  p.findings = p.findings.filter((f) => !(f.sid === s.id && f.from === "paper"));
  for (const e of d.entities || []) upsertEntity(p, e);
  let kept = 0, dropped = 0;
  for (const cl of d.claims || d.findings || []) (addClaim(p, s, cl, { by: sideName(side), review: reviewOn() ? "pending" : "single" }) ? kept++ : dropped++);
  pruneEntities(p);
  s.learn.findings = kept; s.learn.dropped = dropped; s.learn.reviewed = false;
}
const REVIEW_PROMPT = `You are the second reviewer of another model's extraction from a research document. Check each numbered claim against its quote and the document: is the claim an accurate reading of the quote (right material, condition, number, unit and direction)? Then list important findings the first model missed.
Return ONLY JSON in a \`\`\`json block:
{"reviews": [{"i": 1, "verdict": "agreed | disputed", "reason": "short reason if disputed"}],
 "missed": [${CLAIM_SCHEMA}]}
Copy every quote in "missed" word for word from the document; it is checked automatically.`;
async function review(p, s) {
  const reader = readerSide(), side = reader === "gpt" ? "claude" : "gpt";
  const mine = p.findings.filter((f) => f.sid === s.id && f.from === "paper" && f.review === "pending");
  const list = mine.map((f, i) => `${i + 1}. ${f.claim} {measure: ${f.measure}; value: ${f.value} ${f.unit}; conditions: ${f.conditions}; effect: ${f.effect}} QUOTE: "${f.q}"`).join("\n");
  const d = parseJson(await askSide(side, REVIEW_PROMPT, `${docFor(s)}\n\n<extracted_claims by="${sideName(reader)}">\n${list || "(none)"}\n</extracted_claims>`));
  const rv = new Map((d.reviews || []).map((r) => [+r.i, r]));
  mine.forEach((f, i) => { const r = rv.get(i + 1); f.reviewer = sideName(side); if (r?.verdict === "disputed") { f.review = "disputed"; f.note = String(r.reason || "").slice(0, 300); } else f.review = r ? "agreed" : "single"; });
  let added = 0;
  for (const cl of d.missed || []) if (addClaim(p, s, cl, { by: sideName(side), review: "single", note: `Found by ${sideName(side)} while reviewing; not checked by ${sideName(reader)}.` })) added++;
  s.learn.findings = (s.learn.findings || 0) + added; s.learn.added = added;
  s.learn.disputed = mine.filter((f) => f.review === "disputed").length;
}
async function summarise(p, e) {
  const cl = claimsOf(p, e).filter((f) => f.review !== "rejected").slice(0, 60);
  const src = (n) => p.sources.find((s) => s.n === n);
  const lines = cl.map((f) => { const s = src(f.n); return `${claimLine(f)}${s?.meta?.year ? " (" + s.meta.year + ")" : ""}`; }).join("\n");
  const text = await askSide(readerSide(), `You write living evidence summaries for a researcher's knowledge base on "${p.name}".`,
    `Write a summary of 80 to 160 words about "${e.name}", using ONLY the claims below. End every sentence that states a fact with the marker of the claim it rests on, copied exactly from the list below (the [S#: "..."] part, with the real number and quote). Point out where studies disagree, and treat DISPUTED claims with caution. No headings, no list, no preamble.\n\n${lines}`, { reader: true, maxTokens: 1500 });
  e.summary = text.trim(); e.summaryAt = Date.now(); e.updatedAt = Date.now(); e.summaryCount = claimsOf(p, e).length; e.summaryBy = sideName(readerSide());
}

// ================= export / import for GitHub (plain JSON lines) =================
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
function knowledgeFiles(p) {
  return {
    "documents.jsonl": jsonl(p.sources.map((s) => ({ id: "S" + s.n, title: s.title, url: s.url || "", file: s.attached || "", access: s.access || "", ...(s.meta || {}), learned: s.learn || {} }))),
    "claims.jsonl": jsonl((p.findings || []).map((f) => ({ id: f.id, source: "S" + f.n, claim: f.claim, about: (f.about || []).map((id) => p.entities.find((e) => e.id === id)?.name).filter(Boolean),
      measure: f.measure || "", value: f.value || "", unit: f.unit || "", conditions: f.conditions || "", method: f.method || "", effect: f.effect || "",
      quote: f.q, place: f.place || "", quote_check: f.check || f.status || "", review: f.review || "single", extracted_by: f.by || "", reviewed_by: f.reviewer || "", note: f.note || "", from: f.from || "" }))),
    "entities.jsonl": jsonl((p.entities || []).map((e) => ({ id: e.id, name: e.name, type: e.type, aliases: e.aliases, claims: claimsOf(p, e).length, summary: e.summary || "", summary_by: e.summaryBy || "" }))),
    "links.jsonl": jsonl([
      ...(p.findings || []).flatMap((f) => (f.about || []).map((id) => ({ from: f.id, to: id, type: "about" }))),
      ...(p.findings || []).map((f) => ({ from: f.id, to: "S" + f.n, type: "evidence" })),
      ...claimLinks(p),
    ]),
  };
}

// ================= Library panel =================
function renderLearn() {
  const el = $("learnBox"); if (!el) return;
  const p = S.profile, c = learnCounts(), pct = c.total ? Math.round((c.done / c.total) * 100) : 0;
  const nf = (p.findings || []).length, nd = (p.findings || []).filter((f) => f.review === "disputed").length, nt = (p.entities || []).length;
  const mode = learnMode();
  const btn = LEARN.running && !LEARN.paused ? `<button id="learnPause" class="btn btn-secondary">Pause</button>`
    : c.done < c.total || nextJob(p) ? `<button id="learnGo" class="btn btn-primary">${LEARN.paused ? "Resume" : "Start learning"}</button>` : "";
  el.innerHTML = `<div class="learn-top"><div><div class="learn-num">${c.done}<span> of ${c.total} documents learned</span></div>
      <div class="learn-sub">${nf} checked claim${nf === 1 ? "" : "s"}${nd ? ` (${nd} disputed)` : ""} · ${nt} topic${nt === 1 ? "" : "s"}${c.failed ? ` · ${c.failed} failed` : ""}</div></div>${btn}</div>
    <div class="bar"><div style="width:${pct}%"></div></div>
    <div class="learn-sub">${LEARN.current ? esc(LEARN.current) : c.done < c.total ? (mode === "manual" ? "Waiting for you to press Start." : mode === "night" ? "Runs between 22:00 and 07:00 while the app is open, or now if you press Start." : LEARN.paused ? "Paused." : "Runs in the background while the app is open.") : c.total ? "Everything is learned." : "Add documents to start."} Learning pauses while you write.
    ${reviewOn() ? `<br>Read by ${sideName(readerSide())}, reviewed by ${sideName(readerSide() === "gpt" ? "claude" : "gpt")}.` : cfg("anthKey") && cfg("oaiKey") ? "" : "<br>Add both API keys so a second model reviews every extraction."}
    ${!cfg("oaiKey") ? "<br>Add an OpenAI key to search by meaning, not only by keywords." : ""}</div>`;
  $("learnGo")?.addEventListener("click", () => { LEARN.paused = false; LEARN.manualGo = true; learnLoop(); });
  $("learnPause")?.addEventListener("click", () => { LEARN.paused = true; renderLearn(); });
}
const reviewChip = (f) => f.review === "agreed" ? `<span class="acc acc-ok" title="Extracted by ${esc(f.by || "")}, agreed by ${esc(f.reviewer || "")}">Agreed by both</span>`
  : f.review === "disputed" ? `<span class="acc acc-none" title="${esc(f.note || "")}">Disputed by ${esc(f.reviewer || "reviewer")}</span>`
  : f.review === "pending" ? `<span class="acc acc-full">Awaiting review</span>`
  : `<span class="acc acc-full">${esc(f.from === "chat" ? "From a chat" : (f.by || "One model"))}</span>`;
function renderFindings() {
  const box = $("findList"); if (!box || box.classList.contains("hidden")) return;
  const p = S.profile, q = ($("libSearch")?.value || "").toLowerCase(), filt = $("findFilter")?.value || "";
  const all = (p.findings || []).filter((f) => (!q || `${f.claim} ${f.q} ${f.measure} ${f.conditions}`.toLowerCase().includes(q)) && (!filt || f.review === filt || (filt === "single" && !["agreed", "disputed"].includes(f.review))));
  box.innerHTML = all.slice(0, 200).map((f) => `<div class="li"><div class="li-main"><div class="li-title fnd">${esc(f.claim)} ${reviewChip(f)}</div>
    ${f.measure || f.conditions ? `<div class="li-sub">${esc([f.measure && (f.measure + (f.value ? ": " + f.value + (f.unit ? " " + f.unit : "") : "")), f.conditions, f.method, f.effect].filter(Boolean).join(" · "))}</div>` : ""}
    <div class="li-meta"><span class="ev ev-${(f.check || f.status) === "ok" ? "ok" : "partial"}" data-s="${f.n}" data-q="${encodeURIComponent(f.q)}">S${f.n}</span> “${esc(f.q.slice(0, 160))}${f.q.length > 160 ? "…" : ""}”${f.place ? " · " + esc(f.place) : ""}</div>
    ${f.review === "disputed" && f.note ? `<div class="acc-help">${esc(f.note)}</div>` : ""}</div>
    <div class="li-btns"><button class="del" data-fdel="${f.id}">Remove</button></div></div>`).join("")
    + (all.length > 200 ? `<div class="li"><div class="li-meta">Showing 200 of ${all.length}. Search to narrow down.</div></div>` : "")
    || `<div class="li"><div class="li-meta">${q || filt ? "No claims match." : "Claims appear as documents are deep-read and as you keep answers with checked quotes."}</div></div>`;
}
function renderTopics() {
  const box = $("topicList"); if (!box || box.classList.contains("hidden")) return;
  const p = S.profile, q = ($("libSearch")?.value || "").toLowerCase();
  const list = (p.entities || []).map((e) => ({ e, cl: claimsOf(p, e) })).filter((x) => x.cl.length && (!q || x.e.keys.some((k) => k.includes(q)) || x.e.name.toLowerCase().includes(q)))
    .sort((a, b) => b.cl.length - a.cl.length);
  box.innerHTML = `<div class="li"><div class="li-main"><div class="li-meta">Topics link claims across papers. The gap finder looks for conflicts, thin evidence, untested combinations and narrow ranges.</div></div><div class="li-btns"><button id="gapBtn">Find research gaps</button></div></div>` + list.slice(0, 200).map(({ e, cl }) => {
    const papers = new Set(cl.map((f) => f.n)).size, conf = conflictsOf(p, e).length;
    return `<div class="li topic" data-topic="${e.id}"><div class="li-main"><div class="li-title">${esc(e.name)} <span class="acc acc-full">${esc(e.type)}</span>${conf ? ` <span class="acc acc-part">${conf} possible conflict${conf > 1 ? "s" : ""}</span>` : ""}</div>
      <div class="li-meta">${cl.length} claim${cl.length === 1 ? "" : "s"} from ${papers} document${papers === 1 ? "" : "s"}${e.aliases.length ? " · also: " + esc(e.aliases.slice(0, 4).join(", ")) : ""}</div>
      ${e.summary ? `<div class="li-sub topic-sum">${esc(splitMarks(e.summary).clean.slice(0, 220))}…</div>` : ""}</div></div>`;
  }).join("") + (list.length ? "" : `<div class="li"><div class="li-meta">${q ? "No topics match." : "Topics appear as documents are deep-read: materials, methods, conditions and outcomes, each linked to its claims."}</div></div>`);
  $("gapBtn").onclick = showGaps;
}
function showTopic(id) {
  const p = S.profile, e = (p.entities || []).find((x) => x.id === id); if (!e) return;
  const cl = claimsOf(p, e).sort((a, b) => (a.measure || "").localeCompare(b.measure || "") || a.n - b.n);
  const conf = conflictsOf(p, e), src = (n) => p.sources.find((s) => s.n === n);
  modal(`<h3>${esc(e.name)}</h3><p class="muted small">${esc(e.type)}${e.aliases.length ? " · also called " + esc(e.aliases.join(", ")) : ""} · ${cl.length} claims from ${new Set(cl.map((f) => f.n)).size} documents</p>
    <div id="topicSum" class="topic-summary"></div>
    ${conf.length ? `<div class="acc-help" style="margin-top:12px">Possible conflicts: ${conf.map((c) => `${esc(c.measure)} goes up in ${[...new Set(c.up.map((f) => "S" + f.n))].join(", ")} but down in ${[...new Set(c.down.map((f) => "S" + f.n))].join(", ")}`).join("; ")}. Conditions may explain the difference.</div>` : ""}
    <div class="cmp-wrap"><table class="cmp"><thead><tr><th>Source</th><th>Measure</th><th>Value</th><th>Conditions</th><th>Method</th><th>Effect</th><th>Check</th></tr></thead><tbody>
    ${cl.map((f) => { const s = src(f.n); return `<tr><td><span class="ev ev-${(f.check || f.status) === "ok" ? "ok" : "partial"}" data-s="${f.n}" data-q="${encodeURIComponent(f.q)}">S${f.n}</span><div class="cmp-src">${esc((s?.meta?.authors || "").split(";")[0])}${s?.meta?.year ? " " + esc(s.meta.year) : ""}</div></td>
      <td>${esc(f.measure || f.claim.slice(0, 60))}</td><td class="num">${esc(f.value)}${f.unit ? " " + esc(f.unit) : ""}</td><td>${esc(f.conditions)}</td><td>${esc(f.method)}</td><td>${esc(f.effect)}</td><td>${reviewChip(f)}</td></tr>`; }).join("")}
    </tbody></table></div>
    <div class="row"><button id="tpCsv" class="ghost">Download table (CSV)</button><span style="flex:1"></span><button class="primary" onclick="closeModal()">Done</button></div>`);
  const sum = $("topicSum");
  if (e.summary) { sum.appendChild(md(e.summary)); sum.insertAdjacentHTML("beforeend", `<div class="li-meta">Living summary by ${esc(e.summaryBy || "the reading model")}, from ${e.summaryCount} claims, ${new Date(e.summaryAt).toLocaleDateString()}</div>`); }
  else sum.innerHTML = `<div class="li-meta">${cl.length >= 3 ? "A summary is written in the background once learning reaches this topic." : "A summary is written once three or more claims mention this topic."}</div>`;
  $("modalBody").querySelectorAll(".ev[data-s]").forEach((x) => (x.onclick = () => showEvidence(x.dataset.s, decodeURIComponent(x.dataset.q))));
  $("tpCsv").onclick = () => {
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [["source", "title", "authors", "year", "claim", "measure", "value", "unit", "conditions", "method", "effect", "quote", "place", "review"]]
      .concat(cl.map((f) => { const s = src(f.n); return ["S" + f.n, s?.title, s?.meta?.authors, s?.meta?.year, f.claim, f.measure, f.value, f.unit, f.conditions, f.method, f.effect, f.q, f.place, f.review]; }));
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([rows.map((r) => r.map(q).join(",")).join("\n")], { type: "text/csv" })); a.download = slugify(e.name) + ".csv"; a.click();
  };
}

function renderLibTabs() {
  const n = (watchOf(S.profile).inbox || []).filter((x) => x.status === "new").length;
  const b = document.querySelector('.lib-tabs [data-tab="inbox"]'); if (b) b.textContent = n ? `Inbox ${n}` : "Inbox";
}
function migrateKnowledge(p) {
  p.entities ||= [];
  for (const f of p.findings || []) { if (!f.check && f.status) { f.check = f.status; delete f.status; } f.review ||= "single"; f.about ||= []; }
}

function initLearning() {
  S.lastTyped = 0;
  S.profiles.forEach(migrateKnowledge);
  for (const id of ["input", "paper", "code"]) $(id)?.addEventListener("input", () => (S.lastTyped = Date.now()));
  $("libFiles").onchange = (e) => { addLibraryFiles(e.target.files); e.target.value = ""; };
  $("libFolder").onchange = (e) => { addLibraryFiles(e.target.files); e.target.value = ""; };
  const drop = $("sources");
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("dragging"); });
  drop.addEventListener("dragleave", (e) => { if (e.target === drop) drop.classList.remove("dragging"); });
  drop.addEventListener("drop", async (e) => {
    e.preventDefault(); drop.classList.remove("dragging");
    const files = [];
    const walk = async (entry) => {
      if (entry.isFile) await new Promise((r) => entry.file((f) => { files.push(f); r(); }, r));
      else if (entry.isDirectory) { const rd = entry.createReader(); for (;;) { const batch = await new Promise((r) => rd.readEntries(r, () => r([]))); if (!batch.length) break; for (const x of batch) await walk(x); } }
    };
    const items = [...(e.dataTransfer.items || [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
    if (items.length) { for (const it of items) await walk(it); } else files.push(...e.dataTransfer.files);
    addLibraryFiles(files);
  });
  const tabs = { brief: "briefList", sources: "srcList", findings: "findList", topics: "topicList", tables: "tableList", inbox: "inboxList" };
  document.querySelectorAll(".lib-tabs button").forEach((b) => (b.onclick = () => {
    document.querySelectorAll(".lib-tabs button").forEach((x) => x.classList.toggle("on", x === b));
    for (const [k, id] of Object.entries(tabs)) $(id).classList.toggle("hidden", b.dataset.tab !== k);
    $("findFilter").classList.toggle("hidden", b.dataset.tab !== "findings");
    renderFindings(); renderTopics(); renderTables(); renderInbox(); renderBrief();
  }));
  $("libSearch").addEventListener("input", () => { renderSources(); renderFindings(); renderTopics(); });
  $("findFilter").addEventListener("change", renderFindings);
  $("findList").addEventListener("click", (e) => {
    const ev = e.target.closest(".ev[data-s]"); if (ev) { showEvidence(ev.dataset.s, decodeURIComponent(ev.dataset.q)); return; }
    const id = e.target.dataset.fdel; if (id) { S.profile.findings = S.profile.findings.filter((f) => f.id !== id); tomb(S.profile, id); pruneEntities(S.profile); saveProfiles(); renderFindings(); renderLearn(); }
  });
  $("topicList").addEventListener("click", (e) => { const t = e.target.closest("[data-topic]"); if (t) showTopic(t.dataset.topic); });
  renderLibTabs();
  try { navigator.storage?.persist?.(); } catch {}
  if (HEADLESS) { renderLearn(); return; }
  setInterval(() => { if (!LEARN.running && learnMode() !== "manual" && nextJob(S.profile) && allowedNow()) learnLoop(); }, 60000);
  renderLearn();
  if (learnMode() === "auto") setTimeout(learnLoop, 3000);
}
