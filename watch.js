/* Academic Debate: literature watch.
   Each profile watches for new papers on its topics through OpenAlex (open index
   of scholarly works; works without a key, an optional free key raises the daily
   allowance) with Crossref as a fallback. New papers land in the Library's Inbox
   ranked by how close they are to the profile's documents, with the reason
   (matching topics and the most similar paper you already have). Add one and it
   is read (open-access PDF where available, otherwise the abstract, flagged for
   you to download) and learned like any other document. No model calls. */
"use strict";

const OA = "https://api.openalex.org";
const watchOf = (p) => (p.watch ||= { on: true, every: 7, terms: [], inbox: [], seen: [], lastRun: 0 });
function watchTerms(p) {
  const w = watchOf(p);
  if (w.terms.length) return w.terms;
  return (p.entities || []).map((e) => ({ e, n: claimsOf(p, e).length })).filter((x) => x.n >= 2 && x.e.type !== "method").sort((a, b) => b.n - a.n).slice(0, 5).map((x) => x.e.name);
}
function invAbstract(inv) {
  if (!inv) return "";
  const words = [];
  for (const [w, pos] of Object.entries(inv)) for (const i of pos) words[i] = w;
  return words.join(" ");
}
async function oaSearch(term, since) {
  const key = cfg("oaKey");
  const url = `${OA}/works?search=${encodeURIComponent(term)}&filter=from_publication_date:${since},type:article|review|preprint&sort=publication_date:desc&per-page=25&select=id,doi,display_name,publication_year,publication_date,authorships,primary_location,abstract_inverted_index,open_access,best_oa_location,type${key ? "&api_key=" + encodeURIComponent(key) : ""}`;
  const r = await fetch(url);
  if (!r.ok) throw new Error("OpenAlex " + r.status);
  const d = await r.json();
  return (d.results || []).map((w) => ({
    id: w.id, doi: (w.doi || "").replace(/^https?:\/\/doi\.org\//, "").toLowerCase(), title: w.display_name || "", year: String(w.publication_year || ""), date: w.publication_date || "",
    authors: (w.authorships || []).slice(0, 6).map((a) => a.author?.display_name).filter(Boolean).join("; "), venue: w.primary_location?.source?.display_name || "",
    abstract: invAbstract(w.abstract_inverted_index), pdf: w.best_oa_location?.pdf_url || "", url: w.best_oa_location?.landing_page_url || (w.doi || w.id), oa: !!w.open_access?.is_oa, type: w.type || "",
  }));
}
async function crWatchSearch(term, since) {
  const m = await crGet(`/works?query=${encodeURIComponent(term)}&filter=from-pub-date:${since}&sort=published&order=desc&rows=20&select=DOI,title,author,issued,container-title,abstract,link,type`);
  return (m?.items || []).map((w) => ({ id: "doi:" + w.DOI, doi: (w.DOI || "").toLowerCase(), title: (w.title || [""])[0], year: String(w.issued?.["date-parts"]?.[0]?.[0] || ""), date: (w.issued?.["date-parts"]?.[0] || []).join("-"),
    authors: (w.author || []).slice(0, 6).map((a) => [a.given, a.family].filter(Boolean).join(" ")).join("; "), venue: (w["container-title"] || [""])[0] || "",
    abstract: (w.abstract || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(), pdf: (w.link || []).find((l) => /pdf/.test(l["content-type"] || ""))?.URL || "", url: "https://doi.org/" + w.DOI, oa: false, type: w.type || "" }));
}
async function rankCandidates(p, cands) {
  // compare word by word with plurals folded, so "nanoparticles" matches the topic "nanoparticle"
  const fold = (t) => " " + normName(t).split(" ").map((w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)).join(" ") + " ";
  const keys = (p.entities || []).flatMap((e) => e.keys.map((k) => [fold(k).trim(), e.name]));
  for (const c of cands) {
    const text = fold(c.title + " " + c.abstract);
    c.topics = [...new Set(keys.filter(([k]) => k.length > 3 && text.includes(" " + k + " ")).map(([, n]) => n))].slice(0, 4);
    c.score = c.topics.length;
  }
  await buildKB();
  if (KB.emb && cfg("oaiKey") && cands.length) {
    const vecs = [];
    for (let i = 0; i < cands.length; i += 96) vecs.push(...await embed(cands.slice(i, i + 96).map((c) => (c.title + ". " + c.abstract).slice(0, 4000))));
    cands.forEach((c, k) => {
      let best = -1, bi = -1; const q = vecs[k];
      for (let r = 0; r < KB.embRows.length; r++) { let d = 0; const o = r * EMB_DIM; for (let j = 0; j < EMB_DIM; j++) d += KB.emb[o + j] * q[j]; if (d > best) { best = d; bi = r; } }
      c.sim = best; const ch = bi >= 0 ? KB.chunks[KB.embRows[bi]] : null; c.near = ch ? ch.n : null;
      c.score = best * 10 + c.topics.length;
    });
  }
  return cands;
}
async function runWatch(p = S.profile, { manual = false } = {}) {
  if (hasBrief(p)) return runBriefWatch(p, { manual });
  const w = watchOf(p);
  const terms = watchTerms(p);
  if (!terms.length) { if (manual) status("Nothing to watch yet: learn some documents first, or type watch terms in the Inbox.", true); return; }
  const since = new Date(Date.now() - (w.lastRun ? Math.max(7, (Date.now() - w.lastRun) / 864e5 + 2) : 90) * 864e5).toISOString().slice(0, 10);
  const have = new Set([...p.sources.map((s) => (s.ref?.doi || s.meta?.doi || "").toLowerCase()).filter(Boolean), ...w.seen, ...w.inbox.map((x) => x.doi || x.id)]);
  if (manual) status(`Searching for papers since ${since}…`);
  let found = [];
  for (const term of terms) {
    let list;
    try { list = await oaSearch(term, since); } catch { try { list = await crWatchSearch(term, since); } catch { list = []; } }
    for (const c of list) { const k = c.doi || c.id; if (!have.has(k) && c.title && !found.some((x) => (x.doi || x.id) === k)) { c.term = term; found.push(c); } }
  }
  found = (await rankCandidates(p, found)).filter((c) => c.topics.length || (c.sim ?? 0) > 0.35).sort((a, b) => b.score - a.score).slice(0, 30);
  for (const c of found) w.inbox.unshift({ ...c, key: c.doi || c.id, status: "new", added: Date.now() });
  w.inbox = w.inbox.slice(0, 200); w.lastRun = Date.now();
  saveProfiles(); renderInbox(); renderLibTabs();
  if (manual || found.length) status(found.length ? `${found.length} new paper${found.length > 1 ? "s" : ""} for ${p.name} in the Library inbox.` : "No new papers since the last check.");
}
function watchDue(p) { const w = watchOf(p); return w.on && Date.now() - (w.lastRun || 0) > (w.every || 7) * 864e5; }

async function addFromInbox(id, { quiet = false } = {}) {
  const p = S.profile, w = watchOf(p), it = w.inbox.find((x) => x.key === id); if (!it) return;
  const twin = it.doi && p.sources.find((x) => sourceDoi(x) === cleanDoi(it.doi));
  if (twin) { it.status = "added"; w.seen.push(it.key); saveProfiles(); renderInbox(); if (!quiet) status(`Already in the library as ${citeLabel(twin)} (S${twin.n}).`); return; }
  const s = addSource({ url: it.pdf || it.url, title: it.title, by: "watch" });
  s.meta = { ...(s.meta || {}), authors: it.authors, year: it.year, venue: it.venue, doi: it.doi, title: it.title, kw: it.kw || [], oa: it.oa || "" };
  it.status = "added"; w.seen.push(it.key);
  if (it.pdf && cfg("anthKey")) { await fetchIntoSource(s); }
  if (!s.text || s.access === "none") {
    s.text = `${it.title}\n${it.authors}\n${it.venue} ${it.year}\n\nAbstract\n${it.abstract || "(no abstract available)"}`; s.access = "abstract"; s.status = ""; textChanged(s);
    if (!quiet) status(`Added "${it.title.slice(0, 60)}" from its abstract. No open-access PDF was found: open it with your university login and use Attach PDF in the Library.`);
  } else if (!quiet) status(`Added and reading "${it.title.slice(0, 60)}".`);
  saveProfiles(); renderInbox(); renderSources(); renderLibTabs(); kickLearning();
}
const VERDICT = { include: ["Recommended", "acc-ok"], check: ["Check", "acc-warn"], exclude: ["Excluded", "acc-bad"] };
function screenLine(it) {
  const parts = Object.entries(it.screen || {}).map(([side, r]) => `${sideName(side)}: ${r.v}${r.why ? " (" + esc(r.why) + ")" : ""}`);
  return parts.length ? `<div class="li-meta">${parts.join(" · ")}</div>` : "";
}
function renderInbox() {
  const box = $("inboxList"); if (!box || box.classList.contains("hidden")) return;
  const p = S.profile, w = watchOf(p), items = w.inbox.filter((x) => x.status === "new");
  const brief = hasBrief(p), rec = items.filter((x) => x.verdict === "include").length;
  const terms = brief ? p.brief.queries : watchTerms(p);
  box.innerHTML = `<div class="li"><div class="li-main"><div class="li-title">${brief ? "Weekly search" : "Watching"}: ${terms.map(esc).join(", ") || "nothing yet"}</div>
      <div class="li-meta">${w.on ? `Every ${w.every} days` : "Paused"} · last checked ${w.lastRun ? new Date(w.lastRun).toLocaleDateString() : "never"}${brief ? " · search strings and screening come from the Brief, plus new papers citing your library" : w.terms.length ? "" : " · terms come from your main topics; write a Brief for screened searches"}</div>
      ${DISC.msg ? `<div class="li-meta"><b>${esc(DISC.msg)}</b></div>` : ""}
      <div class="li-actions"><button id="wNow">Check now</button>${rec ? `<button id="wAll">Add all recommended (${rec})</button>` : ""}${brief ? "" : `<button id="wEdit">Edit terms</button>`}<button id="wToggle">${w.on ? "Pause" : "Resume"}</button></div></div></div>`
    + items.slice(0, 80).map((it) => {
      const v = VERDICT[it.verdict];
      const why = it.via?.length ? "Found by: " + it.via.map(esc).join(", ") : `Why: ${it.topics?.length ? "about " + it.topics.map(esc).join(", ") : "similar wording"}${it.near ? ` · close to S${it.near}` : ""}`;
      return `<div class="li"><div class="li-main"><div class="li-title">${esc(it.title)}</div>
      <div class="li-sub">${esc([(it.authors || "").split(";")[0] + ((it.authors || "").includes(";") ? " et al." : ""), it.venue, it.date || it.year].filter(Boolean).join(" · "))}${v ? ` <span class="acc ${v[1]}">${v[0]}</span>` : ""}${it.pdf ? ' <span class="acc acc-ok">Open access</span>' : ""}</div>
      <div class="li-meta">${why}${it.sim ? ` · similarity ${Math.round(it.sim * 100)}%` : ""}${it.cites ? ` · cited ${it.cites}×` : ""}${it.doi ? ` · <a href="https://doi.org/${escA(it.doi)}" target="_blank" rel="noopener">${esc(it.doi)}</a>` : ""}</div>
      ${screenLine(it)}
      ${it.abstract ? `<details class="abs"><summary>Abstract</summary><p>${esc(it.abstract)}</p></details>` : ""}
      <div class="li-actions"><button data-wadd="${escA(it.key)}">Add to library</button><a href="${escA(it.url)}" target="_blank" rel="noopener">Open</a><button class="del" data-wign="${escA(it.key)}">Ignore</button></div></div></div>`;
    }).join("")
    + (items.length ? "" : `<div class="li"><div class="li-meta">No new papers. ${brief ? "Run a deep search from the Brief, or wait for the weekly check." : "The watch runs by itself when the app is open and a check is due."}</div></div>`);
  $("wNow").onclick = () => runWatch(p, { manual: true }).catch((e) => status("Check failed: " + e.message, true));
  if ($("wAll")) $("wAll").onclick = addAllRecommended;
  $("wToggle").onclick = () => { w.on = !w.on; saveProfiles(); renderInbox(); };
  if ($("wEdit")) $("wEdit").onclick = () => {
    const v = prompt("Search terms for this profile, separated by semicolons (leave empty to use the profile's main topics):", w.terms.join("; "));
    if (v == null) return; w.terms = v.split(";").map((x) => x.trim()).filter(Boolean); saveProfiles(); renderInbox();
  };
}
function initWatch() {
  $("inboxList").addEventListener("click", (e) => {
    const d = e.target.dataset;
    if (d.wadd) addFromInbox(d.wadd);
    if (d.wign) { const w = watchOf(S.profile), it = w.inbox.find((x) => x.key === d.wign); if (it) { it.status = "ignored"; w.seen.push(it.key); saveProfiles(); renderInbox(); renderLibTabs(); } }
  });
  if (HEADLESS) return;
  setTimeout(() => { if (watchDue(S.profile) && (hasBrief(S.profile) || (S.profile.entities || []).length)) runWatch(S.profile).catch(() => {}); }, 8000);
  setInterval(() => { if (!S.busy && watchDue(S.profile)) runWatch(S.profile).catch(() => {}); }, 3600 * 1000);
}
