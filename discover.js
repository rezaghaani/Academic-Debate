/* Academic Debate: profile brief, deep search and weekly updates.
   A profile starts from a brief: research question, scope, key terms and seed papers (DOIs).
   Deep search gathers candidates four ways: the seeds' references (backward snowballing),
   papers citing them (forward snowballing), keyword searches of OpenAlex, and a web search
   by each model. Every DOI is resolved in OpenAlex, so invented references drop out.
   Candidates are ranked, then screened blind by both models against the scope; both must
   include a paper for it to be recommended. Nothing enters the library without your approval.
   Each week the same screening runs on new papers matching the brief and on new papers citing
   the library. Terms learned from the library join the brief and refresh the searches. */
"use strict";

const OA_SELECT = "id,doi,display_name,publication_year,publication_date,authorships,primary_location,abstract_inverted_index,open_access,best_oa_location,type,cited_by_count,referenced_works,keywords";
const DISC = { running: false, msg: "" };
const briefOf = (p) => p.brief || null;
const hasBrief = (p) => !!(p.brief && (p.brief.question || "").trim());
const discOf = (p) => (p.discover ||= { chased: [], runs: [] });
const cleanDoi = (d) => String(d || "").trim().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, "").replace(/[.,;]+$/, "").toLowerCase();
const DOI_RE = /10\.\d{4,9}\/[^\s"<>]+/g;

// ---------- OpenAlex ----------
async function oaGet(path) {
  const key = cfg("oaKey"), sep = path.includes("?") ? "&" : "?";
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(`${OA}${path}${key ? sep + "api_key=" + encodeURIComponent(key) : ""}`);
    if (r.status === 429 && attempt < 2) { await new Promise((ok) => setTimeout(ok, 1500 * (attempt + 1))); continue; }
    if (!r.ok) throw new Error("OpenAlex " + r.status);
    return r.json();
  }
}
function oaWork(w) {
  return {
    id: w.id, oa: w.id, doi: cleanDoi(w.doi), title: w.display_name || "", year: String(w.publication_year || ""), date: w.publication_date || "",
    authors: (w.authorships || []).slice(0, 6).map((a) => a.author?.display_name).filter(Boolean).join("; "), venue: w.primary_location?.source?.display_name || "",
    abstract: invAbstract(w.abstract_inverted_index), pdf: w.best_oa_location?.pdf_url || "", url: w.best_oa_location?.landing_page_url || w.doi || w.id,
    isOa: !!w.open_access?.is_oa, type: w.type || "", cites: w.cited_by_count || 0, refs: w.referenced_works || [], kw: (w.keywords || []).map((k) => k.display_name).filter(Boolean),
  };
}
async function oaList(filter, { search = "", sort = "", per = 50 } = {}) {
  const q = `/works?filter=${filter}${search ? "&search=" + encodeURIComponent(search) : ""}${sort ? "&sort=" + sort : ""}&per-page=${per}&select=${OA_SELECT}`;
  return ((await oaGet(q)).results || []).map(oaWork);
}
async function oaByDois(dois) {
  const out = [];
  for (let i = 0; i < dois.length; i += 40) out.push(...await oaList("doi:" + dois.slice(i, i + 40).map(encodeURIComponent).join("|"), { per: 50 }));
  return out;
}
async function oaByIds(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) out.push(...await oaList("openalex_id:" + ids.slice(i, i + 50).map((x) => x.replace("https://openalex.org/", "")).join("|"), { per: 50 }));
  return out;
}

// ---------- the brief ----------
const BRIEF_SCHEMA = `{"question": "the research question in one or two sentences", "include": ["inclusion criteria: study types, settings, materials, outcomes, years"], "exclude": ["exclusion criteria"], "keywords": [{"term": "key concept", "synonyms": ["other names and spellings used in the literature"]}], "queries": ["4 to 8 search strings for a scholarly database, each 2 to 6 words, covering the topic from different angles"], "journal": ""}`;
const BRIEF_PROMPT = `You help a researcher define the scope of a literature library. From their description (and the seed papers, if given), write a research brief. Return ONLY a JSON object in a \`\`\`json block:
${BRIEF_SCHEMA}
Be specific to their field. Give 4 to 10 keywords, each with the synonyms, abbreviations and spelling variants authors really use. Keep criteria short and testable from a title and abstract.`;
const BRIEF_REVIEW = `Another assistant drafted the research brief below from the researcher's description. Improve it: add missing synonyms and search angles, make the criteria precise and testable from a title and abstract, and remove anything outside the researcher's description. Return ONLY the full revised JSON object in a \`\`\`json block, same format.`;

function briefText(b) {
  if (!b) return "";
  return [`Research question: ${b.question}`, b.include?.length ? `Include: ${b.include.join("; ")}` : "", b.exclude?.length ? `Exclude: ${b.exclude.join("; ")}` : "",
    b.keywords?.length ? `Key terms: ${b.keywords.map((k) => k.term + (k.synonyms?.length ? ` (${k.synonyms.join(", ")})` : "")).join("; ")}` : "", b.journal ? `Target journal: ${b.journal}` : ""].filter(Boolean).join("\n");
}
function briefBlock() { const b = briefOf(S.profile); return hasBrief(S.profile) ? `\n\n<research_brief profile="${esc(S.profile.name)}">\n${briefText(b)}\n</research_brief>` : ""; }
const modelSides = () => [cfg("anthKey") && "claude", cfg("oaiKey") && "gpt"].filter(Boolean);
function normBrief(j, prev = {}) {
  const arr = (x) => (Array.isArray(x) ? x : String(x || "").split(/\n|;/)).map((s) => String(s).trim()).filter(Boolean);
  return {
    question: String(j.question || prev.question || "").trim(), include: arr(j.include), exclude: arr(j.exclude),
    keywords: (j.keywords || []).map((k) => typeof k === "string" ? { term: k, synonyms: [] } : { term: String(k.term || "").trim(), synonyms: arr(k.synonyms), from: k.from || "you" }).filter((k) => k.term),
    queries: arr(j.queries), journal: String(j.journal || prev.journal || "").trim(), seeds: prev.seeds || [], desc: prev.desc || "", updatedAt: Date.now(), queriesAt: Date.now(),
  };
}
async function draftBrief(p, desc, seeds, journal) {
  const sides = modelSides(); if (!sides.length) throw new Error("Add an API key in Settings first.");
  let seedInfo = "";
  if (seeds.length) { try { const ws = await oaByDois(seeds); seedInfo = ws.map((w) => `- ${w.title} (${w.year}, ${w.venue})${w.abstract ? ": " + w.abstract.slice(0, 600) : ""}`).join("\n"); } catch {} }
  const user = `Description:\n${desc}${journal ? `\n\nTarget journal: ${journal}` : ""}${seedInfo ? `\n\nSeed papers:\n${seedInfo}` : ""}`;
  DISC.msg = `${sideName(sides[0])} is drafting the brief…`; renderBrief();
  let j = parseJson(await askSide(sides[0], BRIEF_PROMPT, user, { effort: "medium", purpose: "brief" }));
  if (sides[1]) {
    DISC.msg = `${sideName(sides[1])} is reviewing the draft…`; renderBrief();
    try { j = parseJson(await askSide(sides[1], BRIEF_PROMPT + "\n\n" + BRIEF_REVIEW, user + "\n\nDraft brief:\n```json\n" + JSON.stringify(j, null, 1) + "\n```", { effort: "medium", purpose: "brief" })); } catch {}
  }
  p.brief = normBrief({ ...j, journal: journal || j.journal }, { seeds, desc, journal });
  saveProfiles(); scheduleSync?.(5000);
}

// ---------- screening (blind, both models) ----------
const SCREEN_PROMPT = (b) => `You screen candidate papers for a researcher's literature library, as one of two independent reviewers. You see only titles and abstracts.
${briefText(b)}
For each candidate decide: "include" (clearly within the question and criteria), "maybe" (could be relevant but the abstract is unclear or missing), or "exclude" (outside the scope or meets an exclusion criterion). A missing abstract alone is not a reason to exclude.
Return ONLY a JSON object in a \`\`\`json block: {"results": [{"i": 1, "v": "include", "why": "reason in under 15 words"}]} with one entry per candidate.`;
async function screen(p, cands, onStep) {
  const sides = modelSides(), b = briefOf(p);
  if (!sides.length || !hasBrief(p)) return cands.map((c) => ({ ...c, verdict: "check", screen: {} }));
  const out = cands.map((c) => ({ ...c, screen: {} }));
  const per = 20, batches = [];
  for (let i = 0; i < out.length; i += per) batches.push(out.slice(i, i + per));
  let done = 0;
  await Promise.all(sides.map(async (side) => {
    for (const batch of batches) {
      const list = batch.map((c, k) => `${k + 1}. ${c.title} (${c.year}${c.venue ? ", " + c.venue : ""})\n${c.abstract ? c.abstract.slice(0, 1400) : "[no abstract]"}`).join("\n\n");
      try {
        const j = parseJson(await askSide(side, SCREEN_PROMPT(b), list, { effort: "low", purpose: "screen" }));
        for (const r of j.results || []) { const c = batch[(r.i | 0) - 1]; if (c && /^(include|maybe|exclude)$/.test(r.v)) c.screen[side] = { v: r.v, why: String(r.why || "").slice(0, 160) }; }
      } catch {}
      onStep?.(++done, batches.length * sides.length);
    }
  }));
  for (const c of out) {
    const vs = sides.map((s) => c.screen[s]?.v).filter(Boolean);
    c.verdict = !vs.length ? "check" : vs.every((v) => v === "include") ? "include" : vs.every((v) => v === "exclude") ? "exclude" : "check";
  }
  return out;
}

// ---------- ranking ----------
async function rankForBrief(p, cands) {
  const b = briefOf(p);
  const fold = (t) => " " + normName(t).split(" ").map((w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)).join(" ") + " ";
  const terms = (b?.keywords || []).flatMap((k) => [k.term, ...(k.synonyms || [])]).map((t) => fold(t).trim()).filter((t) => t.length > 2);
  for (const c of cands) {
    const text = fold(c.title + " " + c.abstract);
    c.hits = terms.filter((t) => text.includes(" " + t + " ")).length;
    c.score = c.via.length * 2 + (c.links || 0) * 1.5 + Math.min(c.hits, 4) + Math.log10(1 + (c.cites || 0)) * 0.5;
  }
  if (cfg("oaiKey") && hasBrief(p) && cands.length) {
    try {
      const [bv] = await embed([briefText(b).slice(0, 6000)]);
      for (let i = 0; i < cands.length; i += 96) {
        const vs = await embed(cands.slice(i, i + 96).map((c) => (c.title + ". " + c.abstract).slice(0, 4000)));
        vs.forEach((v, k) => { let d = 0; for (let j = 0; j < EMB_DIM; j++) d += v[j] * bv[j]; const c = cands[i + k]; c.sim = d; c.score += d * 8; });
      }
    } catch {}
  }
  return cands.sort((a, b2) => b2.score - a.score);
}

// ---------- gathering candidates ----------
function libraryDois(p) { return new Set(p.sources.map((s) => cleanDoi(s.ref?.doi || s.meta?.doi)).filter(Boolean)); }
function excludedKeys(p) { const w = watchOf(p); return new Set([...libraryDois(p), ...w.seen, ...w.inbox.map((x) => x.key), ...w.inbox.map((x) => x.doi).filter(Boolean)]); }
const MODEL_SEARCH = (b) => `Search the web for the most important scholarly papers for this research brief: landmark studies, recent reviews and key recent work.
${briefText(b)}
Return ONLY a JSON object in a \`\`\`json block: {"papers": [{"doi": "10.xxxx/...", "title": "", "why": "under 15 words"}]} with up to 15 papers. Give a DOI only if you found it on a page you visited; a wrong DOI is discarded.`;
async function modelSearch(side, b) {
  const user = "Find the papers now.";
  const r = side === "gpt"
    ? await gptCall({ system: MODEL_SEARCH(b), input: [{ role: "user", content: user }], tools: [{ type: "web_search" }], tag: { purpose: "discover" } })
    : await claudeCall({ system: MODEL_SEARCH(b), messages: [{ role: "user", content: user }], maxTokens: 8000, tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 8 }], tag: { purpose: "discover" } });
  let j; try { j = parseJson(r.text); } catch { j = { papers: [] }; }
  const dois = (j.papers || []).map((x) => cleanDoi(x.doi)).filter((d) => /^10\.\d{4,9}\//.test(d));
  for (const m of r.text.match(DOI_RE) || []) { const d = cleanDoi(m); if (!dois.includes(d)) dois.push(d); }
  return { claimed: dois.length, dois: dois.slice(0, 25) };
}

async function gather(p, { seeds, since = "", useModels = true, perQuery = 25 }) {
  const pool = new Map(), skip = excludedKeys(p), log = { seeds: 0, back: 0, fwd: 0, search: 0, models: {}, invalid: 0 };
  const add = (w, via, link = 0) => {
    if (!w.title || skip.has(w.doi) || skip.has(w.id) || w.type === "paratext" || w.type === "erratum") return;
    if (since && w.date && w.date < since) return;
    const c = pool.get(w.id) || { ...w, via: [], links: 0 };
    if (!c.via.includes(via)) c.via.push(via); c.links += link; pool.set(w.id, c);
  };
  const say = (m) => { DISC.msg = m; renderBrief(); };
  const notRetracted = "is_retracted:false";
  // seeds and snowballing
  let seedWorks = [];
  if (seeds.length) {
    say(`Looking up ${seeds.length} seed paper${seeds.length > 1 ? "s" : ""} in OpenAlex…`);
    seedWorks = await oaByDois(seeds); log.seeds = seedWorks.length;
    if (!since) {
      const freq = new Map();
      for (const s of seedWorks) for (const r of s.refs) freq.set(r, (freq.get(r) || 0) + 1);
      const top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 200);
      say(`Backward snowballing: ${top.length} papers cited by the seeds…`);
      const ws = await oaByIds(top.map((t) => t[0]));
      for (const w of ws) { add(w, "cited by your papers", freq.get(w.id) || 1); log.back++; }
    }
    say("Forward snowballing: papers citing the seeds…");
    for (let i = 0; i < seedWorks.length; i += 20) {
      const ids = seedWorks.slice(i, i + 20).map((s) => s.id.replace("https://openalex.org/", "")).join("|");
      const ws = await oaList(`cites:${ids},${notRetracted}${since ? ",from_publication_date:" + since : ""}`, { sort: since ? "publication_date:desc" : "cited_by_count:desc", per: since ? 50 : 100 });
      for (const w of ws) { add(w, "cites your papers", w.refs.filter((r) => seedWorks.some((s) => s.id === r)).length); log.fwd++; }
    }
  }
  // keyword searches
  const b = briefOf(p), queries = (b?.queries || []).slice(0, 10);
  for (const [k, q] of queries.entries()) {
    say(`Searching OpenAlex (${k + 1} of ${queries.length}): ${q}`);
    try {
      const ws = await oaList(`${notRetracted},type:article|review|preprint${since ? ",from_publication_date:" + since : ""}`, { search: q, sort: since ? "publication_date:desc" : "", per: perQuery });
      for (const w of ws) { add(w, "search: " + q); log.search++; }
    } catch {}
  }
  // the models' own web searches (deep search only)
  if (useModels && hasBrief(p)) {
    const sides = modelSides();
    say(`${sides.map(sideName).join(" and ")} ${sides.length > 1 ? "are" : "is"} searching the web…`);
    await Promise.all(sides.map(async (side) => {
      try {
        const r = await modelSearch(side, b);
        const ws = r.dois.length ? await oaByDois(r.dois) : [];
        log.models[side] = ws.length; log.invalid += r.claimed - ws.length;
        for (const w of ws) add(w, sideName(side) + " web search", 1);
      } catch (e) { log.models[side] = "failed: " + e.message; }
    }));
  }
  return { cands: [...pool.values()], seedWorks, log };
}

// ---------- deep search ----------
async function runDiscovery(p = S.profile, { max = 100 } = {}) {
  if (DISC.running) return;
  if (!hasBrief(p)) { status("Write the profile brief first (Library, Brief).", true); return; }
  DISC.running = true;
  const d = discOf(p), w = watchOf(p);
  try {
    const libDois = [...libraryDois(p)].filter((x) => !d.chased.includes(x));
    const seeds = [...new Set([...(p.brief.seeds || []).map(cleanDoi).filter((x) => !d.chased.includes(x)), ...libDois])].slice(0, 40);
    const { cands, seedWorks, log } = await gather(p, { seeds });
    const ranked = (await rankForBrief(p, cands)).slice(0, max);
    DISC.msg = `Screening ${ranked.length} candidates with ${modelSides().map(sideName).join(" and ")}…`; renderBrief();
    const screened = await screen(p, ranked, (a, b) => { DISC.msg = `Screening: ${a} of ${b} batches done…`; renderBrief(); });
    let inc = 0, chk = 0, exc = 0;
    for (const c of screened) {
      const key = c.doi || c.id;
      if (c.verdict === "exclude") { w.seen.push(key); exc++; continue; }
      c.verdict === "include" ? inc++ : chk++;
      w.inbox.unshift(inboxItem(c, "deep search"));
    }
    w.inbox.sort((a, b) => rankV(a) - rankV(b));
    w.inbox = w.inbox.slice(0, 400); w.seen = [...new Set(w.seen)].slice(-5000);
    d.chased = [...new Set([...d.chased, ...seedWorks.map((s) => s.doi).filter(Boolean)])];
    d.runs.unshift({ at: Date.now(), kind: "deep", seeds: log.seeds, found: cands.length, screened: screened.length, include: inc, check: chk, exclude: exc, invalid: log.invalid, models: log.models });
    d.runs = d.runs.slice(0, 20);
    if (!w.lastRun) w.lastRun = Date.now();
    DISC.msg = "";
    status(`Deep search: ${cands.length} papers found, ${screened.length} screened. ${inc} recommended by ${modelSides().length > 1 ? "both models" : "the model"}, ${chk} to check, ${exc} excluded. They are in the Library inbox.` + (log.invalid ? ` ${log.invalid} DOI${log.invalid > 1 ? "s" : ""} given by the models did not exist and ${log.invalid > 1 ? "were" : "was"} dropped.` : ""));
  } catch (e) { DISC.msg = ""; status("Deep search stopped: " + e.message, true); }
  finally { DISC.running = false; saveProfiles(); renderBrief(); renderInbox(); renderLibTabs(); scheduleSync?.(5000); }
}
const rankV = (x) => x.status !== "new" ? 3 : x.verdict === "include" ? 0 : x.verdict === "check" ? 1 : 2;
function inboxItem(c, from) {
  return { key: c.doi || c.id, id: c.id, oa: c.oa, doi: c.doi, title: c.title, authors: c.authors, year: c.year, date: c.date, venue: c.venue, abstract: c.abstract.slice(0, 3000),
    pdf: c.pdf, url: c.url, kw: c.kw.slice(0, 8), via: c.via.slice(0, 4), cites: c.cites, sim: c.sim, verdict: c.verdict, screen: c.screen, topics: [], status: "new", added: Date.now(), from };
}

// ---------- weekly update with the brief ----------
async function runBriefWatch(p, { manual = false } = {}) {
  const w = watchOf(p);
  await refreshQueries(p);
  const since = new Date(Date.now() - (w.lastRun ? Math.max(7, (Date.now() - w.lastRun) / 864e5 + 2) : 30) * 864e5).toISOString().slice(0, 10);
  if (manual) status(`Searching OpenAlex for papers since ${since}…`);
  const seeds = [...libraryDois(p)].slice(0, 200);
  const { cands } = await gather(p, { seeds, since, useModels: false, perQuery: 30 });
  const ranked = (await rankForBrief(p, cands)).slice(0, 40);
  const screened = await screen(p, ranked);
  let n = 0;
  for (const c of screened) { if (c.verdict === "exclude") { w.seen.push(c.doi || c.id); continue; } w.inbox.unshift(inboxItem(c, "weekly")); n++; }
  w.inbox.sort((a, b) => rankV(a) - rankV(b)); w.inbox = w.inbox.slice(0, 400); w.seen = [...new Set(w.seen)].slice(-5000);
  w.lastRun = Date.now(); DISC.msg = "";
  discOf(p).runs.unshift({ at: Date.now(), kind: "weekly", found: cands.length, screened: screened.length, include: screened.filter((c) => c.verdict === "include").length, check: screened.filter((c) => c.verdict === "check").length });
  discOf(p).runs = discOf(p).runs.slice(0, 20);
  saveProfiles(); renderInbox(); renderLibTabs(); renderBrief();
  if (manual || n) status(n ? `${n} new paper${n > 1 ? "s" : ""} for ${p.name} in the Library inbox.` : "No new papers since the last check.");
}

// ---------- learning feeds the brief ----------
// Terms that keep coming up in the library (topics with several claims, keywords of added papers)
// join the brief; when enough new ones arrive, a model rewrites the search strings to use them.
function learnedTerms(p) {
  const b = briefOf(p); if (!b) return [];
  const fold = (t) => normName(t).replace(/s\b/g, "");
  const have = new Set(b.keywords.flatMap((k) => [k.term, ...(k.synonyms || [])]).map(fold));
  const count = new Map();
  for (const e of p.entities || []) if (e.type !== "method" && claimsOf(p, e).length >= 3) count.set(e.name, (count.get(e.name) || 0) + 3);
  for (const s of p.sources) for (const k of s.meta?.kw || []) count.set(k, (count.get(k) || 0) + 1);
  return [...count.entries()].filter(([t, n]) => n >= 3 && t.length > 2 && !have.has(fold(t))).sort((a, b2) => b2[1] - a[1]).slice(0, 8).map(([t]) => t);
}
async function refreshQueries(p) {
  const b = briefOf(p); if (!b) return;
  const fresh = learnedTerms(p);
  for (const t of fresh) b.keywords.push({ term: t, synonyms: [], from: "learned" });
  const newSince = b.keywords.filter((k) => k.from === "learned" && !(b.queriesFor || []).includes(k.term));
  if (newSince.length < 2 || !modelSides().length) { if (fresh.length) { b.updatedAt = Date.now(); saveProfiles(); } return; }
  try {
    const j = parseJson(await askSide(modelSides()[0], `You maintain the database search strings for a researcher's literature watch. Rewrite them so they also cover the new terms learned from the library, without drifting from the research question. Return ONLY {"queries": ["4 to 10 search strings of 2 to 6 words"]} in a \`\`\`json block.`,
      `${briefText(b)}\n\nCurrent search strings:\n${b.queries.join("\n")}\n\nNew terms learned from the library: ${newSince.map((k) => k.term).join(", ")}`, { effort: "low", purpose: "brief" }));
    if (Array.isArray(j.queries) && j.queries.length) { b.queries = j.queries.map(String).slice(0, 10); b.queriesFor = b.keywords.map((k) => k.term); b.queriesAt = Date.now(); b.updatedAt = Date.now(); }
  } catch {}
  saveProfiles();
}

// ---------- adding approved papers ----------
async function addAllRecommended() {
  const p = S.profile, w = watchOf(p), items = w.inbox.filter((x) => x.status === "new" && x.verdict === "include");
  if (!items.length) return;
  if (!confirm(`Add ${items.length} paper${items.length > 1 ? "s" : ""} that ${modelSides().length > 1 ? "both models" : "the model"} recommended? Open-access PDFs are read in full; the rest are added from their abstracts and marked "No full access".`)) return;
  let i = 0;
  for (const it of items) { DISC.msg = `Adding ${++i} of ${items.length}…`; renderInbox(); await addFromInbox(it.key, { quiet: true }); }
  DISC.msg = ""; renderInbox();
  status(`Added ${items.length} papers. They are being learned now; those marked "No full access" need the PDF from your university.`);
}

// ---------- the Brief tab ----------
function renderBrief() {
  const box = $("briefList"); if (!box || box.classList.contains("hidden")) return;
  const p = S.profile, b = briefOf(p), d = discOf(p), busy = DISC.running || !!DISC.msg;
  const ta = (id, v, rows = 3, ph = "") => `<textarea id="${id}" rows="${rows}" placeholder="${escA(ph)}">${esc(v)}</textarea>`;
  if (!hasBrief(p)) {
    box.innerHTML = `<div class="li"><div class="li-main"><div class="li-title">Start this profile</div>
      <div class="li-meta">Describe your project in a few sentences and give a few key papers you already trust. Both models draft the brief (research question, scope, key terms, search strings); you edit it. Then a deep search finds the field's papers.</div></div></div>
      <div class="brief-form">
        <label>Your project${ta("bfDesc", b?.desc || "", 5, "e.g. How do biochar amendments change the transport of microplastics through agricultural soils? Lab columns and field studies, 2010 onward, not marine sediments.")}</label>
        <label>Key papers (DOIs, one per line)${ta("bfSeeds", (b?.seeds || []).join("\n"), 3, "10.1021/acs.est.9b01234")}</label>
        <label>Target journal (optional)<input id="bfJournal" value="${escA(b?.journal || "")}"></label>
        <div class="row-btns" style="justify-content:flex-start"><button id="bfDraft" class="btn btn-primary" ${busy ? "disabled" : ""}>Draft the brief</button><button id="bfManual" class="btn btn-secondary">Write it myself</button></div>
        ${DISC.msg ? `<p class="sheet-note">${esc(DISC.msg)}</p>` : ""}
      </div>`;
    const read = () => ({ desc: $("bfDesc").value.trim(), seeds: [...new Set(($("bfSeeds").value.match(DOI_RE) || []).map(cleanDoi))], journal: $("bfJournal").value.trim() });
    $("bfDraft").onclick = async () => {
      const r = read(); if (r.desc.length < 20) { $("bfDesc").focus(); status("Describe the project in a sentence or two first.", true); return; }
      p.brief = { ...(p.brief || {}), desc: r.desc, seeds: r.seeds, journal: r.journal };
      try { DISC.running = true; await draftBrief(p, r.desc, r.seeds, r.journal); } catch (e) { status("Could not draft the brief: " + e.message, true); }
      finally { DISC.running = false; DISC.msg = ""; renderBrief(); }
    };
    $("bfManual").onclick = () => { const r = read(); p.brief = normBrief({ question: r.desc || p.name, include: [], exclude: [], keywords: [], queries: [p.name] }, { seeds: r.seeds, desc: r.desc, journal: r.journal }); saveProfiles(); renderBrief(); };
    return;
  }
  const last = d.runs[0];
  box.innerHTML = `<div class="brief-form">
      <label>Research question${ta("bfQ", b.question, 3)}</label>
      <label>Include (one per line)${ta("bfInc", b.include.join("\n"), 4)}</label>
      <label>Exclude (one per line)${ta("bfExc", b.exclude.join("\n"), 3)}</label>
      <label>Key terms (one per line: term; synonym; synonym)${ta("bfKw", b.keywords.map((k) => [k.term, ...(k.synonyms || [])].join("; ") + (k.from === "learned" ? "  [learned]" : "")).join("\n"), 6)}</label>
      <label>Database search strings (one per line)${ta("bfQs", b.queries.join("\n"), 4)}</label>
      <label>Seed papers (DOIs)${ta("bfSeeds", (b.seeds || []).join("\n"), 3)}</label>
      <label>Target journal<input id="bfJournal" value="${escA(b.journal || "")}"></label>
      <div class="row-btns" style="justify-content:flex-start"><button id="bfSave" class="btn btn-secondary">Save brief</button></div>
    </div>
    <div class="li"><div class="li-main"><div class="li-title">Deep search</div>
      <div class="li-meta">Follows the seed papers' references and citations, searches OpenAlex with your strings, and asks ${modelSides().map(sideName).join(" and ") || "the models"} to search the web. Every DOI is checked in OpenAlex. Then both models screen the best candidates blind against your scope; papers both include are recommended. Run it again after adding papers to snowball from them.</div>
      ${last ? `<div class="li-meta">Last ${last.kind === "deep" ? "deep search" : "weekly check"} ${new Date(last.at).toLocaleDateString()}: ${last.found} found, ${last.screened} screened, ${last.include} recommended, ${last.check} to check${last.invalid ? `, ${last.invalid} invented DOIs dropped` : ""}.</div>` : ""}
      ${DISC.msg ? `<div class="li-meta"><b>${esc(DISC.msg)}</b></div>` : ""}
      <div class="li-actions"><button id="bfRun" ${busy ? "disabled" : ""}>${d.runs.some((r) => r.kind === "deep") ? "Snowball again" : "Run deep search"}</button><button id="bfInbox">Open inbox</button><button id="bfReset" class="del">Start the brief again</button></div></div></div>
    <p class="sheet-note">Weekly: OpenAlex (over 250 million works, merging Crossref, PubMed, arXiv and repositories) is searched with these strings, together with new papers citing your library; both models screen the results and the recommended ones wait in the Inbox. Terms marked [learned] were added from what the library taught the models; the search strings are rewritten to use them.</p>`;
  const lines = (id) => $(id).value.split("\n").map((x) => x.trim()).filter(Boolean);
  const save = () => {
    b.question = $("bfQ").value.trim(); b.include = lines("bfInc"); b.exclude = lines("bfExc");
    b.keywords = lines("bfKw").map((l) => { const learned = /\[learned\]\s*$/.test(l); const parts = l.replace(/\s*\[learned\]\s*$/, "").split(";").map((x) => x.trim()).filter(Boolean); return { term: parts[0], synonyms: parts.slice(1), from: learned ? "learned" : "you" }; }).filter((k) => k.term);
    b.queries = lines("bfQs"); b.seeds = [...new Set(($("bfSeeds").value.match(DOI_RE) || []).map(cleanDoi))]; b.journal = $("bfJournal").value.trim(); b.updatedAt = Date.now();
    saveProfiles(); scheduleSync?.(5000);
  };
  $("bfSave").onclick = () => { save(); status("Brief saved."); };
  $("bfRun").onclick = () => { save(); runDiscovery(p); };
  $("bfInbox").onclick = () => document.querySelector('.lib-tabs [data-tab="inbox"]').click();
  $("bfReset").onclick = () => { if (confirm("Clear this brief and draft a new one? Papers already in the library stay.")) { p.brief = { desc: b.desc, seeds: b.seeds, journal: b.journal }; saveProfiles(); renderBrief(); } };
}
