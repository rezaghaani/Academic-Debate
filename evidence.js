/* Academic Debate: source access and evidence checking.
   - Works out whether a fetched source is the full text or only an abstract / login page.
   - Asks the models to back every fact with [S#: "verbatim quote"].
   - Checks each quote against the source's stored text and shows the result. */
"use strict";

// ---------- access ----------
const PAYWALL_RE = /(access through your institution|institutional (access|login)|log ?in to (view|access)|sign in to (view|access|read)|purchase (this )?(article|pdf|access)|buy (this )?article|rent this article|get access|subscribe to (read|view)|full text access|check access|access options|this content is only available|you do not have access|pay per view|preview of subscription content)/i;
function judgeAccess(text, isPdf) {
  if (isPdf && text.replace(/\s+/g, "").length > 2000) return "full";
  const len = text.replace(/\s+/g, " ").length;
  if (len < 2500) return "abstract";
  if (PAYWALL_RE.test(text) && len < 30000) return "abstract";
  return "full";
}

// ---------- prompt ----------
const evidenceOn = () => cfg("evidence") !== "off";
function evidenceRules() {
  if (!evidenceOn()) return "";
  const has = S.profile.sources.some((s) => s.on && s.text);
  return `

EVIDENCE RULES (strict; the researcher checks every quote automatically):
- Every factual claim, number, statistic, date, result or attribution must come from the shared sources. Put a marker directly after it: [S#: "short quote copied word for word from that source"]. Keep each quote under 30 words and copy it exactly, including numbers and units, so it can be found in the source text.
- If no shared source supports a fact, do not present it as fact: either leave it out and say what kind of source is needed, or write [NO SOURCE] directly after it.
- Your own reasoning, suggestions about structure and wording, and definitions of your own terms need no marker.
- A source with access="abstract-only" contains only the abstract or a landing page. Use only what is in that text. If the full paper is needed, say "No full access to S#" so the researcher can download it through their university and attach it.
- Inside a \`\`\`latex block, cite only with \\cite{S#} (no quotes inside LaTeX). Directly after the block add a list headed "Evidence" with one marker per factual claim in the passage.
- In your prose you may name a source by its author and year (the cite attribute, e.g. "Smith et al. (2021) found"), but always keep its [S#: "quote"] marker; the app shows markers as author-year citations.
- If you mention a paper that is not among the shared sources, give its DOI so the researcher can check it. Give a DOI only if you have seen it; the app checks every DOI with Crossref and flags invented ones.
- Never invent sources, quotes, page numbers or figures.${has ? "" : "\n- There are no shared sources yet. Mark any fact you mention with [NO SOURCE] and tell the researcher which sources to add (Search web, a link or an attached PDF)."}`;
}

// ---------- markers -> chips ----------
const MARK_RE = /\[S(\d+)\s*:\s*["“]([^"”\]]{2,600})["”]\s*\]|\[S(\d+)\]|\[NO SOURCE\]/g;
function markEvidence(text) {
  if (!text) return text;
  // leave fenced code untouched
  return text.split(/(```[\s\S]*?```)/g).map((part, k) => k % 2 ? part : part.replace(MARK_RE, (m, n1, q, n2) => {
    if (m === "[NO SOURCE]") return `<span class="ev ev-none" data-none="1">no source</span>`;
    const n = n1 || n2, s = sourceByN(n);
    return `<span class="ev" data-s="${n}"${q ? ` data-q="${encodeURIComponent(q)}"` : ""}>${esc(s ? "(" + citeLabel(s) + ")" : "S" + n)}</span>`;
  })).join("");
}

function quoteRegex(words) { return new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\W_]{0,12}"), "i"); }
function locateQuote(text, q) {
  const words = q.replace(/[‘’]/g, "'").match(/[\p{L}\p{N}]+(?:[.,'][\p{L}\p{N}]+)*/gu) || [];
  if (!words.length || !text) return null;
  let m = text.match(quoteRegex(words));
  if (m) return { at: m.index, len: m[0].length, exact: true };
  if (words.length >= 6) {
    const k = Math.ceil(words.length * 0.6);
    for (const part of [words.slice(0, k), words.slice(-k)]) { m = text.match(quoteRegex(part)); if (m) return { at: m.index, len: m[0].length, exact: false }; }
  }
  return null;
}
function checkMark(el) {
  if (el.dataset.none) { el.title = "No shared source supports this. Find one, or remove the claim."; return "none"; }
  const src = S.profile.sources.find((s) => s.n === +el.dataset.s);
  const q = el.dataset.q ? decodeURIComponent(el.dataset.q) : "";
  let state;
  if (!src) state = "missing";
  else if (!q) state = "noquote";
  else if (!src.text) state = "unread";
  else { const hit = locateQuote(src.text, q); state = !hit ? "notfound" : hit.exact ? "ok" : "partial"; }
  el.classList.add("ev-" + state);
  const who = src ? `${citeLabel(src)} (S${src.n})${sourceDoi(src) ? ", doi " + sourceDoi(src) : ""}. ` : "";
  el.title = { ok: "Quote found in the source. Click to see it.", partial: "Most of the quote was found in the source. Click to check it.",
    notfound: "This quote was NOT found in the source text. Check it before using it.", noquote: "Cited without a quote, so it can't be checked.",
    missing: "There is no source with this number.", unread: "The source text hasn't been read yet." }[state];
  el.title = who + el.title;
  return state;
}

// Runs on every rendered answer: checks markers and counts sentences with numbers but no marker.
function decorateEvidence(div) {
  const counts = {};
  checkAnswerDois(div).catch(() => {});
  div.querySelectorAll(".ev").forEach((el) => { const s = checkMark(el); counts[s] = (counts[s] || 0) + 1; });
  if (!evidenceOn()) return;
  let unsourced = 0;
  div.querySelectorAll("p, li").forEach((blk) => {
    if (blk.closest("pre") || blk.querySelector("p, li")) return;
    const clone = blk.cloneNode(true);
    clone.querySelectorAll(".katex, code, .ev").forEach((x) => x.replaceWith(" \u0001 "));
    const sentences = clone.textContent.split(/(?<=[.!?])\s+(?=[A-Z(])/);
    let pos = 0;
    for (const s of sentences) {
      const body = s.replace(/^\s*\d+[.)]\s+/, "").replace(/\bS\d+\b/g, "").replace(/\b10\.\d{4,9}\/\S+/g, "");
      if (/\d/.test(body) && !s.includes("\u0001")) unsourced++;
      pos += s.length;
    }
  });
  const bad = (counts.notfound || 0) + (counts.missing || 0);
  const notes = [];
  if (bad) notes.push(`${bad} quote${bad > 1 ? "s" : ""} not found in the sources`);
  if (counts.none) notes.push(`${counts.none} claim${counts.none > 1 ? "s" : ""} without a source`);
  if (unsourced) notes.push(`${unsourced} sentence${unsourced > 1 ? "s" : ""} with numbers but no source`);
  if (notes.length) div.insertAdjacentHTML("beforeend", `<div class="ev-warn">Check: ${notes.join(" · ")}</div>`);
}

// ---------- popover ----------
function showEvidence(n, q) {
  const src = S.profile.sources.find((s) => s.n === +n);
  if (!src) { modal(`<h3>S${esc(n)}</h3><p class="muted">There is no source with this number in this chat.</p><div class="row"><button class="primary" onclick="closeModal()">Done</button></div>`); return; }
  let body = "";
  if (q && src.text) {
    const hit = locateQuote(src.text, q);
    if (hit) {
      const a = Math.max(0, hit.at - 320), b = Math.min(src.text.length, hit.at + hit.len + 320);
      const where = typeof placeAt === "function" ? placeLabel(placeAt(src.text, hit.at)) : "";
      body = `<p class="ev-status ok">${hit.exact ? "Quote found in the source" : "Most of the quote was found; check the wording"}${where ? ` \u00b7 ${esc(where)}` : ""}</p>
        <blockquote class="ev-ctx">${a > 0 ? "…" : ""}${esc(src.text.slice(a, hit.at))}<mark>${esc(src.text.slice(hit.at, hit.at + hit.len))}</mark>${esc(src.text.slice(hit.at + hit.len, b))}${b < src.text.length ? "…" : ""}</blockquote>`;
    } else {
      body = `<p class="ev-status bad">This quote does not appear in the source text</p><blockquote class="ev-ctx">“${esc(q)}”</blockquote>
        <p class="muted small">The model may have paraphrased or invented it. ${src.access === "abstract" ? "This source is abstract-only, so the quote may be in the full paper: attach the PDF and check again." : "Don't use this claim until you've checked it."}</p>`;
    }
  } else if (q) body = `<blockquote class="ev-ctx">“${esc(q)}”</blockquote><p class="muted small">The source text hasn't been read yet, so the quote can't be checked.</p>`;
  else body = `<p class="muted small">Cited without a quote, so it can't be checked against the source.</p>`;
  modal(`<div class="ev-src"><span class="n">S${src.n}</span><b>${esc(citeLabel(src))}</b> ${esc(sourceTitle(src))}</div>
    ${sourceDoi(src) ? `<div class="li-sub"><a href="https://doi.org/${escA(sourceDoi(src))}" target="_blank" rel="noopener">doi.org/${esc(sourceDoi(src))}</a></div>` : ""}
    ${src.url ? `<div class="li-sub"><a href="${escA(src.url)}" target="_blank" rel="noopener">${esc(src.url)}</a></div>` : ""}
    ${src.access === "abstract" ? `<p class="acc-note">No full access: only the abstract or landing page was readable.</p>` : ""}
    ${body}<div class="row">${src.url ? `<a class="ghost btn" href="${escA(src.url)}" target="_blank" rel="noopener">Open source</a>` : ""}<button class="primary" onclick="closeModal()">Done</button></div>`);
}
