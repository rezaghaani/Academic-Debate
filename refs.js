/* Academic Debate: reference integrity.
   Each learned document is matched to its Crossref record (DOI, authors, journal,
   year, pages) and checked for retractions, corrections and expressions of
   concern (Crossref carries the Retraction Watch data). Matched documents get a
   citation key, so manuscripts can cite real keys instead of S-numbers, and the
   app writes the BibTeX entries into your .bib file on GitHub. Existing .bib
   entries can be checked the same way. Crossref is free and needs no key. */
"use strict";

const CR = "https://api.crossref.org";
const crFields = "DOI,title,author,issued,container-title,type,volume,issue,page,published-print,published-online";
async function crGet(path) {
  const r = await fetch(CR + path, { headers: { accept: "application/json" } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("Crossref " + r.status);
  return (await r.json()).message;
}
const normTitle = (s) => String(s || "").toLowerCase().replace(/<[^>]+>/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
function titleSim(a, b) {
  const A = new Set(normTitle(a).split(" ").filter((w) => w.length > 2)), B = new Set(normTitle(b).split(" ").filter((w) => w.length > 2));
  if (!A.size || !B.size) return 0;
  let n = 0; A.forEach((w) => B.has(w) && n++);
  return n / Math.max(A.size, B.size);
}
function refFromWork(w) {
  const yr = (w.issued || w["published-print"] || w["published-online"])?.["date-parts"]?.[0]?.[0];
  return { doi: (w.DOI || "").toLowerCase(), title: (w.title || [""])[0], authors: (w.author || []).map((a) => ({ family: a.family || a.name || "", given: a.given || "" })),
    year: yr ? String(yr) : "", journal: (w["container-title"] || [""])[0] || "", volume: w.volume || "", issue: w.issue || "", pages: w.page || "", type: w.type || "" };
}
async function noticesFor(doi) {
  const m = await crGet(`/works?filter=updates:${encodeURIComponent(doi)}&rows=10&select=DOI,update-to,issued`);
  const out = [];
  for (const it of m?.items || []) for (const u of it["update-to"] || []) if ((u.DOI || "").toLowerCase() === doi) out.push({ type: u.type || "update", doi: it.DOI, date: it.issued?.["date-parts"]?.[0]?.join("-") || "" });
  return out;
}
const NOTICE_RANK = { retraction: 3, withdrawal: 3, removal: 3, "expression_of_concern": 2, correction: 1, erratum: 1, corrigendum: 1 };
function refStatus(notices) {
  const top = notices.reduce((m, n) => Math.max(m, NOTICE_RANK[n.type] || 0), 0);
  return top >= 3 ? "retracted" : top === 2 ? "concern" : top === 1 ? "corrected" : "ok";
}
async function lookupRef({ doi, title, authors, year }) {
  let w = null;
  if (doi) w = await crGet(`/works/${encodeURIComponent(doi.replace(/^https?:\/\/(dx\.)?doi\.org\//, ""))}`);
  if (!w && title) {
    const q = encodeURIComponent([title, (authors || "").split(/[;,]/)[0], year].filter(Boolean).join(" "));
    const m = await crGet(`/works?query.bibliographic=${q}&rows=5&select=${crFields}`);
    const best = (m?.items || []).map((x) => ({ x, s: titleSim(title, (x.title || [""])[0]) })).sort((a, b) => b.s - a.s)[0];
    if (best && best.s >= 0.75) w = best.x;
  }
  if (!w) return null;
  const ref = refFromWork(w);
  ref.notices = ref.doi ? await noticesFor(ref.doi) : [];
  ref.status = refStatus(ref.notices);
  return ref;
}
function makeKey(ref, taken) {
  const fam = (ref.authors[0]?.family || "anon").normalize("NFKD").replace(/[^\w]/g, "").toLowerCase() || "anon";
  const word = normTitle(ref.title).split(" ").find((w) => w.length > 3 && !STOP.has(w)) || "";
  let key = `${fam}${ref.year || ""}${word}`, k = key, i = 0;
  while (taken.has(k)) k = key + "abcdefghijklmnopqrstuvwxyz"[i++];
  return k;
}
async function checkSourceRef(p, s) {
  const ref = await lookupRef({ doi: s.meta?.doi, title: s.meta?.title || s.title, authors: s.meta?.authors, year: s.meta?.year });
  if (!ref) { s.ref = { status: "notfound", checkedAt: Date.now() }; return; }
  const taken = new Set(p.sources.filter((x) => x !== s && x.ref?.key).map((x) => x.ref.key));
  ref.key = s.ref?.key && s.ref.doi === ref.doi ? s.ref.key : makeKey(ref, taken);
  ref.checkedAt = Date.now();
  s.ref = ref;
  if (!s.meta?.doi) s.meta = { ...(s.meta || {}), doi: ref.doi };
}
const bibEsc = (t) => String(t || "").replace(/([&%$#_])/g, "\\$1").replace(/[{}]/g, "");
function bibtex(ref) {
  const type = /journal-article|article/.test(ref.type) ? "article" : /book-chapter/.test(ref.type) ? "incollection" : /book/.test(ref.type) ? "book" : /proceedings/.test(ref.type) ? "inproceedings" : "misc";
  const f = [["title", `{${bibEsc(ref.title)}}`], ["author", ref.authors.map((a) => [a.family, a.given].filter(Boolean).join(", ")).join(" and ")],
    [type === "inproceedings" ? "booktitle" : "journal", bibEsc(ref.journal)], ["year", ref.year], ["volume", ref.volume], ["number", ref.issue], ["pages", String(ref.pages).replace(/-/g, "--")], ["doi", ref.doi]].filter(([, v]) => v);
  return `@${type}{${ref.key},\n${f.map(([k, v]) => `  ${k} = {${v}}`).join(",\n")}\n}`;
}
function parseBib(text) {
  const out = [];
  for (const m of text.matchAll(/@(\w+)\s*\{\s*([^,\s]+)\s*,([\s\S]*?)\n\}/g)) {
    const body = m[3] + "\n", get = (k) => (body.match(new RegExp(`\\b${k}\\s*=\\s*[{"]([\\s\\S]*?)[}"]\\s*,?\\s*\\n`, "i")) || [])[1]?.replace(/[{}]/g, "").replace(/\s+/g, " ").trim() || "";
    out.push({ type: m[1].toLowerCase(), key: m[2], title: get("title"), author: get("author"), year: get("year"), doi: get("doi").toLowerCase() });
  }
  return out;
}
const refChip = (s) => !s.ref ? "" : s.ref.status === "retracted" ? `<span class="acc acc-none" title="${esc((s.ref.notices || []).map((n) => n.type + " " + n.doi).join(", "))}">Retracted</span>`
  : s.ref.status === "concern" ? `<span class="acc acc-part">Expression of concern</span>` : s.ref.status === "corrected" ? `<span class="acc acc-part">Correction issued</span>`
  : s.ref.status === "notfound" ? `<span class="acc acc-full">No DOI match</span>` : `<span class="acc acc-full" title="${esc(s.ref.key)}">DOI \u2713</span>`;

// ---------- manuscript: citation keys and the .bib file ----------
function citedKeys(src) { const out = new Set(); for (const m of src.matchAll(/\\(?:no)?cite[a-zA-Z]*\*?(?:\[[^\]]*\])*\{([^}]+)\}/g)) m[1].split(",").forEach((k) => out.add(k.trim())); return [...out]; }
function bibPathOf(d) {
  const m = d.src.match(/\\(?:bibliography|addbibresource)\{([^}]+)\}/); if (!m) return null;
  const name = m[1].split(",")[0].trim(); const file = /\.bib$/.test(name) ? name : name + ".bib";
  const dir = d.path?.includes("/") ? d.path.replace(/[^/]*$/, "") : "";
  return dir + file;
}
async function readBib(path) {
  for (const ref of [cfg("ghSaveBranch") || "ai-workspace", cfg("ghBranch") || "master"]) {
    try { return await (await gh(`/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`, { raw: true })).text(); } catch {}
  }
  return "";
}
async function openReferences() {
  const d = S.doc, p = S.profile; flushEdits();
  const keys = citedKeys(d.src), sNums = keys.filter((k) => /^S\d+$/.test(k));
  const srcOf = (k) => p.sources.find((s) => "S" + s.n === k);
  const mappable = sNums.filter((k) => srcOf(k)?.ref?.key), unmapped = sNums.filter((k) => !srcOf(k)?.ref?.key);
  const bibPath = bibPathOf(d);
  modal(`<h3>References</h3><p class="muted small">${keys.length} citation key${keys.length === 1 ? "" : "s"} in this manuscript${bibPath ? ` \u00b7 bibliography file ${esc(bibPath)}` : " \u00b7 no \\bibliography command found"}.</p>
    <div class="group list" style="margin-top:12px">
      <div class="li"><div class="li-main"><div class="li-title">Use real citation keys</div><div class="li-meta">${mappable.length} S-number citation${mappable.length === 1 ? "" : "s"} can become BibTeX keys${unmapped.length ? `; ${unmapped.length} not matched to Crossref yet (${esc(unmapped.join(", "))})` : ""}.</div></div><div class="li-btns"><button id="rfKeys" ${mappable.length ? "" : "disabled"}>Replace</button></div></div>
      <div class="li"><div class="li-main"><div class="li-title">Update the .bib file</div><div class="li-meta">Adds entries for cited library documents that aren't in it yet; existing entries are kept.</div></div><div class="li-btns"><button id="rfBib">${bibPath && cfg("ghToken") ? "Update on GitHub" : "Download .bib"}</button></div></div>
      <div class="li"><div class="li-main"><div class="li-title">Check every reference</div><div class="li-meta">Looks up each .bib entry and cited document in Crossref: does it exist, and has it been retracted or corrected?</div></div><div class="li-btns"><button id="rfCheck">Check</button></div></div>
    </div><div id="rfOut"></div><div class="row"><button class="primary" onclick="closeModal()">Done</button></div>`);
  $("rfKeys").onclick = () => {
    const next = d.src.replace(/(\\(?:no)?cite[a-zA-Z]*\*?(?:\[[^\]]*\])*\{)([^}]+)\}/g, (m, a, list) => a + list.split(",").map((k) => { const s = srcOf(k.trim()); return s?.ref?.key || k.trim(); }).join(",") + "}");
    closeModal(); setDocSource(next); status(`Replaced ${mappable.length} citation${mappable.length === 1 ? "" : "s"} with BibTeX keys. Undo reverts it.`);
  };
  $("rfBib").onclick = async () => {
    const out = $("rfOut"); out.innerHTML = `<p class="muted small">Preparing\u2026</p>`;
    const existing = bibPath && cfg("ghToken") ? await readBib(bibPath) : "";
    const have = parseBib(existing), haveKeys = new Set(have.map((e) => e.key)), haveDoi = new Map(have.filter((e) => e.doi).map((e) => [e.doi, e.key]));
    const cited = new Set(citedKeys(d.src));
    const add = [];
    for (const s of p.sources) {
      if (!s.ref?.key || !(cited.has(s.ref.key) || cited.has("S" + s.n))) continue;
      if (haveKeys.has(s.ref.key) || haveDoi.has(s.ref.doi)) continue;
      add.push(bibtex(s.ref));
    }
    const text = (existing.trim() ? existing.trim() + "\n\n" : "") + add.join("\n\n") + "\n";
    if (bibPath && cfg("ghToken")) {
      try { await ensureBranch(cfg("ghSaveBranch") || "ai-workspace"); await putFile(bibPath, text, cfg("ghSaveBranch") || "ai-workspace", `Add ${add.length} references (Academic Debate)`);
        out.innerHTML = `<p class="small">Added ${add.length} entr${add.length === 1 ? "y" : "ies"} to ${esc(bibPath)} on the ${esc(cfg("ghSaveBranch") || "ai-workspace")} branch. It reaches Overleaf with your next pull request.</p>`; }
      catch (e) { out.innerHTML = `<p class="err small">${esc(e.message)}</p>`; }
    } else {
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/x-bibtex" })); a.download = (bibPath || "references.bib").split("/").pop(); a.click();
      out.innerHTML = `<p class="small">Downloaded with ${add.length} new entr${add.length === 1 ? "y" : "ies"}.</p>`;
    }
  };
  $("rfCheck").onclick = async () => {
    const out = $("rfOut"); out.innerHTML = `<p class="muted small">Checking with Crossref\u2026</p>`;
    const bib = bibPath && cfg("ghToken") ? parseBib(await readBib(bibPath)) : [];
    const cited = new Set(citedKeys(d.src));
    const rows = [];
    for (const e of bib.filter((e) => cited.has(e.key) || !cited.size)) {
      let ref = null; try { ref = await lookupRef({ doi: e.doi, title: e.title, authors: e.author, year: e.year }); } catch {}
      rows.push({ key: e.key, title: e.title, status: !ref ? "notfound" : ref.status, doi: ref?.doi || "", suggest: !e.doi && ref?.doi ? ref.doi : "", notices: ref?.notices || [] });
      out.innerHTML = `<p class="muted small">Checked ${rows.length} of ${bib.length}\u2026</p>`;
    }
    for (const k of cited) { const s = srcOf(k); if (s && !bib.some((e) => e.key === k)) { if (!s.ref) try { await checkSourceRef(p, s); } catch {} rows.push({ key: k, title: s.title, status: s.ref?.status || "notfound", doi: s.ref?.doi || "", notices: s.ref?.notices || [] }); } }
    saveProfiles();
    const label = { ok: "Found", notfound: "Not found in Crossref", retracted: "RETRACTED", concern: "Expression of concern", corrected: "Correction issued" };
    out.innerHTML = rows.length ? `<div class="cmp-wrap"><table class="cmp"><thead><tr><th>Key</th><th>Title</th><th>Status</th></tr></thead><tbody>${rows.sort((a, b) => (NOTICE_RANK[b.notices[0]?.type] || 0) - (NOTICE_RANK[a.notices[0]?.type] || 0) || (a.status === "notfound") - (b.status === "notfound")).map((r) => `<tr><td>${esc(r.key)}</td><td>${esc(r.title.slice(0, 90))}${r.suggest ? `<div class="cmp-src">DOI found: ${esc(r.suggest)}</div>` : ""}</td><td class="${r.status === "retracted" ? "err" : ""}">${label[r.status]}${r.notices.length ? `<div class="cmp-src">${r.notices.map((n) => esc(n.type + " " + n.date)).join("; ")}</div>` : ""}</td></tr>`).join("")}</tbody></table></div>`
      : `<p class="muted small">No references to check. ${bibPath ? "" : "Add a \\bibliography command, or cite library documents."}</p>`;
  };
}
