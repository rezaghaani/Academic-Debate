// Check setup: tests every key and connection in a few seconds and says what to fix.
// Each check costs at most a few tokens. Results are shown in Settings.

const CHECKS = [
  { id: "claude", name: "Claude", run: checkClaude },
  { id: "gpt", name: "ChatGPT", run: checkGpt },
  { id: "emb", name: "Search index (embeddings)", run: checkEmbeddings },
  { id: "gh", name: "Manuscript repository", run: checkGitHub },
  { id: "data", name: "Private data repository", run: checkDataBranch },
  { id: "night", name: "Nightly learning", run: checkNightly },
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
  if (!cfg("ghToken")) return SKIP("No GitHub token. Manuscripts, sync between devices and skills from GitHub are off.");
  if (!cfg("ghRepo")) return SKIP("No manuscript repository. Manuscripts are not saved to GitHub.");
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
  return OK(`Connected to ${repo.full_name}.` + (repo.private ? "" : " It is public, so anyone can read the manuscripts in it."));
}

async function checkDataBranch() {
  if (!cfg("ghToken") || !dataRepo()) return SKIP("Needs a GitHub token and a data repository.");
  const repo = dataRepo(), br = dataBranch();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return BAD(`"${repo}" is not in the form owner/name.`, "");
  let info;
  try { info = await ghd(""); }
  catch (e) { return BAD(e.status === 404 ? `${repo} was not found with this token.` : e.message, e.status === 404 ? "Create it on GitHub (New repository, Private), and add it to the token's Repository access." : ""); }
  if (!info.private) return BAD(`${repo} is public. Syncing is blocked so your library and learning stay private.`, "On GitHub open the repository, Settings, Danger zone, Change visibility to Private. Or create a private repository and enter it as Data repository.");
  try {
    await ensureBranch(br, repo);
    await commitFiles(br, [{ path: "check.txt", content: "Last setup check: " + new Date().toISOString() + "\n" }], "Setup check (Academic Debate)");
    return OK(`${repo} is private and writable. Profiles, the library and skills sync through it.`);
  } catch (e) {
    if (e.status === 403 || /not accessible|permission|403/i.test(e.message)) return BAD("The token can read but not write this repository.", "Edit the token on GitHub: add this repository and set Contents to Read and write.");
    return BAD(e.message, "");
  }
}

const WORKFLOW_PATH = ".github/workflows/nightly-learning.yml";
async function checkNightly() {
  if (!cfg("ghToken") || !dataRepo()) return SKIP("Needs the private data repository.");
  let info; try { info = await ghd(""); } catch { return SKIP("Needs the private data repository."); }
  try { await ghd(`/contents/${WORKFLOW_PATH}?ref=${encodeURIComponent(info.default_branch)}`); }
  catch (e) { if (e.status === 404) return SKIP("Off. Turn it on with the button under Nightly learning."); return BAD(e.message, ""); }
  let last = "";
  try {
    const r = await ghd(`/actions/workflows/nightly-learning.yml/runs?per_page=1`);
    const run = r.workflow_runs?.[0];
    if (run) {
      const when = new Date(run.created_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
      if (run.conclusion === "failure") return BAD(`The last run (${when}) failed.`, `Open github.com/${dataRepo()}/actions to see why. Usually a missing secret: add ANTHROPIC_API_KEY and OPENAI_API_KEY under Settings, Secrets and variables, Actions.`);
      last = ` Last run: ${when}, ${run.conclusion || run.status}.`;
    } else last = " It has not run yet.";
  } catch {}
  return OK("On, every night at 01:43 UTC." + last);
}

function appRepo() {
  const h = location.hostname.match(/^([\w-]+)\.github\.io$/), seg = location.pathname.split("/").filter(Boolean)[0];
  return h && seg ? `${h[1]}/${seg}` : "rezaghaani/Academic-Debate";
}
function nightlyYaml() {
  return `# Academic Debate: learns new papers every night while the app is closed, then syncs back.
# Added by the app. Needs repository secrets ANTHROPIC_API_KEY and/or OPENAI_API_KEY (optional: OPENALEX_KEY).
name: Nightly learning

on:
  schedule:
    - cron: "43 1 * * *"   # 01:43 UTC every night
  workflow_dispatch:
    inputs:
      max_calls:
        description: "Most model calls in this run"
        default: "120"

permissions:
  contents: write

concurrency:
  group: nightly-learning
  cancel-in-progress: false

jobs:
  learn:
    runs-on: ubuntu-latest
    timeout-minutes: 150
    steps:
      - name: Get the app
        uses: actions/checkout@v4
        with:
          repository: ${appRepo()}
          ref: main
          path: app
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Install a headless browser
        working-directory: app
        run: |
          npm install --no-save --no-package-lock playwright@1.48.2
          npx playwright install --with-deps chromium
      - name: Learn and sync
        working-directory: app
        run: node nightly/run.mjs
        env:
          ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
          OPENAI_API_KEY: \${{ secrets.OPENAI_API_KEY }}
          OPENALEX_KEY: \${{ secrets.OPENALEX_KEY }}
          DATA_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          DATA_REPO: \${{ github.repository }}
          DATA_BRANCH: ${dataBranch()}
          MAX_CALLS: \${{ inputs.max_calls || '120' }}
          TIME_LIMIT_MIN: "120"
`;
}
async function turnOnNightly() {
  readSettings();
  const msg = $("nightMsg"), repo = dataRepo();
  if (!cfg("ghToken") || !repo) { msg.textContent = "Add your GitHub token and a private data repository first."; return; }
  msg.textContent = "Setting up…";
  try {
    await assertDataPrivate();
    const info = await ghd("");
    if (repo === cfg("ghRepo") && !confirm(`This adds the file ${WORKFLOW_PATH} to the ${info.default_branch} branch of ${repo}, which Overleaf will show in your project. A separate private data repository avoids that. Continue?`)) { msg.textContent = ""; return; }
    await putFile(WORKFLOW_PATH, nightlyYaml(), info.default_branch, "Nightly learning (Academic Debate)", repo);
    msg.innerHTML = `Done. One step left: open <a href="https://github.com/${esc(repo)}/settings/secrets/actions" target="_blank" rel="noopener">${esc(repo)}, Secrets</a> and add <b>ANTHROPIC_API_KEY</b> and <b>OPENAI_API_KEY</b> (New repository secret). To run it straight away: <a href="https://github.com/${esc(repo)}/actions/workflows/nightly-learning.yml" target="_blank" rel="noopener">Actions, Nightly learning</a>, Run workflow.`;
  } catch (e) {
    if (e.public) { msg.textContent = e.message; return; }
    const url = URL.createObjectURL(new Blob([nightlyYaml()], { type: "text/yaml" }));
    msg.innerHTML = (/workflow|not accessible|403|404/i.test(e.message)
      ? `GitHub refused to add the job file. Your token needs <b>Workflows</b> set to Read and write (edit the token on GitHub, then try again). `
      : esc(e.message) + ". ")
      + `Or add it yourself: <a href="${url}" download="nightly-learning.yml">download the file</a> and put it in ${esc(repo)} as ${WORKFLOW_PATH}.`;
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

function initSetup() { $("btnCheck").onclick = runSetupCheck; $("btnNightly").onclick = turnOnNightly; }
