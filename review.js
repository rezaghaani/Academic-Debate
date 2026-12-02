/* Academic Debate: reviewer simulation and response letters.
   Before submitting: reviewers (the profile's experts, or general roles) read the
   manuscript for a named journal, each on its own model so their views are
   independent, with the library's evidence at hand. An editor then writes the
   decision letter. After real reviews arrive: paste them in, and the app drafts a
   point-by-point response letter whose manuscript changes arrive as tracked
   changes for you to accept or reject. */
"use strict";

const DEFAULT_ROLES = [
  { name: "Methods reviewer", text: "Focus on study design, methods, statistics, reproducibility and whether the data support the conclusions." },
  { name: "Field expert", text: "Focus on novelty, positioning against the literature, interpretation and missing references." },
  { name: "Critical reviewer", text: "Look hard for weaknesses: overclaiming, alternative explanations, inconsistencies between sections, unclear writing." },
];
const reviewsOf = (d) => (d.reviews ||= []);
const REVIEWER_PROMPT = (n, role, journal) => `You are Reviewer ${n} for ${journal || "a peer-reviewed journal"}. ${role.text}
Write a rigorous, fair and specific peer review of the manuscript. Structure it in Markdown:
**Summary** (3 to 4 sentences)
**Major comments** (numbered; each names the section or passage, explains the problem and says what would resolve it)
**Minor comments** (numbered)
Then one line: "Recommendation: Accept", "Recommendation: Minor revision", "Recommendation: Major revision" or "Recommendation: Reject".
Where the library evidence below supports or contradicts a claim in the manuscript, say so and cite it with its [S#: "quote"] marker. Don't invent references.`;
const EDITOR_PROMPT = (journal) => `You are the handling editor at ${journal || "the journal"}. Write the decision letter to the authors based on the reviewer reports: the decision on its own line ("Decision: ..."), then the essential changes ranked by importance (merging overlapping points and naming which reviewer raised each), then optional suggestions, and note where reviewers disagree and what you expect. Markdown, no preamble.`;

async function manuscriptContext(d) {
  const body = d.src.length > 120000 ? d.src.slice(0, 120000) + "\n% [truncated]" : d.src;
  let lib = "";
  if (S.profile.sources.some((s) => s.learn?.indexed)) {
    const head = d.parsed.blocks.filter((b) => ["para", "textenv"].includes(b.kind)).slice(0, 6).map((b) => b.src).join("\n").slice(0, 3000);
    const r = await retrieve(head, 10);
    lib = `\n\n<library_evidence>\n${r.passages.map((c) => `<passage source="S${c.n}"${c.page ? ` page="${c.page}"` : ""}>\n${c.t}\n</passage>`).join("\n")}\n${r.findings.map(claimLine).join("\n")}\n</library_evidence>`;
  }
  return `<manuscript>\n${body}\n</manuscript>${lib}`;
}
const recOf = (t) => (t.match(/Recommendation:\s*(Accept|Minor revision|Major revision|Reject)/i) || [])[1] || "";

async function runReview({ journal, roles }) {
  const d = S.doc; flushEdits();
  const sides = activeSides(); if (!sides.length) { status("Turn on Claude, ChatGPT or both.", true); return; }
  setBusy(true);
  const rv = { id: uid(), kind: "simulated", journal, at: Date.now(), reports: [], editor: null };
  try {
    status("Gathering evidence from the library…");
    const ctx = await manuscriptContext(d);
    await Promise.all(roles.map(async (role, i) => {
      const side = sides[i % sides.length];
      status(`Reviewers are reading the manuscript (${roles.length} in parallel)…`);
      const text = await askSide(side, REVIEWER_PROMPT(i + 1, role, journal), ctx, { maxTokens: 6000, effort: null, purpose: "review" });
      rv.reports[i] = { who: `Reviewer ${i + 1}: ${role.name}`, model: sideName(side), text, rec: recOf(text) };
    }));
    status("The editor is writing the decision…");
    const ed = sides.length > 1 ? sides[(roles.length) % sides.length] : sides[0];
    const text = await askSide(ed, EDITOR_PROMPT(journal), rv.reports.map((r) => `<report reviewer="${esc(r.who)}" model="${r.model}">\n${r.text}\n</report>`).join("\n\n"), { maxTokens: 4000, effort: null, purpose: "review" });
    rv.editor = { model: sideName(ed), text, decision: (text.match(/Decision:\s*([^\n]+)/i) || [])[1] || "" };
    reviewsOf(d).unshift(rv); saveDocs(); status("");
    showReview(rv.id);
  } catch (e) { status("Review failed: " + e.message, true); }
  finally { setBusy(false); }
}

const RESPONSE_PROMPT = `You help the authors answer peer review. Write a point-by-point response that is polite, specific and honest: agree and revise where the reviewer is right, explain clearly where you respectfully disagree, and cite the library evidence with [S#: "quote"] markers where it helps. For every comment that needs a change to the manuscript, give the exact change.
Return ONLY JSON in a \`\`\`json block:
{"intro": "short opening paragraph to the editor",
 "items": [{"reviewer": "Reviewer 1", "comment": "the comment, shortened if long", "response": "your response", "find": "the exact LaTeX to change, copied character for character from the manuscript (whole sentences), or empty", "replace": "the revised LaTeX, or empty"}],
 "close": "short closing paragraph"}`;
async function draftResponse(rvId) {
  const d = S.doc, rv = reviewsOf(d).find((x) => x.id === rvId); if (!rv) return;
  flushEdits(); setBusy(true);
  try {
    status("Drafting the response letter…");
    const ctx = await manuscriptContext(d);
    const reviews = [...rv.reports.map((r) => `<review reviewer="${esc(r.who)}">\n${r.text}\n</review>`), rv.editor ? `<editor>\n${rv.editor.text}\n</editor>` : ""].join("\n\n");
    const side = activeSides()[0] || readerSide();
    const out = parseJson(await askSide(side, RESPONSE_PROMPT, `${ctx}\n\n${reviews}`, { maxTokens: 12000, effort: null, purpose: "review" }));
    let applied = 0, missing = 0;
    const items = (out.items || []).map((it) => {
      let change = "none";
      if (it.find && it.replace && it.find !== it.replace) {
        if (d.src.includes(it.find)) { proposeChange(d, it.find, it.replace, `the response to ${it.reviewer || "the reviewers"}`); change = "tracked"; applied++; }
        else { change = "described"; missing++; }
      }
      return { ...it, change };
    });
    rv.response = { at: Date.now(), by: sideName(side), intro: out.intro || "", close: out.close || "", items };
    saveDocs(); renderPaper(); status(`Response drafted: ${applied} change${applied === 1 ? "" : "s"} added to the manuscript as tracked changes${missing ? `, ${missing} described in the letter only (the passage wasn't found exactly)` : ""}.`);
    showResponse(rv.id);
  } catch (e) { status("Couldn't draft the response: " + e.message, true); }
  finally { setBusy(false); }
}
function responseMarkdown(rv) {
  const r = rv.response; let md_ = `# Response to reviewers\n\n${r.intro}\n`, cur = "";
  r.items.forEach((it, i) => {
    if (it.reviewer !== cur) { cur = it.reviewer; md_ += `\n## ${cur || "Comments"}\n`; }
    md_ += `\n**Comment ${i + 1}.** ${it.comment}\n\n**Response.** ${it.response}\n` + (it.change === "tracked" ? `\n*Change made in the manuscript (see tracked changes).*\n` : it.change === "described" ? `\n*Proposed change:* ${it.replace}\n` : "");
  });
  return md_ + `\n${r.close}\n`;
}
function showResponse(rvId) {
  const rv = reviewsOf(S.doc).find((x) => x.id === rvId); if (!rv?.response) return;
  const text = responseMarkdown(rv);
  modal(`<h3>Response letter</h3><p class="muted small">Drafted by ${esc(rv.response.by)}. Manuscript changes are waiting in the paper as tracked changes.</p><div id="rlBody" class="topic-summary"></div>
    <div class="row"><button class="ghost" id="rlCopy">Copy</button><button class="ghost" id="rlMd">Download .md</button>${defaultTpl("docx") ? `<button class="ghost" id="rlDocx">Word file (your template)</button>` : ""}<span style="flex:1"></span><button class="primary" onclick="closeModal()">Done</button></div>`);
  $("rlBody").appendChild(md(text));
  $("rlCopy").onclick = () => navigator.clipboard.writeText(text);
  $("rlMd").onclick = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/markdown" })); a.download = "response-to-reviewers.md"; a.click(); };
  $("rlDocx")?.addEventListener("click", async () => { try { const r = await buildDocx(defaultTpl("docx"), text); const a = document.createElement("a"); a.href = URL.createObjectURL(r.blob); a.download = "response-to-reviewers.docx"; a.click(); } catch (e) { status(e.message, true); } });
}
function showReview(rvId) {
  const rv = reviewsOf(S.doc).find((x) => x.id === rvId); if (!rv) return;
  const tabs = [...rv.reports.map((r, i) => ({ id: "r" + i, label: r.who.split(":")[0], sub: `${r.model}${r.rec ? " · " + r.rec : ""}`, text: `### ${r.who}\n\n${r.text}` })), ...(rv.editor ? [{ id: "ed", label: "Editor", sub: `${rv.editor.model}${rv.editor.decision ? " · " + rv.editor.decision : ""}`, text: rv.editor.text }] : [])];
  modal(`<h3>${rv.kind === "real" ? "Reviews received" : "Simulated review"}${rv.journal ? " · " + esc(rv.journal) : ""}</h3><p class="muted small">${new Date(rv.at).toLocaleString()}</p>
    <div class="seg seg-sm rv-tabs" style="margin-top:10px">${tabs.map((t, i) => `<button class="toggle${i ? "" : " on"}" data-rv="${t.id}">${esc(t.label)}</button>`).join("")}</div>
    <div class="li-meta" id="rvSub" style="margin-top:6px"></div><div id="rvBody" class="topic-summary"></div>
    <div class="row">${rv.response ? `<button class="ghost" id="rvShowResp">Open response letter</button>` : ""}<span style="flex:1"></span><button class="ghost" onclick="closeModal()">Close</button><button class="primary" id="rvResp">${rv.response ? "Redraft response" : "Draft response letter"}</button></div>`);
  const show = (id) => { const t = tabs.find((x) => x.id === id); $("rvSub").textContent = t.sub; $("rvBody").innerHTML = ""; $("rvBody").appendChild(md(t.text)); document.querySelectorAll(".rv-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.rv === id)); $("rvBody").querySelectorAll(".ev[data-s]").forEach((x) => (x.onclick = () => showEvidence(x.dataset.s, decodeURIComponent(x.dataset.q || "")))); };
  document.querySelectorAll(".rv-tabs button").forEach((b) => (b.onclick = () => show(b.dataset.rv)));
  show(tabs[0].id);
  $("rvResp").onclick = () => { closeModal(); draftResponse(rv.id); };
  $("rvShowResp")?.addEventListener("click", () => showResponse(rv.id));
}
function openReviews() {
  const d = S.doc; if (!d) return;
  const ex = S.profile.experts, list = reviewsOf(d);
  modal(`<h3>Peer review</h3>
    <div class="group list" style="margin-top:10px">${list.map((rv) => `<div class="li"><div class="li-main"><div class="li-title">${rv.kind === "real" ? "Reviews received" : "Simulated review"}${rv.journal ? " · " + esc(rv.journal) : ""}</div><div class="li-meta">${new Date(rv.at).toLocaleDateString()} · ${rv.reports.length} report${rv.reports.length === 1 ? "" : "s"}${rv.editor?.decision ? " · " + esc(rv.editor.decision) : ""}${rv.response ? " · response drafted" : ""}</div></div><div class="li-btns"><button data-rvopen="${rv.id}">Open</button></div></div>`).join("") || `<div class="li"><div class="li-meta">No reviews yet.</div></div>`}</div>
    <div class="group-label">Simulate a review before submitting</div>
    <label>Target journal<input id="rvJournal" placeholder="e.g. Environmental Science & Technology"></label>
    <div class="rv-roles">${(ex.length ? ex : DEFAULT_ROLES).slice(0, 6).map((r, i) => `<label class="rv-role"><input type="checkbox" data-role="${i}" ${i < 3 ? "checked" : ""}> ${esc(r.name)}</label>`).join("")}</div>
    <p class="muted small">${ex.length ? "Reviewers are this profile's experts." : "Add experts to the profile to use your own reviewer roles."} Reviewers alternate between the models that are switched on, so their reports are independent; the editor then writes the decision.</p>
    <div class="row"><button class="primary" id="rvGo">Run review</button></div>
    <div class="group-label">Received real reviews?</div>
    <textarea id="rvPaste" style="min-height:120px;font-family:inherit;font-size:14px" placeholder="Paste the decision letter and reviewer comments here"></textarea>
    <div class="row"><button class="ghost" onclick="closeModal()">Close</button><button class="primary" id="rvReal">Save and draft response</button></div>`);
  document.querySelectorAll("[data-rvopen]").forEach((b) => (b.onclick = () => showReview(b.dataset.rvopen)));
  $("rvGo").onclick = () => {
    const pool = ex.length ? ex : DEFAULT_ROLES;
    const roles = [...document.querySelectorAll("[data-role]")].filter((x) => x.checked).map((x) => pool[+x.dataset.role]);
    if (!roles.length) return;
    const journal = $("rvJournal").value.trim(); closeModal(); runReview({ journal, roles });
  };
  $("rvReal").onclick = () => {
    const text = $("rvPaste").value.trim(); if (!text) return;
    const parts = text.split(/\n(?=\s*(?:Reviewer|Referee)\s*#?\s*\d)/i);
    const rv = { id: uid(), kind: "real", journal: $("rvJournal").value.trim(), at: Date.now(), reports: parts.map((t, i) => ({ who: (t.match(/^\s*((?:Reviewer|Referee)\s*#?\s*\d+)/i) || [, parts.length > 1 ? `Part ${i + 1}` : "Reviews"])[1], model: "received", text: t.trim() })), editor: null };
    reviewsOf(S.doc).unshift(rv); saveDocs(); closeModal(); draftResponse(rv.id);
  };
}
