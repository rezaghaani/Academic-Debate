/* Academic Debate: track changes in the manuscript editor.
   A rewrite from Claude, ChatGPT or a debate is not pasted in directly. The
   passage shows the suggested changes sentence by sentence, with deletions
   struck through and insertions highlighted, and each change can be accepted or
   rejected on its own. The manuscript changes only when every change in the
   passage has been decided (Undo still works afterwards). */
"use strict";

const trackOn = () => cfg("trackChanges") !== "off";
const ABBR = /(?:\b(?:e\.g|i\.e|et al|cf|vs|approx|ca|Fig|Figs|Eq|Eqs|Ref|Refs|Sect|No|Tab|Dr|Prof)\.|\b[A-Z]\.)$/;
// split LaTeX into sentences, keeping paragraph breaks as their own token
function sentenceTokens(src) {
  const out = [];
  src.replace(/\r/g, "").split(/\n[ \t]*\n+/).forEach((para, pi) => {
    if (pi) out.push("¶");
    const parts = para.replace(/\s*\n\s*/g, " ").trim().split(/(?<=[.!?])\s+(?=[A-Z\\(\[])/);
    let buf = "";
    for (const part of parts) {
      buf = buf ? buf + " " + part : part;
      const dollars = (buf.match(/(?<!\\)\$/g) || []).length;
      if (ABBR.test(buf) || dollars % 2) continue;
      out.push(buf); buf = "";
    }
    if (buf) out.push(buf);
  });
  return out.filter((t) => t !== "");
}
const normS = (t) => t.replace(/\s+/g, " ").trim();
function diffSentences(a, b) {
  const n = a.length, m = b.length, L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = normS(a[i]) === normS(b[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const segs = []; let i = 0, j = 0, cur = null;
  const flush = () => { if (cur) { segs.push(cur); cur = null; } };
  while (i < n || j < m) {
    if (i < n && j < m && normS(a[i]) === normS(b[j])) { flush(); segs.push({ eq: a[i] }); i++; j++; }
    else if (j < m && (i === n || L[i][j + 1] >= L[i + 1][j])) { (cur ||= { old: [], new: [] }).new.push(b[j]); j++; }
    else { (cur ||= { old: [], new: [] }).old.push(a[i]); i++; }
  }
  flush();
  return segs;
}
function buildFromTokens(tokens) {
  let s = "", start = true;
  for (const t of tokens) { if (t === "¶") { s += "\n\n"; start = true; } else { s += (start ? "" : " ") + t; start = false; } }
  return s;
}
function proposeChange(d, from, to, by) {
  const segs = diffSentences(sentenceTokens(from), sentenceTokens(to));
  if (!segs.some((x) => !x.eq)) return null;
  const ch = { id: uid(), from, to, by, at: Date.now(), segs: segs.map((x) => x.eq != null ? x : { ...x, id: uid(), decision: null }) };
  (d.changes ||= []).push(ch);
  return ch;
}
function finishChange(d, ch) {
  const tokens = ch.segs.flatMap((x) => x.eq != null ? [x.eq] : x.decision === "accept" ? x.new : x.old);
  const result = buildFromTokens(tokens);
  d.changes = d.changes.filter((c) => c !== ch);
  const k = d.src.indexOf(ch.from);
  if (k < 0) { status("The passage changed while the suggestion was open, so it couldn't be applied.", true); saveDocs(); renderPaper(); return; }
  setDocSource(d.src.slice(0, k) + result + d.src.slice(k + ch.from.length));
  const acc = ch.segs.filter((x) => x.decision === "accept").length, rej = ch.segs.filter((x) => x.decision === "reject").length;
  status(`Applied ${acc} change${acc === 1 ? "" : "s"}${rej ? `, rejected ${rej}` : ""}. Undo reverts it.`);
}
function decide(chId, segId, how) {
  const d = S.doc, ch = d?.changes?.find((c) => c.id === chId); if (!ch) return;
  for (const x of ch.segs) if (x.eq == null && (segId === "*" || x.id === segId)) x.decision = how;
  if (ch.segs.every((x) => x.eq != null || x.decision)) finishChange(d, ch);
  else { saveDocs(); renderPaper(); }
}
const sentHtml = (list) => list.map((t) => t === "¶" ? "<br><br>" : inline(t)).join(" ");
function changeCard(ch) {
  const open = ch.segs.filter((x) => x.eq == null && !x.decision).length;
  return `<div class="tc-card" data-change="${ch.id}" contenteditable="false">
    <div class="tc-head"><span>Suggested by ${esc(ch.by)} · ${open} change${open === 1 ? "" : "s"} to review</span>
      <span class="tc-all"><button data-tc="${ch.id}|*|accept">Accept all</button><button data-tc="${ch.id}|*|reject">Reject all</button></span></div>
    <div class="tc-body">${ch.segs.map((x) => x.eq != null ? (x.eq === "¶" ? "<br><br>" : `<span class="tc-eq">${inline(x.eq)}</span> `)
      : `<span class="tc-hunk ${x.decision || ""}">${x.old.length ? `<del>${sentHtml(x.old)}</del> ` : ""}${x.new.length ? `<ins>${sentHtml(x.new)}</ins> ` : ""}${x.decision ? `<span class="tc-done">${x.decision === "accept" ? "accepted" : "rejected"} <button data-tc="${ch.id}|${x.id}|">undo</button></span>` : `<span class="tc-btns"><button class="tc-ok" title="Accept" data-tc="${ch.id}|${x.id}|accept">✓</button><button class="tc-no" title="Reject" data-tc="${ch.id}|${x.id}|reject">✕</button></span>`}</span> `).join("")}</div></div>`;
}
// called after the paper is rendered: swap the blocks a pending change covers for its review card
function placeChanges() {
  const d = S.doc; if (!d?.changes?.length) return;
  const pd = d.parsed; let pos = pd.pre.length + pd.lead.length;
  const spans = pd.blocks.map((b) => { const s = pos; pos += b.src.length + b.sep.length; return [s, s + b.src.length]; });
  const stale = [];
  for (const ch of d.changes) {
    const k = d.src.indexOf(ch.from); if (k < 0) { stale.push(ch); continue; }
    const end = k + ch.from.length;
    const idx = spans.map((sp, i) => (sp[1] > k && sp[0] < end ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) { stale.push(ch); continue; }
    const els = idx.map((i) => { const el = $("paper").querySelector(`[data-i="${i}"]`); return el?.closest(".blk-wrap") || el; }).filter(Boolean);
    if (!els.length) continue;
    els[0].insertAdjacentHTML("beforebegin", changeCard(ch));
    els.forEach((el) => el.remove());
  }
  if (stale.length) { d.changes = d.changes.filter((c) => !stale.includes(c)); saveDocs(); status(`${stale.length} suggestion${stale.length > 1 ? "s" : ""} no longer matched the text and ${stale.length > 1 ? "were" : "was"} removed.`, true); }
}
function initTrack() {
  $("paper").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tc]"); if (!b) return;
    e.stopPropagation();
    const [chId, segId, how] = b.dataset.tc.split("|");
    const ch = S.doc.changes.find((c) => c.id === chId);
    if (!how) { const x = ch.segs.find((y) => y.id === segId); if (x) x.decision = null; saveDocs(); renderPaper(); return; }
    decide(chId, segId, how);
  }, true);
}
