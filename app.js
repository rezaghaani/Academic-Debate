/* Academic Debate: Claude and ChatGPT side by side, with shared history, blind debate,
   shared sources, experts, figures and GitHub. Runs entirely in the browser. */
"use strict";

// ---------------- storage ----------------
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const $ = (id) => document.getElementById(id);
const uid = () => Math.random().toString(36).slice(2, 10);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const SETTING_IDS = ["anthKey", "claudeModel", "claudeEffort", "oaiKey", "gptModel", "gptEffort", "imgModel",
  "ghToken", "ghRepo", "ghDataRepo", "ghBranch", "ghSaveBranch", "rounds", "judge", "evidence", "ghDataBranch", "learnMode", "learnDeep", "learnModel", "learnReview", "costCap", "trackChanges", "oaKey"];

// Set by the nightly GitHub job (nightly/run.mjs), which drives the app with no one at the screen.
const HEADLESS = (() => { try { return localStorage.getItem("dr.headless") === "1"; } catch { return false; } })();
const S = {
  settings: store.get("dr.settings", {}),
  profiles: [],         // research topics (profiles.js)
  profile: null,        // the open profile: its sources, chats, manuscripts, experts, templates
  conv: null,           // the chat on screen (the profile's chat, or the open manuscript's chat)
  on: store.get("dr.on", { claude: true, gpt: true }),
  pending: [],          // attachments for next message
  abort: null,
  busy: false,
  docs: [],             // manuscripts (editor.js)
  doc: null,            // manuscript open in the editor
  target: null,         // passage selected in the editor
};
function newConv() { return { id: new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-"), turns: [], sources: [] }; }
function saveConv() { if (S.conv && harvestFindings()) renderLearn(); saveProfiles(); scheduleSync(90000); }
const cfg = (k) => S.settings[k] ?? "";

// ---------------- prompts ----------------
const BASE_SYSTEM = `You are one of two AI assistants (Claude from Anthropic and ChatGPT from OpenAI) working side by side for an academic researcher.
The conversation history contains only the answers the researcher chose to keep, possibly edited by them. Treat each kept answer as the agreed working version, whichever assistant wrote it, and build on it.
Rules:
- Be precise and specific. Cite the shared sources by their [S#] number when you use them.
- Never invent references, authors, titles, DOIs or data. Where a citation is needed but not available, write [CITATION NEEDED].
- For a figure, chart or diagram, give Python (matplotlib) code in a \`\`\`python block whose first line is "# figure", or a complete SVG in a \`\`\`svg block. For LaTeX documents, TikZ is fine.`;

const DEBATE_ROUND = (mine, theirs, round, total) => `Debate round ${round} of ${total}. You and the other assistant both answered the researcher's latest message independently.

<your_previous_answer>
${mine}
</your_previous_answer>

<other_assistant_answer>
${theirs}
</other_assistant_answer>

Compare the two. For each substantive point of difference say AGREE, DISAGREE (with reasons) or PARTLY AGREE (with your amendment). Concede where the other answer is better; hold firm where you have evidence. Then give your full revised answer to the researcher's message.
Also check every [S#: "quote"] marker in the other answer against the shared sources: point out any quote that does not appear in that source, does not support its claim, or any fact left without a source.
End with exactly one line: CONSENSUS: YES or CONSENSUS: NO (YES only if no substantive disagreement remains).`;

const DEBATE_FINAL = (transcript) => `The debate between the two assistants is finished. Here is the full transcript:

${transcript}

Write the single best answer to the researcher's latest message, using everything the two assistants agreed on. Write it as the answer itself, not as a description of the debate. If any substantive disagreement remains, add a short final section titled "Points still disputed" stating both positions fairly.`;

// ---------------- API: Claude ----------------
// Server-sent events reader (used for answers that appear word by word)
async function* sseEvents(r) {
  const rd = r.body.getReader(), dec = new TextDecoder(); let buf = "";
  for (;;) {
    const { done, value } = await rd.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let k;
    while ((k = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, k); buf = buf.slice(k + 2);
      const data = chunk.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
      if (data && data !== "[DONE]") { try { yield JSON.parse(data); } catch {} }
    }
  }
}

// tag: who/what the tokens are for (usage.js). onText: streams partial text when given.
// Some models reject the effort setting, and some OpenAI models stream only for verified
// organisations. When that happens, retry without it and remember it for that model.
const QUIRKS = (() => { try { return JSON.parse(localStorage.getItem("dr.quirks") || "{}"); } catch { return {}; } })();
function noteQuirk(model, what) { (QUIRKS[model] ||= {})[what] = true; try { localStorage.setItem("dr.quirks", JSON.stringify(QUIRKS)); } catch {} }
async function withFallbacks(fn, opts, model) {
  const q = QUIRKS[model] || {};
  let o = { ...opts };
  if (q.noEffort) o.effort = "";
  if (q.noStream && o.onText) { const cb = o.onText; delete o.onText; const r = await withFallbacks(fn, o, model); cb(r.text); return r; }
  try { return await fn(o); }
  catch (e) {
    if (e.name === "AbortError") throw e;
    const m = e.message || "";
    if (!q.noEffort && /effort|output_config|reasoning/i.test(m)) { noteQuirk(model, "noEffort"); return withFallbacks(fn, opts, model); }
    if (!q.noStream && o.onText && /stream/i.test(m)) { noteQuirk(model, "noStream"); return withFallbacks(fn, opts, model); }
    throw e;
  }
}
async function claudeCall(opts) { return withFallbacks(claudeCallRaw, opts, opts.model || cfg("claudeModel")); }
async function gptCall(opts) { return withFallbacks(gptCallRaw, opts, opts.model || cfg("gptModel")); }

async function claudeCallRaw({ system, messages, tools, effort, signal, maxTokens = 16000, model: useModel, tag = {}, onText }) {
  const key = cfg("anthKey"), model = useModel || cfg("claudeModel");
  if (!key || !model) throw new Error("Add your Anthropic key and pick a Claude model in Settings.");
  const headers = { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json", "anthropic-dangerous-direct-browser-access": "true" };
  const eff = effort ?? cfg("claudeEffort");
  if (onText && !tools) {
    const body = { model, max_tokens: maxTokens, system, messages, stream: true };
    if (eff) body.output_config = { effort: eff };
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", signal, headers, body: JSON.stringify(body) });
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error("Claude: " + (d.error?.message || r.status)); }
    if (!(r.headers.get("content-type") || "").includes("event-stream")) { // a proxy or server that doesn't stream
      const d = await r.json(); const u = d.usage || {};
      trackUsage(model, (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), u.output_tokens || 0, tag);
      const txt = (d.content || []).filter((b) => b.type === "text").map((b) => b.text).join(""); onText(txt);
      return { text: txt, blocks: d.content || [], found: [] };
    }
    let text = "", inTok = 0, outTok = 0;
    for await (const ev of sseEvents(r)) {
      if (ev.type === "message_start") { const u = ev.message?.usage || {}; inTok = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0); outTok = u.output_tokens || 0; }
      else if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") { text += ev.delta.text; onText(text); }
      else if (ev.type === "message_delta" && ev.usage) outTok = ev.usage.output_tokens ?? outTok;
      else if (ev.type === "error") throw new Error("Claude: " + (ev.error?.message || "stream error"));
    }
    trackUsage(model, inTok, outTok, tag);
    return { text, blocks: [{ type: "text", text }], found: [] };
  }
  let msgs = messages.slice();
  const all = [];
  for (let i = 0; i < 4; i++) {
    const body = { model, max_tokens: maxTokens, system, messages: msgs };
    if (eff) body.output_config = { effort: eff };
    if (tools) body.tools = tools;
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", signal, headers, body: JSON.stringify(body) });
    const d = await r.json();
    if (!r.ok) throw new Error("Claude: " + (d.error?.message || r.status));
    const u = d.usage || {};
    trackUsage(model, (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), u.output_tokens || 0, tag);
    all.push(...d.content);
    if (d.stop_reason !== "pause_turn") break;
    msgs = [...msgs, { role: "assistant", content: d.content }];
  }
  const text = all.filter((b) => b.type === "text").map((b) => b.text).join("");
  const found = [];
  for (const b of all) {
    if (b.type === "web_search_tool_result" && Array.isArray(b.content))
      b.content.forEach((x) => x.url && found.push({ url: x.url, title: x.title }));
  }
  if (onText) onText(text);
  return { text, blocks: all, found };
}

// ---------------- API: OpenAI ----------------
async function gptCallRaw({ system, input, tools, effort, signal, model: useModel, tag = {}, onText }) {
  const key = cfg("oaiKey"), model = useModel || cfg("gptModel");
  if (!key || !model) throw new Error("Add your OpenAI key and pick a ChatGPT model in Settings.");
  const body = { model, instructions: system, input };
  const eff = effort ?? cfg("gptEffort");
  if (eff) body.reasoning = { effort: eff };
  if (tools) body.tools = tools;
  const stream = !!onText;
  if (stream) body.stream = true;
  const r = await fetch("https://api.openai.com/v1/responses", {
    method: "POST", signal,
    headers: { authorization: "Bearer " + key, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  let d;
  if (stream && r.ok && (r.headers.get("content-type") || "").includes("event-stream")) {
    let partial = "";
    for await (const ev of sseEvents(r)) {
      if (ev.type === "response.output_text.delta") { partial += ev.delta || ""; onText(partial); }
      else if (ev.type === "response.completed") d = ev.response;
      else if (ev.type === "response.failed" || ev.type === "error") throw new Error("ChatGPT: " + (ev.response?.error?.message || ev.error?.message || ev.message || "stream error"));
    }
    if (!d) d = { output: [{ type: "message", content: [{ type: "output_text", text: partial, annotations: [] }] }] };
  } else {
    d = await r.json();
    if (!r.ok) throw new Error("ChatGPT: " + (d.error?.message || r.status));
  }
  trackUsage(model, d.usage?.input_tokens || 0, d.usage?.output_tokens || 0, tag);
  let text = ""; const found = [];
  for (const item of d.output || []) {
    if (item.type !== "message") continue;
    for (const c of item.content || []) {
      if (c.type === "output_text") {
        text += c.text;
        (c.annotations || []).forEach((a) => a.type === "url_citation" && found.push({ url: a.url, title: a.title }));
      }
    }
  }
  return { text, found };
}

async function gptImage(prompt, signal) {
  const r = await fetch("https://api.openai.com/v1/images/generations", {
    method: "POST", signal,
    headers: { authorization: "Bearer " + cfg("oaiKey"), "content-type": "application/json" },
    body: JSON.stringify({ model: cfg("imgModel") || "gpt-image-1", prompt, size: "1024x1024" }),
  });
  const d = await r.json();
  if (!r.ok) throw new Error("Image: " + (d.error?.message || r.status));
  return "data:image/png;base64," + d.data[0].b64_json;
}

// ---------------- model lists ----------------
async function loadModels() {
  const msg = $("modelsMsg"); msg.textContent = "Loading models...";
  const out = [];
  if (cfg("anthKey")) {
    try {
      const r = await fetch("https://api.anthropic.com/v1/models?limit=100", { headers: {
        "x-api-key": cfg("anthKey"), "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" } });
      const d = await r.json(); if (!r.ok) throw new Error(d.error?.message);
      fillSelect("claudeModel", d.data.map((m) => m.id), cfg("claudeModel"));
      S.claudeIds = d.data.map((m) => m.id);
      out.push(`Claude: ${d.data.length} models`);
    } catch (e) { out.push("Claude models failed: " + e.message); }
  }
  if (cfg("oaiKey")) {
    try {
      const r = await fetch("https://api.openai.com/v1/models", { headers: { authorization: "Bearer " + cfg("oaiKey") } });
      const d = await r.json(); if (!r.ok) throw new Error(d.error?.message);
      const skip = /embedding|whisper|tts|dall-e|image|audio|realtime|moderation|transcribe|search|davinci|babbage/;
      const minor = (i) => (/mini|nano/.test(i) ? 2 : 0) + (/\d{4}-\d{2}-\d{2}|preview/.test(i) ? 1 : 0) + (/^chatgpt|^o\d/.test(i) ? 4 : 0);
      const ids = d.data.map((m) => m.id).filter((i) => /^(gpt|o\d|chatgpt)/.test(i) && !skip.test(i)).sort((a, b) => minor(a) - minor(b) || b.localeCompare(a, undefined, { numeric: true }));
      fillSelect("gptModel", ids, cfg("gptModel"));
      S.gptIds = ids;
      out.push(`ChatGPT: ${ids.length} models`);
    } catch (e) { out.push("ChatGPT models failed: " + e.message); }
  }
  msg.textContent = out.join(" · ") || "Paste at least one API key above first.";
  $("settingsMsg").textContent = msg.textContent;
  const lm = $("learnModel"), cur = cfg("learnModel");
  lm.innerHTML = `<option value="">Same as the Claude model</option>` + (S.claudeIds || []).map((i) => `<option value="${esc(i)}">${esc(i)}</option>`).join("") + (S.gptIds || []).map((i) => `<option value="gpt:${esc(i)}">ChatGPT: ${esc(i)}</option>`).join("");
  lm.value = cur; if (lm.value !== cur) lm.value = "";
  readSettings();
}
function fillSelect(id, ids, current) {
  const el = $(id);
  el.innerHTML = ids.map((i) => `<option ${i === current ? "selected" : ""}>${esc(i)}</option>`).join("");
  if (!ids.includes(current) && current) el.insertAdjacentHTML("afterbegin", `<option selected>${esc(current)}</option>`);
}

// ---------------- GitHub ----------------
// opts.repo: another repository (the private data repository); default is the manuscript repository
async function gh(path, opts = {}) {
  const repo = opts.repo || cfg("ghRepo");
  if (!cfg("ghToken") || !repo) throw new Error("Add your GitHub token and repository in Settings.");
  const r = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...opts, headers: { authorization: "Bearer " + cfg("ghToken"), accept: opts.raw ? "application/vnd.github.raw" : "application/vnd.github+json", ...(opts.headers || {}) },
  });
  if (opts.raw) { if (!r.ok) throw new Error("GitHub: " + r.status + " for " + path); return r; }
  const d = r.status === 204 ? {} : await r.json();
  if (!r.ok) { const e = new Error("GitHub: " + (d.message || r.status)); e.status = r.status; throw e; }
  return d;
}
const b64utf8 = (s) => { const b = new TextEncoder().encode(s); let x = ""; for (let i = 0; i < b.length; i += 0x8000) x += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(x); };
async function ensureBranch(branch, repo) {
  const o = repo ? { repo } : {};
  try { await gh(`/git/ref/heads/${encodeURIComponent(branch)}`, o); return; } catch (e) { if (e.status !== 404 && e.status !== 409) throw e; }
  let baseName = cfg("ghBranch") || "master";
  if (repo && repo !== cfg("ghRepo")) baseName = (await gh("", o)).default_branch || "main";
  let base;
  try { base = await gh(`/git/ref/heads/${encodeURIComponent(baseName)}`, o); }
  catch (e) {
    if (!repo || (e.status !== 404 && e.status !== 409)) throw e;
    // a brand-new empty repository: give it a first commit so branches can start from it
    await gh(`/contents/README.md`, { ...o, method: "PUT", body: JSON.stringify({ message: "Start the data repository (Academic Debate)", content: b64utf8("# Research data\n\nPrivate data for Academic Debate: profiles, library and learning. Keep this repository private.\n") }) });
    base = await gh(`/git/ref/heads/${encodeURIComponent((await gh("", o)).default_branch || "main")}`, o);
  }
  await gh("/git/refs", { ...o, method: "POST", body: JSON.stringify({ ref: "refs/heads/" + branch, sha: base.object.sha }) });
}
async function putFile(path, content, branch, message, repo) {
  const o = repo ? { repo } : {};
  let sha;
  try { sha = (await gh(`/contents/${encodePath(path)}?ref=${encodeURIComponent(branch)}`, o)).sha; } catch (e) { if (e.status !== 404) throw e; }
  return gh(`/contents/${encodePath(path)}`, { ...o, method: "PUT", body: JSON.stringify({ message, content: b64utf8(content), branch, sha }) });
}
const encodePath = (p) => p.split("/").map(encodeURIComponent).join("/");
async function readRepoFile(path) {
  const r = await gh(`/contents/${encodePath(path)}?ref=${encodeURIComponent(cfg("ghBranch") || "master")}`, { raw: true });
  if (/\.pdf$/i.test(path)) return pdfText(await r.arrayBuffer());
  return r.text();
}

// ---------------- PDF text ----------------
let pdfjsReady;
function loadPdfJs() {
  pdfjsReady ||= new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
    s.onload = () => { pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js"; res(); };
    s.onerror = rej; document.head.appendChild(s);
  });
  return pdfjsReady;
}
async function pdfText(buf) {
  await loadPdfJs();
  const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
  let out = "";
  for (let p = 1; p <= pdf.numPages; p++) {
    const c = await (await pdf.getPage(p)).getTextContent();
    // keep line breaks so section headings (Methods, Results...) can be found later
    out += `\n[page ${p}]\n` + c.items.map((i) => i.str + (i.hasEOL ? "\n" : " ")).join("");
  }
  return out;
}
const b64ToBuf = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;

// ---------------- shared sources ----------------
function addSource({ url = "", title = "", text = "", by = "you" }) {
  const ex = url && S.profile.sources.find((s) => s.url === url);
  if (ex) { if (!ex.by.includes(by)) ex.by.push(by); if (text && !ex.text) { ex.text = text; textChanged(ex); } renderSources(); saveConv(); return ex; }
  const s = { id: uid(), n: S.profile.sources.reduce((m, x) => Math.max(m, x.n), 0) + 1, url, title: title || url, text, by: [by], on: true, access: text ? "full" : undefined };
  S.profile.sources.push(s); renderSources(); saveConv(); return s;
}
async function fetchIntoSource(src, signal) {
  // Uses Claude's server-side web_fetch so the browser is not blocked by other sites.
  src.status = "reading"; renderSources();
  try {
    const r = await claudeCall({
      system: "You fetch web pages. Do not summarise.", effort: "low", maxTokens: 1024, signal, tag: { purpose: "fetch" },
      tools: [{ type: "web_fetch_20250910", name: "web_fetch", max_uses: 1, max_content_tokens: 40000 }],
      messages: [{ role: "user", content: `Use web_fetch on this exact URL, then reply only DONE.\n${src.url}` }],
    });
    const res = r.blocks.find((b) => b.type === "web_fetch_tool_result");
    const c = res?.content;
    if (!c || c.type === "web_fetch_tool_result_error") throw new Error(c?.error_code || "not fetched");
    const doc = c.content;
    src.title = doc.title || src.title;
    const isPdf = doc.source.type === "base64";
    src.text = isPdf ? await pdfText(b64ToBuf(doc.source.data)) : doc.source.data;
    src.access = judgeAccess(src.text, isPdf); textChanged(src);
    src.status = "";
  } catch (e) { if (e.name === "AbortError") throw e; src.status = "failed: " + e.message; src.access = "none"; }
  kickLearning();
  renderSources(); saveConv();
}
function sourcesBlock() {
  const on = S.profile.sources.filter((s) => s.on && s.text);
  if (!on.length) return "";
  return "\n\n<shared_sources>\n" + on.map((s) =>
    `<source id="S${s.n}" cite="${esc(citeLabel(s))}"${sourceDoi(s) ? ` doi="${esc(sourceDoi(s))}"` : ""} title="${esc(s.title)}" url="${esc(s.url)}" access="${s.access === "abstract" ? "abstract-only" : "full-text"}">\n${s.text.slice(0, 30000)}${s.text.length > 30000 ? "\n[source truncated here]" : ""}\n</source>`).join("\n") + "\n</shared_sources>";
}
// side: "claude" or "gpt"; skills can be given to one model only
function systemPrompt(expertId, t, side) {
  const ex = S.profile.experts.find((e) => e.id === expertId);
  return BASE_SYSTEM + (ex ? `\n\n<expert_role name="${esc(ex.name)}">\n${ex.text}\n</expert_role>` : "") + skillsBlock(side, t) + briefBlock() + (t && CTX.has(t.id) ? libraryBlock(t) : libraryMode() ? "" : sourcesBlock()) + manuscriptBlock() + evidenceRules();
}

// ---------------- history ----------------
function userContentClaude(t) {
  const parts = (t.images || []).map((d) => ({ type: "image", source: { type: "base64", media_type: d.split(";")[0].slice(5), data: d.split(",")[1] } }));
  parts.push({ type: "text", text: t.prompt || t.user || "(see attachment)" });
  return parts;
}
function userContentGpt(t) {
  const parts = [{ type: "input_text", text: t.prompt || t.user || "(see attachment)" }];
  (t.images || []).forEach((d) => parts.push({ type: "input_image", image_url: d }));
  return parts;
}
function history(uptoTurn) {
  const c = [], g = [];
  for (const t of S.conv.turns) {
    if (t === uptoTurn) break;
    if (t.kept == null) continue;
    c.push({ role: "user", content: userContentClaude(t) }, { role: "assistant", content: t.kept || "(empty)" });
    g.push({ role: "user", content: userContentGpt(t) }, { role: "assistant", content: t.kept || "(empty)" });
  }
  c.push({ role: "user", content: userContentClaude(uptoTurn) });
  g.push({ role: "user", content: userContentGpt(uptoTurn) });
  return { c, g };
}

// ---------------- sending ----------------
const URL_RE = /https?:\/\/[^\s<>()"']+[^\s<>()"'.,;:!?]/g;

const activeSides = () => ["claude", "gpt"].filter((s) => S.on[s]);

// kind: "chat" | "debate" | "research" | "image"
// opts (used by Create): { text, mode, create, prompt }
async function send(kind = "chat", opts = {}) {
  if (S.busy) return;
  const fromInput = opts.text == null;
  const text = fromInput ? $("input").value.trim() : opts.text;
  if (!text && !S.pending.length) return;
  const sides = activeSides();
  if (!sides.length) { status("Turn on Claude, ChatGPT or both.", true); return; }
  if (overCap() && !confirm(`This month's spending has reached your cap of ${fmtUSD(capUSD())}. Send anyway?`)) return;
  if (kind === "debate" && sides.length < 2) { status("Turn on both Claude and ChatGPT to run a debate.", true); return; }
  if (kind === "image" && !S.on.gpt) { status("Image generation needs ChatGPT turned on.", true); return; }
  const mode = opts.mode || (kind === "chat" ? (sides.length === 2 ? "both" : sides[0]) : kind);
  const last = S.conv.turns.at(-1);
  const keepable = last && (last.claude?.text != null || last.gpt?.text != null || last.debate?.final);
  if (last && last.kept == null && keepable) { status("Keep or edit one of the answers above first, so both models share the same history."); return; }

  const t = { id: uid(), user: text, mode, sides, expert: $("expertPick").value,
    images: S.pending.filter((a) => a.kind === "image").map((a) => a.data), claude: null, gpt: null, kept: null };
  if (opts.create) { t.create = opts.create; t.prompt = opts.prompt; t.sides = mode === "claude" || mode === "gpt" ? [mode] : ["claude", "gpt"]; }
  if (opts.figure) { t.figure = opts.figure; t.prompt = opts.prompt; }
  if (S.doc) {
    flushEdits();
    if (S.target && !opts.create && !opts.figure && mode !== "image" && mode !== "research") {
      const src = targetSource();
      t.target = { text: S.target.text, src };
      t.prompt = targetPrompt(text, S.target.text, src);
      clearTarget();
    }
  }
  if (fromInput) { S.pending = []; renderAttach(); $("input").value = ""; autoGrow(); }
  S.conv.turns.push(t); saveConv();
  setBusy(true);
  const signal = S.abort.signal;
  try {
    const links = [...new Set(text.match(URL_RE) || [])];
    if (links.length && cfg("anthKey")) {
      status(`Reading ${links.length} link(s) for both models...`);
      const srcs = links.map((u) => addSource({ url: u, by: "link" })).filter((s) => !s.text);
      await Promise.all(srcs.map((s) => fetchIntoSource(s, signal)));
      if (accessNote()) status(accessNote().trim());
    }
    if (t.mode !== "image" && t.mode !== "research") await prepareContext(t);
    if (t.mode === "image") await runImage(t, signal);
    else if (t.mode === "debate") await runDebate(t, signal);
    else if (t.mode === "research") await runResearch(t, signal);
    else await runPair(t, signal);
    status(accessNote().trim());
  } catch (e) {
    status(e.name === "AbortError" ? "Stopped." : e.message, true);
  } finally { setBusy(false); saveConv(); render(); }
}

// onText (optional) receives the answer as it is written
async function runOne(side, t, signal, extra, onText) {
  const sys = systemPrompt(t.expert, t, side);
  const { c, g } = history(t);
  if (extra) { c.push(...extra.c); g.push(...extra.g); }
  const tag = { purpose: t.mode === "debate" ? "debate" : t.create ? "create" : "chat", turn: t, side };
  return side === "claude" ? (await claudeCall({ system: sys, messages: c, signal, tag, onText })).text
                           : (await gptCall({ system: sys, input: g, signal, tag, onText })).text;
}
// redraw at most every 150 ms while answers stream in
let streamT = 0;
function streamRender() { const now = Date.now(); if (now - streamT > 150) { streamT = now; render(); } }

async function runPair(t, signal) {
  const sides = t.mode === "both" ? ["claude", "gpt"] : [t.mode];
  sides.forEach((s) => (t[s] = { status: "thinking" }));
  render();
  await Promise.all(sides.map(async (s) => {
    try { t[s] = { text: await runOne(s, t, signal, null, (txt) => { t[s] = { streaming: true, text: txt }; streamRender(); }) }; if (t.figure) { render(); drawFigureFor(t, s); } }
    catch (e) { if (e.name === "AbortError") throw e; t[s] = { error: e.message }; }
    saveConv(); render();
  }));
  if (sides.length === 1 && t[sides[0]].text != null) { t.kept = t[sides[0]].text; t.keptFrom = sides[0]; }
}

async function runResearch(t, signal) {
  const sides = t.sides || ["claude", "gpt"];
  sides.forEach((s) => (t[s] = { status: "searching" })); render();
  const ask = `Research task: ${t.user}\nSearch the web thoroughly, then report the key findings with the source URL for each claim.`;
  const tc = { ...t, user: ask, prompt: null };
  const { c, g } = history(tc);
  const jobs = [
    sides.includes("claude") && claudeCall({ system: systemPrompt(t.expert, null, "claude"), messages: c, signal, tag: { purpose: "search", turn: t, side: "claude" }, tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 6 }] })
      .then((r) => { t.claude = { text: r.text }; r.found.forEach((f) => addSource({ ...f, by: "claude" })); })
      .catch((e) => { if (e.name === "AbortError") throw e; t.claude = { error: e.message }; }),
    sides.includes("gpt") && gptCall({ system: systemPrompt(t.expert, null, "gpt"), input: g, signal, tag: { purpose: "search", turn: t, side: "gpt" }, tools: [{ type: "web_search" }] })
      .then((r) => { t.gpt = { text: r.text }; r.found.forEach((f) => addSource({ ...f, by: "gpt" })); })
      .catch((e) => { if (e.name === "AbortError") throw e; t.gpt = { error: e.message }; }),
  ].filter(Boolean);
  await Promise.all(jobs.map((j) => j.then(render)));
  if (sides.length === 1 && t[sides[0]].text != null) { t.kept = t[sides[0]].text; t.keptFrom = sides[0]; }
  const todo = S.profile.sources.filter((s) => !s.text && !s.status && s.url).slice(0, 10);
  if (todo.length) {
    status(`Reading ${todo.length} sources into the shared pool...`);
    for (let i = 0; i < todo.length; i += 3) await Promise.all(todo.slice(i, i + 3).map((s) => fetchIntoSource(s, signal)));
  }
  status("Sources pooled. Keep one summary (or edit to merge both); both models will now work from the same sources." + accessNote());
}

async function runDebate(t, signal) {
  const rounds = Math.max(1, Math.min(6, +cfg("rounds") || 3));
  t.debate = { transcript: [], stage: "Independent answers" }; render();
  const ans = {};
  const live = (s) => (txt) => { t.debate.live = { ...(t.debate.live || {}), [s]: txt.length }; streamRender(); };
  await Promise.all(["claude", "gpt"].map(async (s) => { ans[s] = await runOne(s, t, signal, null, live(s)); }));
  t.debate.transcript.push({ side: "claude", label: "Independent answer", text: ans.claude },
                           { side: "gpt", label: "Independent answer", text: ans.gpt });
  let agreedAt = 0;
  for (let r = 1; r <= rounds; r++) {
    t.debate.stage = `Debate round ${r} of ${rounds}`; render();
    const next = {};
    await Promise.all(["claude", "gpt"].map(async (s) => {
      const other = s === "claude" ? "gpt" : "claude";
      const prompt = DEBATE_ROUND(ans[s], ans[other], r, rounds);
      const extra = { c: [{ role: "assistant", content: ans[s] }, { role: "user", content: prompt }],
                      g: [{ role: "assistant", content: ans[s] }, { role: "user", content: prompt }] };
      next[s] = await runOne(s, t, signal, extra, live(s));
    }));
    Object.assign(ans, next);
    t.debate.transcript.push({ side: "claude", label: `Round ${r}`, text: ans.claude }, { side: "gpt", label: `Round ${r}`, text: ans.gpt });
    saveConv();
    const yes = (x) => /CONSENSUS:\s*\**\s*YES/i.test(x);
    if (yes(ans.claude) && yes(ans.gpt)) { agreedAt = r; break; }
  }
  t.debate.stage = "Writing the agreed answer"; render();
  const judge = cfg("judge") || "claude";
  const tr = t.debate.transcript.map((x) => `### ${x.side === "claude" ? "Claude" : "ChatGPT"}, ${x.label}\n${x.text}`).join("\n\n");
  const fin = DEBATE_FINAL(tr);
  t.debate.final = await runOne(judge, t, signal, { c: [{ role: "assistant", content: "(debate held)" }, { role: "user", content: fin }],
                                                 g: [{ role: "assistant", content: "(debate held)" }, { role: "user", content: fin }] });
  t.debate.agreedAt = agreedAt; t.debate.judge = judge; t.debate.stage = "";
}

async function runImage(t, signal) {
  if (t.sides?.includes("claude")) t.claude = { note: "Claude's API can't generate images. For charts and diagrams, use Both and ask for a figure; each model writes code you can run here." };
  t.gpt = { status: "drawing" }; render();
  try { t.gpt = { image: await gptImage(t.user, signal), text: "" }; }
  catch (e) { if (e.name === "AbortError") throw e; t.gpt = { error: e.message }; }
  t.kept = `[An image was generated from this prompt and shown to the researcher.]`; t.keptFrom = "gpt";
}

// ---------------- rendering ----------------
function md(text) {
  const div = document.createElement("div");
  div.innerHTML = DOMPurify.sanitize(marked.parse(markEvidence(text || "")));
  try { renderMathInElement(div, { delimiters: [{ left: "$$", right: "$$", display: true }, { left: "\\[", right: "\\]", display: true },
    { left: "\\(", right: "\\)", display: false }, { left: "$", right: "$", display: false }], throwOnError: false }); } catch {}
  div.querySelectorAll("pre code").forEach((code) => {
    const lang = (code.className.match(/language-(\w+)/) || [])[1];
    const src = code.textContent;
    const pre = code.parentElement;
    if (lang === "svg" || (lang === "xml" && src.trim().startsWith("<svg"))) {
      const fig = document.createElement("div"); fig.className = "figure-out";
      fig.innerHTML = DOMPurify.sanitize(src, { USE_PROFILES: { svg: true, svgFilters: true } });
      pre.after(fig);
    } else if (lang === "python" && /^\s*#\s*figure/i.test(src)) {
      const b = document.createElement("button"); b.className = "figure-btn"; b.textContent = "Run figure";
      const out = document.createElement("div"); out.className = "figure-out";
      b.onclick = () => runFigure(src, out, b);
      pre.after(b, out);
    }
  });
  decorateEvidence(div);
  return div;
}

// Keyed render: a turn is rebuilt only when its data (or whether it is the
// last turn / the app is busy) changes. Old turns keep their DOM, so markdown,
// maths, opened transcripts and drawn figures are not redone on every update.
const turnCache = new Map(); // id -> { sig, node }
function render() {
  const th = $("thread");
  $("empty").classList.toggle("hidden", S.conv.turns.length > 0);
  const last = S.conv.turns.at(-1);
  const keep = new Set();
  let prev = $("empty");
  let grew = false;
  for (const t of S.conv.turns) {
    const sig = JSON.stringify(t) + (t === last) + S.busy;
    let c = turnCache.get(t.id);
    if (!c || c.sig !== sig) {
      const node = renderTurn(t);
      if (c) { node.style.animation = "none"; c.node.replaceWith(node); } else grew = true;
      c = { sig, node }; turnCache.set(t.id, c);
    }
    if (c.node.previousSibling !== prev) prev.after(c.node);
    prev = c.node; keep.add(t.id);
  }
  for (const [id, c] of turnCache) if (!keep.has(id)) { c.node.remove(); turnCache.delete(id); }
  if (grew || S.busy) th.scrollTop = th.scrollHeight;
}

function renderTurn(t) {
  const el = document.createElement("section"); el.className = "turn";
  const ex = S.profile.experts.find((e) => e.id === t.expert);
  const modeName = { claude: "Claude", gpt: "ChatGPT", both: "Both", debate: "Debate", research: "Research", image: "Image" }[t.mode];
  el.innerHTML = `<div class="user-msg"><div class="meta">You · ${modeName}${ex ? " · " + esc(ex.name) : ""}</div>${t.target ? `<div class="quote">\u201c${esc(t.target.text.length > 220 ? t.target.text.slice(0, 218) + "\u2026" : t.target.text)}\u201d</div>` : ""}${esc(t.user)}</div>`;
  (t.images || []).forEach((d) => { const i = new Image(); i.src = d; i.style.maxHeight = "120px"; el.querySelector(".user-msg").appendChild(i); });

  if (t.mode === "debate") {
    const d = t.debate || {};
    const card = document.createElement("div"); card.className = "card debate" + (t.kept != null ? " is-kept" : "");
    if (!d.final) {
      const lv = d.live || {}, words = (n) => n ? `${Math.round(n / 6)} words` : "";
      const prog = d.stage && (lv.claude || lv.gpt) ? `<div class="debate-live"><span class="dot-c"></span>Claude ${words(lv.claude) || "thinking"}<span class="dot-g"></span>ChatGPT ${words(lv.gpt) || "thinking"}</div>` : "";
      card.innerHTML = `<div class="card-head"><b>Debate</b><span class="usage">${usageLabel(turnUsage(t))}</span></div><div class="thinking">${esc(d.stage || "Stopped")}... the answers stay hidden until the debate ends.</div>${prog}`;
    } else {
      const who = d.judge === "gpt" ? "ChatGPT" : "Claude";
      card.innerHTML = `<div class="card-head"><b>Agreed answer</b><span>${d.agreedAt ? "consensus in round " + d.agreedAt : "rounds finished"} · written by ${who}</span></div><div class="usage-line">${usageLabel(turnUsage(t))}</div>`;
      const body = document.createElement("div"); body.className = "card-body";
      body.appendChild(md(t.kept ?? d.final)); card.appendChild(body);
      card.appendChild(actions(t, t.kept ?? d.final, "debate"));
    }
    if (d.transcript?.length) {
      const det = document.createElement("details"); det.className = "transcript";
      det.innerHTML = `<summary>Show debate transcript (${d.transcript.length} entries)</summary>`;
      d.transcript.forEach((x) => { const it = document.createElement("div"); it.className = "tr-item " + x.side;
        it.innerHTML = `<b>${x.side === "claude" ? "Claude" : "ChatGPT"}</b> · ${esc(x.label)}`; it.appendChild(md(x.text)); det.appendChild(it); });
      card.appendChild(det);
    }
    el.appendChild(card); return el;
  }

  const sides = ["claude", "gpt"].filter((s) => t[s]);
  const pair = document.createElement("div"); pair.className = sides.length > 1 ? "pair" : "";
  for (const s of sides) {
    const r = t[s]; const name = s === "claude" ? "Claude" : "ChatGPT";
    const isKept = t.kept != null && t.keptFrom === s;
    const card = document.createElement("div"); card.className = "card " + s + (isKept ? " is-kept" : "");
    card.innerHTML = `<div class="card-head"><b>${name}</b><span class="usage">${r.streaming ? "writing\u2026" : usageLabel(t.usage?.[s])}</span><span>${isKept ? (t.edited ? "kept, edited" : "kept") : ""}</span></div>`;
    const body = document.createElement("div"); body.className = "card-body";
    if (r.status) body.innerHTML = `<div class="thinking">${esc(r.status)}...</div>`;
    else if (r.error) body.innerHTML = `<div class="err">${esc(r.error)}</div>`;
    else if (r.note) body.innerHTML = `<div class="muted">${esc(r.note)}</div>`;
    else {
      if (r.image) { const i = new Image(); i.src = r.image; body.appendChild(i);
        const a = document.createElement("a"); a.href = r.image; a.download = "image.png"; a.textContent = "Download image"; body.appendChild(a); }
      body.appendChild(md(isKept ? t.kept : r.text));
    }
    if (r.streaming) body.classList.add("streaming");
    if (t.figure && r.text && !r.streaming) body.prepend(figureBlock(t, s));
    card.appendChild(body);
    if (r.text != null && !r.image && !r.streaming) card.appendChild(actions(t, isKept ? t.kept : r.text, s));
    pair.appendChild(card);
  }
  el.appendChild(pair);
  if (t.kept != null && t.keptFrom === "merged") {
    const card = document.createElement("div"); card.className = "card is-kept";
    card.innerHTML = `<div class="card-head"><b>Kept answer (edited)</b></div>`;
    const body = document.createElement("div"); body.className = "card-body"; body.appendChild(md(t.kept)); card.appendChild(body);
    card.appendChild(actions(t, t.kept, "merged")); el.appendChild(card);
  }
  return el;
}

function actions(t, text, from) {
  const a = document.createElement("div"); a.className = "card-actions";
  const isLast = t === S.conv.turns.at(-1);
  const kept = t.kept != null && t.keptFrom === from;
  const mk = (label, fn, cls = "ghost") => { const b = document.createElement("button"); b.className = cls; b.textContent = label; b.onclick = fn; a.appendChild(b); };
  const latex = extractLatex(text || "");
  const canApply = S.doc && latex && !S.busy && (t.target || /\\begin\{document\}/.test(latex));
  if (canApply && t.applied !== from) mk(t.target ? "Apply to selection" : "Replace manuscript", () => applyAnswer(t, from, text), "primary");
  if (t.applied === from) mk("Applied", () => {}, "ghost applied");
  if (t.create && !S.busy) mk(t.create.kind === "pptx" ? "Build PowerPoint" : "Build Word file", () => { if (t.kept == null) { t.kept = text; t.keptFrom = from; saveConv(); render(); } buildFromAnswer(t, text); }, "primary");
  if (!kept && isLast && !S.busy) mk("Keep", () => keep(t, from, text), canApply || t.create ? "ghost" : "primary");
  if (isLast && !S.busy) mk(kept ? "Edit" : "Edit and keep", () => editKeep(t, from, text));
  mk("Copy", () => navigator.clipboard.writeText(text));
  if (kept) mk("Write to repo", () => writeToRepo(text));
  if (!S.doc && latex && looksLikeManuscript(latex)) mk("Open in editor", () => {
    const tp = defaultTpl("latex"), merged = tp && mergeIntoTemplate(tp, latex);
    const d = newDoc(merged || latex); if (merged) d.templateId = tp.id;
    openDoc(d.id); if (merged) status(`Opened with your "${tp.name}" LaTeX template. Undo in the editor removes it.`);
  });
  return a;
}
function keep(t, from, text) { t.kept = text; t.keptFrom = from; t.edited = false; saveConv(); render(); status("Kept. Both models will see this answer as the shared history."); }
function editKeep(t, from, text) {
  modal(`<h3>Edit before keeping</h3><p class="muted small">Your edited version becomes the shared history for both models.</p>
    <textarea id="edText"></textarea><div class="row"><button id="edOk" class="primary">Keep this version</button><button id="edCancel" class="ghost">Cancel</button></div>`);
  $("edText").value = text;
  $("edCancel").onclick = closeModal;
  $("edOk").onclick = () => { t.kept = $("edText").value; t.keptFrom = t.mode === "debate" ? "debate" : (t.mode === "both" || t.mode === "research" ? "merged" : from); t.edited = true; closeModal(); saveConv(); render(); };
}

// ---------------- figures (Python in the browser) ----------------
let pyReady;
async function runFigure(code, out, btn) {
  btn.disabled = true; out.innerHTML = `<span class="muted">Loading Python (first time takes about 20 seconds)...</span>`;
  try {
    pyReady ||= (async () => {
      await new Promise((res, rej) => { const s = document.createElement("script"); s.src = "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js"; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
      const py = await loadPyodide(); await py.loadPackage(["matplotlib", "numpy"]); return py;
    })();
    const py = await pyReady;
    py.globals.set("USER_CODE", code);
    const b64 = await py.runPythonAsync(`
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt, io, base64
plt.close("all")
exec(USER_CODE, {})
buf = io.BytesIO(); plt.gcf().savefig(buf, format="png", dpi=200, bbox_inches="tight")
base64.b64encode(buf.getvalue()).decode()`);
    const src = "data:image/png;base64," + b64;
    out.innerHTML = `<img src="${src}" alt="figure"><br><a href="${src}" download="figure.png">Download PNG</a>`;
  } catch (e) { out.innerHTML = `<span class="err">${esc(e.message)}</span>`; }
  btn.disabled = false;
}

// ---------------- GitHub actions ----------------
function writeToRepo(text) {
  const blocks = [...text.matchAll(/```[\w-]*\n([\s\S]*?)```/g)].map((m) => m[1]);
  modal(`<h3>Write to GitHub</h3>
    <p class="muted small">Creates a new branch from your main branch, writes the file and opens a pull request. Your main branch (and Overleaf) stays unchanged until you merge.</p>
    <label>File path in repo<input id="wrPath" placeholder="sections/introduction.tex"></label>
    <label><input type="checkbox" id="wrBlock" ${blocks.length ? "checked" : "disabled"} style="width:auto"> Use only the first code block (${blocks.length} found)</label>
    <label>Pull request title<input id="wrTitle" value="Revision from Academic Debate"></label>
    <div class="row"><button id="wrOk" class="primary">Create branch and pull request</button><button id="wrCancel" class="ghost">Cancel</button></div><div id="wrMsg" class="small"></div>`);
  $("wrCancel").onclick = closeModal;
  $("wrOk").onclick = async () => {
    const path = $("wrPath").value.trim(); if (!path) return;
    const content = $("wrBlock").checked ? blocks[0] : text;
    const branch = "academic-debate-" + new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    $("wrMsg").textContent = "Working...";
    try {
      await ensureBranch(branch);
      await putFile(path, content, branch, `Update ${path} (Academic Debate)`);
      const pr = await gh("/pulls", { method: "POST", body: JSON.stringify({ title: $("wrTitle").value, head: branch, base: cfg("ghBranch") || "master",
        body: "Written from Academic Debate. Check the diff, merge, then pull into Overleaf." }) });
      $("wrMsg").innerHTML = `Done: <a href="${pr.html_url}" target="_blank" rel="noopener">open the pull request</a>`;
    } catch (e) { $("wrMsg").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
  };
}

async function saveConversation() {
  const branch = cfg("ghSaveBranch") || "ai-workspace";
  status("Saving conversation to GitHub...");
  try {
    await ensureBranch(branch);
    const mdOut = [`# Conversation ${S.conv.id}`, ""];
    for (const t of S.conv.turns) {
      mdOut.push(`## You (${t.mode})`, "", t.user, "");
      if (t.claude?.text) mdOut.push("### Claude", "", t.claude.text, "");
      if (t.gpt?.text) mdOut.push("### ChatGPT", "", t.gpt.text, "");
      if (t.debate?.transcript) t.debate.transcript.forEach((x) => mdOut.push(`### ${x.side === "claude" ? "Claude" : "ChatGPT"}, ${x.label}`, "", x.text, ""));
      if (t.kept != null) mdOut.push("### Kept answer", "", t.kept, "");
    }
    mdOut.push("## Shared sources", "", ...S.profile.sources.map((s) => `- [S${s.n}] ${s.title} ${s.url}`));
    const slim = { ...S.conv, turns: S.conv.turns.map((t) => ({ ...t, images: [], gpt: t.gpt?.image ? { ...t.gpt, image: "(image not saved)" } : t.gpt })) };
    await putFile(`profiles/${S.profile.slug}/conversations/${S.conv.id}.md`, mdOut.join("\n"), branch, `Save conversation ${S.conv.id}`);
    await putFile(`profiles/${S.profile.slug}/conversations/${S.conv.id}.json`, JSON.stringify(slim, null, 1), branch, `Save conversation data ${S.conv.id}`);
    status(`Saved to conversations/${S.conv.id}.md on branch ${branch}.`);
  } catch (e) { status(e.message, true); }
}

// ---------------- sources / experts UI ----------------
function renderSources() {
  const srcs = S.profile.sources;
  const locked = srcs.filter((x) => x.access === "abstract" || x.access === "none").length;
  $("srcCount").textContent = srcs.filter((x) => x.on && x.text).length;
  $("srcCount").classList.toggle("warn", locked > 0);
  $("btnSources").title = locked ? `${locked} source${locked > 1 ? "s" : ""} without full access` : "";
  const who = { claude: "Claude", gpt: "ChatGPT", link: "link", you: "upload", repo: "repo" };
  const size = (t) => t.length < 1000 ? t.length + " characters" : Math.round(t.length / 1000) + "k characters";
  const q = ($("libSearch")?.value || "").toLowerCase();
  const shown = srcs.filter((x) => !q || `${x.title} ${x.url || ""} ${x.meta?.authors || ""} ${x.meta?.year || ""}`.toLowerCase().includes(q));
  const learnChip = (x) => !x.text ? "" : x.learn?.failed >= 3 ? `<span class="acc acc-none" title="${esc(x.learn.err || "")}">Learning failed</span>`
    : x.learn?.digested ? `<span class="acc acc-ok">Learned</span>` : x.learn?.indexed ? `<span class="acc acc-full">Searchable</span>` : `<span class="acc acc-full">Waiting</span>`;
  const more = shown.length > 200 ? `<div class="li"><div class="li-meta">Showing 200 of ${shown.length}. Search to narrow down.</div></div>` : "";
  $("srcList").innerHTML = shown.slice(0, 200).map((x) => {
    const badge = x.status === "reading" ? `<span class="acc acc-read">Reading\u2026</span>`
      : x.access === "abstract" ? `<span class="acc acc-part">No full access</span>`
      : x.access === "none" ? `<span class="acc acc-none">Couldn't read</span>`
      : learnChip(x) + refChip(x);
    const help = x.access === "abstract" || x.access === "none"
      ? `<div class="acc-help">Open it with your university login, download the PDF, then attach it here.</div>` : "";
    return `<div class="li${x.on ? "" : " off"}"><input type="checkbox" data-on="${x.id}" ${x.on ? "checked" : ""} aria-label="Use this source">
      <div class="li-main"><div class="li-title"><span class="n">S${x.n}</span>${esc(x.ref?.title || x.title)} ${badge}</div>
        ${citeMap(S.profile).has(x.id) || sourceDoi(x) ? `<div class="li-sub">${esc(citeMap(S.profile).has(x.id) ? citeLabel(x) : "")}${sourceDoi(x) ? `${citeMap(S.profile).has(x.id) ? " \u00b7 " : ""}<a href="https://doi.org/${escA(sourceDoi(x))}" target="_blank" rel="noopener">${esc(sourceDoi(x))}</a>` : ""}</div>` : ""}
        ${x.dupOf ? (() => { const t = S.profile.sources.find((y) => y.id === x.dupOf); return `<div class="acc-help">This looks like the same paper as ${t ? esc(citeLabel(t)) + " (S" + t.n + ")" : "another document"}${t && sourceDoi(t) && sourceDoi(t) !== sourceDoi(x) ? ", with a different DOI (a preprint and its published version?)" : ""}. It is not read until you decide. <button class="link-btn" data-dupkeep="${x.id}">Keep both</button> <button class="link-btn" data-dupdrop="${x.id}">Remove this copy</button></div>`; })() : ""}
        ${x.meta?.authors || x.meta?.year ? `<div class="li-sub">${esc([x.meta.authors, x.meta.year, x.meta.venue].filter(Boolean).join(" \u00b7 ").slice(0, 160))}</div>` : ""}
        ${x.url ? `<div class="li-sub">${esc(x.url)}</div>` : ""}
        ${x.learn?.findings != null ? `<div class="li-meta">${x.learn.findings} checked claim${x.learn.findings === 1 ? "" : "s"}${x.learn.disputed ? `, ${x.learn.disputed} disputed by the reviewer` : ""}${x.learn.added ? `, ${x.learn.added} added by the reviewer` : ""}${x.learn.dropped ? `, ${x.learn.dropped} dropped (quote not found)` : ""}</div>` : ""}
        <div class="li-meta">${esc(x.by.map((b) => who[b] || b).join(", "))}${x.attached ? " \u00b7 " + esc(x.attached) : ""} \u00b7 ${x.text ? size(x.text) : esc(x.status && x.status !== "reading" ? x.status : "not read")}</div>${help}
        <div class="li-actions">${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">Open</a>` : ""}<button data-attach="${x.id}">${x.attached ? "Replace PDF" : "Attach PDF"}</button>${!x.text && x.url && x.status !== "reading" ? `<button data-read="${x.id}">Read again</button>` : ""}<button class="del" data-del="${x.id}">Remove</button></div>
      </div></div>`;
  }).join("") + more;
  renderLearn();
}
// re-check every answer (used after a source's text changes)
function rerenderAll() { turnCache.forEach((c) => c.node.remove()); turnCache.clear(); render(); }
function accessNote() {
  const n = S.profile.sources.filter((x) => x.on && (x.access === "abstract" || x.access === "none")).length;
  return n ? ` ${n} source${n > 1 ? "s have" : " has"} no full access: open the Library to download and attach ${n > 1 ? "them" : "it"}.` : "";
}
async function attachToSource(id, file) {
  const x = S.profile.sources.find((y) => y.id === id); if (!x || !file) return;
  x.status = "reading"; renderSources();
  try {
    x.text = /\.pdf$/i.test(file.name) ? await pdfText(await file.arrayBuffer()) : await file.text();
    x.access = "full"; x.attached = file.name; x.status = ""; x.on = true; textChanged(x); kickLearning();
    status(`S${x.n} now uses the full text of ${file.name}.`);
  } catch (e) { x.status = "failed: " + e.message; }
  saveConv(); renderSources(); rerenderAll();
}
function renderExperts() {
  const cur = $("expertPick").value;
  $("expertPick").innerHTML = `<option value="">No expert</option>` + S.profile.experts.map((e) => `<option value="${e.id}">${esc(e.name)}</option>`).join("");
  $("expertPick").value = S.profile.experts.some((e) => e.id === cur) ? cur : "";
  $("exList").innerHTML = S.profile.experts.map((e) => `<div class="li"><div class="li-main"><div class="li-title">${esc(e.name)}</div>
    <div class="li-meta">${esc(e.text.replace(/\s+/g, " ").slice(0, 120))}...</div></div>
    <div class="li-btns"><button class="del" data-exdel="${e.id}">Remove</button></div></div>`).join("");
}

// ---------------- misc UI ----------------
function status(msg, err) { const s = $("status"); s.textContent = msg; s.className = "status" + (err ? " err" : ""); }
function setBusy(b) {
  S.busy = b; S.abort = b ? new AbortController() : null;
  ["btnSend", "btnDebate", "btnResearch", "btnImage"].forEach((id) => ($(id).disabled = b));
  $("btnStop").classList.toggle("hidden", !b);
  if (!b) renderToggles();
}
function renderToggles() {
  for (const [s, id] of [["claude", "tgClaude"], ["gpt", "tgGpt"]]) {
    $(id).classList.toggle("on", S.on[s]); $(id).setAttribute("aria-pressed", S.on[s]);
  }
  const both = S.on.claude && S.on.gpt;
  $("btnDebate").disabled = !both || S.busy;
  $("btnDebate").title = both ? "Both answer, then debate for the set number of rounds and give one agreed answer" : "Turn on both models to debate";
  $("btnImage").disabled = !S.on.gpt || S.busy;
  const names = activeSides().map((s) => (s === "claude" ? "Claude" : "ChatGPT")).join(" and ");
  $("input").placeholder = names ? `Message ${names}` : "Turn on at least one model";
}
function modal(html) { $("modalBody").innerHTML = html; $("modal").classList.remove("hidden"); }
function closeModal() { $("modal").classList.add("hidden"); }
function readSettings() { SETTING_IDS.forEach((id) => (S.settings[id] = $(id).value)); store.set("dr.settings", S.settings); }
function renderAttach() { $("attachList").innerHTML = S.pending.map((a) => `<span>${esc(a.name)}</span>`).join(""); }
const SHEETS = ["settings", "sources", "experts", "manuscripts", "profiles", "templates", "skills"];
function openDrawer(id) {
  const opening = !$(id).classList.contains("open");
  SHEETS.forEach((d) => $(d).classList.toggle("open", opening && d === id));
  $("scrim").classList.toggle("open", opening);
}
function closeSheets() { SHEETS.forEach((d) => $(d).classList.remove("open")); $("scrim").classList.remove("open"); }
function autoGrow() { const i = $("input"); i.style.height = "auto"; i.style.height = Math.min(i.scrollHeight, innerHeight * 0.4) + "px"; }

async function onFiles(files) {
  for (const f of files) {
    if (f.type.startsWith("image/")) {
      const data = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
      S.pending.push({ kind: "image", name: f.name, data });
    } else {
      status(`Reading ${f.name}...`);
      const text = /\.pdf$/i.test(f.name) ? await pdfText(await f.arrayBuffer()) : await f.text();
      const r = admitDocument(S.profile, { title: f.name.replace(/\.[a-z0-9]+$/i, ""), text, by: "you", attached: f.name, fileKey: f.name + ":" + f.size });
      status(r.action === "skipped" ? `${f.name} is already in the library as ${citeLabel(r.s)} (S${r.s.n}).` : r.action === "upgraded" ? `${f.name} completed ${citeLabel(r.s)}, which was held as an abstract only. It is now read in full.` : `${f.name} added to shared sources.`);
      saveProfiles(); renderSources(); kickLearning();
    }
  }
  renderAttach();
}

// ---------------- wiring ----------------
function init() {
  SETTING_IDS.forEach((id) => {
    const el = $(id);
    if (S.settings[id] != null && S.settings[id] !== "") {
      if (el.tagName === "SELECT" && ![...el.options].some((o) => o.value === S.settings[id]))
        el.insertAdjacentHTML("afterbegin", `<option>${esc(S.settings[id])}</option>`);
      el.value = S.settings[id];
    }
    el.addEventListener("change", readSettings);
  });
  readSettings();
  // a key saved without a model (the list was never loaded): load it now
  if (!HEADLESS && ((cfg("anthKey") && !cfg("claudeModel")) || (cfg("oaiKey") && !cfg("gptModel")))) loadModels();
  const flip = (s) => { if (S.busy) return; S.on[s] = !S.on[s]; store.set("dr.on", S.on); renderToggles(); };
  $("tgClaude").onclick = () => flip("claude");
  $("tgGpt").onclick = () => flip("gpt");
  renderToggles();
  $("btnSend").onclick = () => send("chat");
  $("btnDebate").onclick = () => send("debate");
  $("btnResearch").onclick = () => send("research");
  $("btnImage").onclick = () => send("image");
  $("btnStop").onclick = () => S.abort?.abort();
  $("input").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send("chat"); });
  $("btnSettings").onclick = () => { openDrawer("settings"); renderUsage(); };
  // phones: the nav keeps Library; everything else moves into this menu
  $("btnMore").onclick = () => {
    const items = [["btnFigure", "Figure from data"], ["btnDocs", "Manuscripts"], ["btnSkills", "Skills"], ["btnExperts", "Experts"], ["btnTemplates", "Templates"], ["btnNew", S.doc ? "Clear this chat" : "New chat"], ["btnSettings", "Settings"]];
    modal(`<div class="menu">${items.map(([id, label]) => `<button data-go="${id}">${label}</button>`).join("")}</div>`);
    $("modalBody").querySelectorAll("[data-go]").forEach((b) => (b.onclick = () => { closeModal(); $(b.dataset.go).click(); }));
  };
  $("btnSources").onclick = () => openDrawer("sources");
  $("btnExperts").onclick = () => openDrawer("experts");
  document.querySelectorAll(".sheet .close").forEach((b) => (b.onclick = closeSheets));
  $("scrim").onclick = closeSheets;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { if (!$("modal").classList.contains("hidden")) closeModal(); else if (document.querySelector(".sheet.open")) closeSheets(); else if (S.target) clearTarget(); } });
  $("input").addEventListener("input", autoGrow);
  $("modal").addEventListener("click", (e) => { if (e.target.id === "modal") closeModal(); });
  $("btnLoadModels").onclick = () => { readSettings(); loadModels(); };
  // a pasted key loads its model list straight away
  for (const id of ["anthKey", "oaiKey"]) for (const ev of ["change", "paste"]) $(id).addEventListener(ev, () => setTimeout(() => { readSettings(); if ($(id).value.trim()) loadModels(); }, 50));
  $("btnTestGh").onclick = async () => { readSettings(); try { const r = await gh(""); $("settingsMsg").textContent = `Connected to ${r.full_name} (default branch: ${r.default_branch}).`; }
    catch (e) { $("settingsMsg").textContent = e.message; } };
  $("btnNew").onclick = () => { if (S.busy) return; if (!confirm(S.doc ? "Clear this manuscript's chat? The manuscript itself is not changed." : "Start a new conversation? Save the current one to GitHub first if you want to keep it.")) return;
    S.conv = newConv(); if (S.doc) S.doc.conv = S.conv; else S.profile.conv = S.conv; saveConv(); render(); renderSources(); };
  $("fileInput").onchange = (e) => { onFiles([...e.target.files]); e.target.value = ""; };
  $("srcFiles").onchange = (e) => { onFiles([...e.target.files].filter((f) => !f.type.startsWith("image/"))); e.target.value = ""; };
  $("srcAttachOne").onchange = (e) => { attachToSource(e.target.dataset.target, e.target.files[0]); e.target.value = ""; };
  $("thread").addEventListener("click", (e) => { const ev = e.target.closest(".ev[data-s]"); if (ev) showEvidence(ev.dataset.s, ev.dataset.q ? decodeURIComponent(ev.dataset.q) : ""); });
  $("btnRepoFile").onclick = async () => {
    const p = prompt("Path of the file in your repository (for example main.tex or refs/paper.pdf):"); if (!p) return;
    status(`Reading ${p} from GitHub...`);
    try { addSource({ title: p, url: "", text: await readRepoFile(p), by: "repo" }); status(`${p} added to shared sources.`); }
    catch (e) { status(e.message, true); }
  };
  $("btnAddUrl").onclick = () => { const u = $("srcUrl").value.trim(); if (!u) return; $("srcUrl").value = ""; fetchIntoSource(addSource({ url: u, by: "link" })); };
  $("srcList").addEventListener("click", (e) => {
    const d = e.target.dataset;
    if (d.dupkeep) { resolveDuplicate(d.dupkeep, "both"); return; }
    if (d.dupdrop) { resolveDuplicate(d.dupdrop, "drop"); return; }
    if (d.del) { const gone = S.profile.sources.find((s) => s.id === d.del); if (gone) { forgetSource(gone); tomb(S.profile, gone.id); } S.profile.sources = S.profile.sources.filter((s) => s.id !== d.del); renderLearn(); }
    if (d.on) { const s = S.profile.sources.find((x) => x.id === d.on); s.on = e.target.checked; KB.dirty = true; }
    if (d.read) { fetchIntoSource(S.profile.sources.find((x) => x.id === d.read)); }
    if (d.attach) { $("srcAttachOne").dataset.target = d.attach; $("srcAttachOne").click(); return; }
    saveConv(); renderSources();
  });
  $("btnExAdd").onclick = () => { const n = $("exName").value.trim(), tx = $("exText").value.trim(); if (!n || !tx) return;
    S.profile.experts.push({ id: uid(), name: n, text: tx }); saveProfiles(); $("exName").value = $("exText").value = ""; renderExperts(); };
  $("btnExRepo").onclick = async () => { const p = $("exPath").value.trim(); if (!p) return;
    try { $("exText").value = await readRepoFile(p); if (!$("exName").value) $("exName").value = p.split("/").slice(-2, -1)[0] || p; } catch (e) { alert(e.message); } };
  $("exList").addEventListener("click", (e) => { const id = e.target.dataset.exdel; if (!id) return;
    S.profile.experts = S.profile.experts.filter((x) => x.id !== id); tomb(S.profile, id); saveProfiles(); renderExperts(); });
  // turns left mid-run after a reload are marked stopped
  S.conv.turns.forEach((t) => { ["claude", "gpt"].forEach((s) => { if (t[s]?.status) t[s] = { error: "Interrupted." }; });
    if (t.debate && !t.debate.final) t.debate.stage = "Interrupted"; });
  renderExperts(); renderSources(); render();
  initProfiles();
  initTemplates();
  initLearning();
  initSkills();
  initTrack();
  initFactCheck();
  initWatch();
  initTables();
  initVoice();
  initSetup();
  $("edReview").onclick = () => { flushEdits(); openReviews(); };
  if (ghReady() && !HEADLESS) setTimeout(async () => { if (!(await adoptRemoteProfiles())) syncProfile(S.profile); }, 1500);
  initEditor();
  const ro = new ResizeObserver(() => document.documentElement.style.setProperty("--composer-h", document.querySelector(".composer").offsetHeight + "px"));
  ro.observe(document.querySelector(".composer"));
  if (!cfg("anthKey") && !cfg("oaiKey") && !HEADLESS) openDrawer("settings");
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
}
loadProfiles().then(init);
