/* Academic Debate: one identity per paper, and author-year citations.
   On arrival a document is matched to the library by the DOI printed in it and by a
   fingerprint of its text, before anything is spent on it: a copy is skipped, and the PDF of
   a paper held only as an abstract fills that entry instead of becoming a second one.
   The first learning step then confirms the DOI with Crossref (the title must appear in the
   document) or finds it by title, and flags near-identical titles with different DOIs
   (a preprint and its published version) for the researcher to decide.
   Internally the models cite with S-numbers, which are checked against quotes; everywhere the
   researcher reads, a citation shows as author and year from the Crossref record. */
"use strict";

// ---------- recognising a document ----------
const DOI_IN_TEXT = /\b(10\.\d{4,9}\/[^\s"<>,;]+[^\s"<>,;.)\]])/i;
function findDoi(text) {
  // the DOI of the paper itself is printed on its first page; references come much later
  const head = String(text || "").slice(0, 6000).replace(/doi\.org\/\s+/gi, "doi.org/");
  const m = head.match(DOI_IN_TEXT);
  return m ? cleanDoi(m[1]) : "";
}
function fingerprint(text) {
  const t = String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (t.length < 1500) return "";
  // skip the first part, where cover pages and download stamps differ between copies
  return textHash(t.slice(Math.min(2000, t.length - 1500), Math.min(2000, t.length - 1500) + 6000));
}
function titleIn(title, text) {
  const words = normTitle(title).split(" ").filter((w) => w.length > 2);
  if (words.length < 3) return 0;
  const head = " " + normTitle(String(text || "").slice(0, 4000)) + " ";
  return words.filter((w) => head.includes(" " + w + " ")).length / words.length;
}
const sourceDoi = (s) => cleanDoi(s.ref?.doi || s.meta?.doi);
const sourceTitle = (s) => s.ref?.title || s.meta?.title || s.title || "";

// Adds a document's text to the library, or recognises it as one already there.
// Returns { s, action: "added" | "skipped" | "upgraded", match }.
function admitDocument(p, { title, text, by = "you", attached = "", fileKey = "" }) {
  const doi = findDoi(text), fp = fingerprint(text);
  const same = p.sources.find((x) => (fp && x.fp === fp) || (fileKey && x.fileKey === fileKey));
  if (same) return { s: same, action: "skipped", match: same };
  const byDoi = doi && p.sources.find((x) => sourceDoi(x) === doi);
  if (byDoi) {
    if (byDoi.access === "abstract" || byDoi.access === "none" || !byDoi.text) {
      byDoi.text = text; byDoi.access = "full"; byDoi.status = ""; byDoi.fp = fp;
      if (attached) byDoi.attached = attached; if (fileKey) byDoi.fileKey = fileKey;
      if (!byDoi.by.includes(by)) byDoi.by.push(by);
      textChanged(byDoi);
      return { s: byDoi, action: "upgraded", match: byDoi };
    }
    return { s: byDoi, action: "skipped", match: byDoi };
  }
  const s = addSource({ title, text, by });
  s.access = "full"; s.fp = fp; s.learn = {};
  if (attached) s.attached = attached; if (fileKey) s.fileKey = fileKey;
  if (doi) s.meta = { ...(s.meta || {}), doi, doiFrom: "text" };
  return { s, action: "added" };
}

// ---------- first learning step: confirm identity with Crossref ----------
async function identifySource(p, s) {
  const text = s.text || "", fromText = s.meta?.doiFrom === "text";
  let ref = null;
  if (s.meta?.doi) {
    ref = await lookupRef({ doi: s.meta.doi });
    // a DOI found in the text must belong to this document: its title has to appear on the first page
    if (ref && fromText && s.access !== "abstract" && titleIn(ref.title, text) < 0.8) ref = null;
  }
  if (!ref && s.access !== "abstract") {
    // no usable DOI: search Crossref with the start of the document, accept only if the title is in it
    const head = text.slice(0, 600).replace(/\s+/g, " ");
    const m = await crGet(`/works?query.bibliographic=${encodeURIComponent(head)}&rows=5&select=${crFields}`);
    const best = (m?.items || []).map((w) => ({ w, s: titleIn((w.title || [""])[0], text) })).filter((x) => normTitle((x.w.title || [""])[0]).split(" ").length >= 4).sort((a, b) => b.s - a.s)[0];
    if (best && best.s >= 0.85) { ref = refFromWork(best.w); ref.notices = ref.doi ? await noticesFor(ref.doi) : []; ref.status = refStatus(ref.notices); }
  }
  if (!ref && s.meta?.title) ref = await lookupRef({ title: s.meta.title, authors: s.meta.authors, year: s.meta.year });
  if (!ref) { s.ref = { status: "notfound", checkedAt: Date.now() }; return; }
  const taken = new Set(p.sources.filter((x) => x !== s && x.ref?.key).map((x) => x.ref.key));
  ref.key = s.ref?.key && s.ref.doi === ref.doi ? s.ref.key : makeKey(ref, taken);
  ref.checkedAt = Date.now();
  s.ref = ref;
  s.meta = { ...(s.meta || {}), doi: ref.doi, doiFrom: "crossref", title: s.meta?.title || ref.title, year: s.meta?.year || ref.year,
    authors: s.meta?.authors || ref.authors.map((a) => [a.given, a.family].filter(Boolean).join(" ")).join("; "), venue: s.meta?.venue || ref.journal };
  // the same paper already in the library?
  const twin = p.sources.find((x) => x !== s && sourceDoi(x) === ref.doi);
  if (twin) {
    if ((twin.access === "abstract" || !twin.text) && s.access !== "abstract") { mergeInto(p, s, twin); return "merged"; }
    if (s.access === "abstract" && twin.access !== "abstract") { mergeInto(p, twin, s); return "merged"; }
    s.dupOf = twin.id; return "duplicate";
  }
  const near = p.sources.find((x) => x !== s && !x.dupOk && sourceTitle(x) && titleSim(sourceTitle(x), ref.title) >= 0.9);
  if (near && !(s.dupOk || []).includes(near.id)) s.dupOf = near.id;
}
// keep the entry that is already cited (its S-number); give it the better text
function mergeInto(p, from, into) {
  if (from.access !== "abstract" && from.text) { into.text = from.text; into.access = "full"; into.fp = from.fp; into.attached = from.attached || into.attached; into.fileKey = from.fileKey || into.fileKey; }
  into.ref = from.ref?.doi ? from.ref : into.ref; into.meta = { ...(from.meta || {}), ...(into.meta || {}), doi: from.ref?.doi || into.meta?.doi };
  for (const b of from.by) if (!into.by.includes(b)) into.by.push(b);
  textChanged(into);
  removeSource(p, from);
}
function removeSource(p, s) {
  forgetSource(s); tomb(p, s.id);
  p.sources = p.sources.filter((x) => x !== s);
}
function resolveDuplicate(id, keep) {
  const p = S.profile, s = p.sources.find((x) => x.id === id); if (!s) return;
  const twin = p.sources.find((x) => x.id === s.dupOf);
  if (keep === "both") { (s.dupOk ||= []).push(s.dupOf); if (twin) (twin.dupOk ||= []).push(s.id); delete s.dupOf; }
  else removeSource(p, s);
  saveProfiles(); renderSources(); kickLearning();
}

// ---------- author-year labels ----------
function familyNames(s) {
  if (s.ref?.authors?.length) return s.ref.authors.map((a) => a.family || a.given).filter(Boolean);
  const raw = s.meta?.authors || "";
  return raw ? raw.split(/;\s*/).map((n) => n.includes(",") ? n.split(",")[0].trim() : n.trim().split(/\s+/).pop()).filter(Boolean) : [];
}
const yearOf = (s) => String(s.ref?.year || s.meta?.year || "").slice(0, 4);
function baseLabel(s) {
  const f = familyNames(s), y = yearOf(s) || "n.d.";
  if (!f.length) return "";
  return (f.length === 1 ? f[0] : f.length === 2 ? `${f[0]} and ${f[1]}` : `${f[0]} et al.`) + "|" + y;
}
const LABELS = new WeakMap();
function citeMap(p) {
  const stamp = p.sources.map((s) => s.id + (s.ref?.doi || s.meta?.authors || "")).join(",");
  const c = LABELS.get(p); if (c && c.stamp === stamp) return c.map;
  const groups = new Map();
  for (const s of [...p.sources].sort((a, b) => a.n - b.n)) { const b = baseLabel(s); if (b) (groups.get(b) || groups.set(b, []).get(b)).push(s); }
  const map = new Map();
  for (const [b, list] of groups) list.forEach((s, i) => { const [who, y] = b.split("|"); map.set(s.id, { who, year: y + (list.length > 1 ? "abcdefghijklmnopqrstuvwxyz"[i] || "" : "") }); });
  LABELS.set(p, { stamp, map });
  return map;
}
// "Smith et al., 2021" (inside parentheses) or "Smith et al. (2021)" (in running text)
function citeLabel(s, { narrative = false, p = S.profile } = {}) {
  const l = s && citeMap(p).get(s.id);
  if (!l) return s ? "S" + s.n : "?";
  return narrative ? `${l.who} (${l.year})` : `${l.who}, ${l.year}`;
}
function citeGroup(list, opts = {}) {
  const labels = list.map((s) => citeLabel(s, opts));
  return opts.narrative ? labels.join("; ") : "(" + labels.join("; ") + ")";
}
const sourceByN = (n, p = S.profile) => p.sources.find((s) => s.n === +n);
const sourceByKey = (k, p = S.profile) => /^S\d+$/.test(k) ? sourceByN(k.slice(1), p) : p.sources.find((s) => s.ref?.key === k);

// APA 7 style reference entry, plain text with the DOI as a link
function referenceEntry(s) {
  const r = s.ref?.doi ? s.ref : null;
  const authors = r ? r.authors.map((a) => `${a.family}${a.given ? ", " + a.given.split(/[\s-]+/).filter(Boolean).map((g) => g[0] + ".").join(" ") : ""}`) : (s.meta?.authors || "").split(/;\s*/).filter(Boolean);
  const who = authors.length > 20 ? authors.slice(0, 19).join(", ") + ", ... " + authors.at(-1) : authors.length > 1 ? authors.slice(0, -1).join(", ") + ", & " + authors.at(-1) : authors[0] || "";
  const l = citeMap(S.profile).get(s.id), year = l?.year || yearOf(s) || "n.d.";
  const title = (r?.title || s.meta?.title || s.title || "").replace(/\s+/g, " ").replace(/\.$/, "");
  const venue = r?.journal || s.meta?.venue || "";
  const vol = r?.volume ? `, ${r.volume}${r.issue ? `(${r.issue})` : ""}` : "", pages = r?.pages ? `, ${String(r.pages).replace(/-/g, "–")}` : "";
  const doi = sourceDoi(s), link = doi ? ` https://doi.org/${doi}` : s.url ? ` ${s.url}` : "";
  return `${who ? who + " " : ""}(${year}). ${title}.${venue ? ` ${venue}${vol}${pages}.` : ""}${link}`.trim();
}
const referenceSort = (a, b) => (familyNames(a)[0] || sourceTitle(a)).localeCompare(familyNames(b)[0] || sourceTitle(b)) || (citeMap(S.profile).get(a.id)?.year || "").localeCompare(citeMap(S.profile).get(b.id)?.year || "");

// ---------- DOIs the models write in answers ----------
const DOI_CACHE = new Map();
async function checkDoi(doi) {
  if (DOI_CACHE.has(doi)) return DOI_CACHE.get(doi);
  const pr = crGet(`/works/${encodeURIComponent(doi)}`).then((w) => (w ? refFromWork(w) : null)).catch(() => undefined);
  DOI_CACHE.set(doi, pr);
  const r = await pr; if (r === undefined) DOI_CACHE.delete(doi);
  return r;
}
// Under an answer: every DOI a model wrote, checked in Crossref. Invented ones are flagged.
async function checkAnswerDois(div) {
  if (div.querySelector(".doi-check")) return;
  const text = div.innerText || "";
  const dois = [...new Set((text.match(/\b10\.\d{4,9}\/[^\s"<>,;]+[^\s"<>,;.)\]]/g) || []).map(cleanDoi))].slice(0, 30);
  if (!dois.length) return;
  const box = document.createElement("div"); box.className = "doi-check"; box.innerHTML = `<div class="doi-h">Checking ${dois.length} DOI${dois.length > 1 ? "s" : ""} with Crossref…</div>`;
  div.appendChild(box);
  const rows = await Promise.all(dois.map(async (d) => ({ d, lib: S.profile.sources.find((s) => sourceDoi(s) === d), ref: await checkDoi(d) })));
  const bad = rows.filter((r) => r.ref === null).length;
  box.innerHTML = `<div class="doi-h">References in this answer${bad ? ` · <b class="err">${bad} DOI${bad > 1 ? "s" : ""} do${bad > 1 ? "" : "es"} not exist</b>` : ""}</div>` + rows.map(({ d, lib, ref }) => {
    if (lib) return `<div class="doi-row"><span class="acc acc-ok">In library</span> ${esc(citeLabel(lib))}: ${esc(sourceTitle(lib).slice(0, 110))}</div>`;
    if (ref === null) return `<div class="doi-row"><span class="acc acc-bad">Not found</span> ${esc(d)} <span class="muted">does not exist in Crossref, so this reference is probably invented. Don't cite it.</span></div>`;
    if (!ref) return `<div class="doi-row"><span class="acc acc-warn">Unchecked</span> ${esc(d)} <span class="muted">Crossref could not be reached.</span></div>`;
    const who = ref.authors.length > 2 ? `${ref.authors[0].family} et al.` : ref.authors.map((a) => a.family).join(" and ");
    return `<div class="doi-row"><span class="acc acc-full">Exists</span> ${esc(who)}${who ? ", " : ""}${esc(ref.year)}: ${esc(ref.title.slice(0, 110))} <button class="link-btn" data-doiadd="${escA(d)}">Add to library</button></div>`;
  }).join("");
  box.querySelectorAll("[data-doiadd]").forEach((b) => b.onclick = async () => {
    b.disabled = true; b.textContent = "Adding…";
    await addByDoi(b.dataset.doiadd); b.textContent = "Added";
  });
}
async function addByDoi(doi) {
  const p = S.profile; doi = cleanDoi(doi);
  const have = p.sources.find((s) => sourceDoi(s) === doi); if (have) return have;
  let w = null; try { [w] = await oaByDois([doi]); } catch {}
  const ref = await checkDoi(doi);
  const it = w ? { ...inboxItem({ ...w, via: [], verdict: "", screen: {} }, "answer") } : { key: doi, doi, title: ref?.title || doi, authors: (ref?.authors || []).map((a) => [a.given, a.family].filter(Boolean).join(" ")).join("; "), year: ref?.year || "", venue: ref?.journal || "", abstract: "", url: "https://doi.org/" + doi, pdf: "", kw: [], status: "new" };
  const wv = watchOf(p); wv.inbox.unshift(it);
  await addFromInbox(it.key);
  return p.sources.find((s) => sourceDoi(s) === doi);
}
