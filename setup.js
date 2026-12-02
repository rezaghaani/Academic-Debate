// Check setup: tests every key and connection in a few seconds and says what to fix.
// Each check costs at most a few tokens. Results are shown in Settings.

const CHECKS = [
  { id: "claude", name: "Claude", run: checkClaude },
  { id: "gpt", name: "ChatGPT", run: checkGpt },
  { id: "emb", name: "Search index (embeddings)", run: checkEmbeddings },
  { id: "gh", name: "GitHub repository", run: checkGitHub },
  { id: "data", name: "Sync to every device", run: checkDataBranch },
  { id: "cr", name: "Crossref (references, retractions)", run: checkCrossref },
  { id: "oa", name: "OpenAlex (literature watch)", run: checkOpenAlex },
];
const SKIP = (why) => ({ state: "skip", text: why });
const OK = (text) => ({ state: "ok", text });
const BAD = (text, fix) => ({ state: "bad", text, fix });

async function checkClaude() {
  if (!cfg("anthKey")) return SKIP("No Anthropic key. Claude is off until you add one.");
  const headers = { "x-api-key": cfg("anthKey"), "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" };
  const r = await fetch("https://api.anthropic.com/v1/models?limit=100", { headers });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) return BAD("The Anthropic key was refused.", "Copy the key again from console.anthropic.com (API keys). It starts with sk-ant-.");
  if (!r.ok) return BAD("Anthropic: " + (d.error?.message || r.status), r.status === 403 ? "The key's workspace may not allow this. Check the key's workspace in the Anthropic console." : "");
  const ids = (d.data || []).map((m) => m.id), model = cfg("claudeModel");
  if (!model) return BAD("No Claude model is picked.", "Press Load model lists, then choose a model.");
  if (ids.length && !ids.includes(model)) return BAD(`${model} is not available to this key.`, "Press Load model lists and choose one from the list.");
  const before = JSON.stringify(QUIRKS[model] || {});
  try { await claudeCall({ system: "Reply with the single word OK.", messages: [{ role: "user", content: "Check" }], maxTokens: 300, tag: { purpose: "check" } }); }
  catch (e) { return BAD(e.message, /credit|billing|balance/i.test(e.message) ? "Add credit under Billing in the Anthropic console." : /rate/i.test(e.message) ? "Rate limited. Try again in a minute." : ""); }
  const q = QUIRKS[model] || {};
  return OK(`${model} answers.` + (JSON.stringify(q) !== before && q.noEffort ? " It does not accept the effort setting, so the app now leaves it out for this model." : ""));
}

async function checkGpt() {
  if (!cfg("oaiKey")) return SKIP("No OpenAI key. ChatGPT, images, voice notes and semantic search are off.");
  const model = cfg("gptModel");
  if (!model) return BAD("No ChatGPT model is picked.", "Press Load model lists, then choose a model.");
  let streamed = false;
  try { await gptCall({ system: "Reply with the single word OK.", input: [{ role: "user", content: "Check" }], tag: { purpose: "check" }, onText: () => { streamed = true; } }); }
  catch (e) {
    const m = e.message;
    if (/incorrect api key|invalid_api_key|401/i.test(m)) return BAD("The OpenAI key was refused.", "Copy the key again from platform.openai.com (API keys). It starts with sk-.");
    if (/quota|billing/i.test(m)) return BAD(m, "Add credit under Billing on platform.openai.com.");
    if (/does not exist|not found|access/i.test(m)) return BAD(m, "Press Load model lists and choose a model your account can use.");
    return BAD(m, "");
  }
  const q = QUIRKS[model] || {}, notes = [];
  if (q.noStream) notes.push("Answers arrive in one piece because OpenAI streams this model only for verified organisations (platform.openai.com, Settings, Organization, Verify). Everything else works.");
  if (q.noEffort) notes.push("This model does not take the effort setting, so the app leaves it out.");
  return OK(`${model} answers.` + (notes.length ? " " + notes.join(" ") : ""));
}

async function checkEmbeddings() {
  if (!cfg("oaiKey")) return SKIP("Needs the OpenAI key. Without it the library uses keyword search only, which still works.");
  try { const v = await embed(["check"]); return v[0]?.length === EMB_DIM ? OK("Semantic search works.") : BAD("Unexpected embedding size.", ""); }
  catch (e) { return BAD(e.message, "The library falls back to keyword search until this works."); }
}

async function checkGitHub() {
  if (!cfg("ghToken") || !cfg("ghRepo")) return SKIP("No GitHub token or repository. Manuscripts, sync between devices and skills from GitHub are off.");
  if (!/^[\w.-]+\/[\w.-]+$/.test(cfg("ghRepo"))) return BAD(`"${cfg("ghRepo")}" is not in the form owner/name.`, "Write the repository as username/paper, without https://github.com/.");
  let repo;
  try { repo = await gh(""); }
  catch (e) {
    if (e.status === 401) return BAD("The GitHub token was refused or has expired.", "Make a new fine-grained token at github.com, Settings, Developer settings, with Contents and Pull requests set to Read and write.");
    if (e.status === 404) return BAD(`${cfg("ghRepo")} was not found with this token.`, "Check the spelling, and that the token's Repository access includes this repository.");
    return BAD(e.message, "");
  }
  const main = cfg("ghBranch") || "master";
  try { await gh(`/git/ref/heads/${encodeURIComponent(main)}`); }
  catch { return BAD(`The main branch "${main}" does not exist.`, `This repository's default branch is "${repo.default_branch}". Put that in Main branch.`); }
  return OK(`Connected to ${repo.full_name}.`);
}

async function checkDataBranch() {
  if (!ghReady()) return SKIP("Needs GitHub.");
  const br = cfg("ghDataBranch") || "academic-debate-data";
  try {
    await ensureBranch(br);
    await commitFiles(br, [{ path: "check.txt", content: "Last setup check: " + new Date().toISOString() + "\n" }], "Setup check (Academic Debate)");
    return OK(`Can write to ${br}. Profiles, the library and skills sync through it.`);
  } catch (e) {
    if (e.status === 403 || /not accessible|permission|403/i.test(e.message)) return BAD("The token can read but not write.", "Edit the token on GitHub and set Contents to Read and write (and Pull requests to Read and write for manuscripts).");
    return BAD(e.message, "");
  }
}

async function checkCrossref() {
  try {
    const r = await fetch("https://api.crossref.org/works?rows=1&select=DOI&mailto=academic-debate@example.org");
    return r.ok ? OK("Reachable.") : BAD("Crossref answered " + r.status + ".", "Usually temporary. Reference checks retry next time.");
  } catch { return BAD("Could not reach Crossref.", "Check the internet connection, or a firewall blocking api.crossref.org."); }
}

async function checkOpenAlex() {
  const key = cfg("oaKey");
  try {
    const r = await fetch(`${OA}/works?per-page=1&select=id${key ? "&api_key=" + encodeURIComponent(key) : ""}`);
    if (r.ok) return OK(key ? "Reachable with your key." : "Reachable without a key (a key raises the daily limit; free at openalex.org).");
    if (r.status === 401 || r.status === 403) return BAD("OpenAlex refused the key.", "Check the key at openalex.org, or clear the field to use it without a key.");
    if (r.status === 429) return BAD("Today's free OpenAlex limit is used up.", "The watch falls back to Crossref until tomorrow.");
    return BAD("OpenAlex answered " + r.status + ".", "The watch falls back to Crossref.");
  } catch { return BAD("Could not reach OpenAlex.", "The watch falls back to Crossref."); }
}

async function runSetupCheck() {
  readSettings();
  // forget remembered API quirks so a fixed account (say, a newly verified organisation) is noticed
  for (const k of Object.keys(QUIRKS)) delete QUIRKS[k];
  try { localStorage.removeItem("dr.quirks"); } catch {}
  const box = $("checkBox"), btn = $("btnCheck");
  box.hidden = false; btn.disabled = true;
  box.innerHTML = CHECKS.map((c) => `<div class="check-row" id="ck-${c.id}"><span class="ck-dot run"></span><div><b>${esc(c.name)}</b><span class="ck-text">Checking...</span></div></div>`).join("");
  // independent checks run together; the data branch waits for the repository check
  const res = {};
  const one = async (c) => {
    let out;
    try { out = await c.run(); } catch (e) { out = BAD(e.message, ""); }
    res[c.id] = out;
    const row = $("ck-" + c.id);
    row.querySelector(".ck-dot").className = "ck-dot " + out.state;
    row.querySelector(".ck-text").innerHTML = esc(out.text) + (out.fix ? `<span class="ck-fix">${esc(out.fix)}</span>` : "");
  };
  const ghFirst = one(CHECKS.find((c) => c.id === "gh")).then(() => res.gh.state === "ok" ? one(CHECKS.find((c) => c.id === "data")) : one({ id: "data", run: async () => SKIP("Needs a working GitHub connection.") }));
  await Promise.all([...CHECKS.filter((c) => c.id !== "gh" && c.id !== "data").map(one), ghFirst]);
  const bad = Object.values(res).filter((r) => r.state === "bad").length;
  $("settingsMsg").textContent = bad ? `${bad} thing${bad > 1 ? "s" : ""} to fix.` : "Everything that is set up works.";
  btn.disabled = false;
}

function initSetup() { $("btnCheck").onclick = runSetupCheck; }
