// Nightly learning: opens Academic Debate in a headless browser on a GitHub runner,
// downloads every profile from the data branch, learns what is new, runs the
// literature watch when it is due, and syncs the results back.
//
// It runs from a workflow in the user's private data repository, which the app adds with
// Settings > Turn on nightly learning. Environment:
//   ANTHROPIC_API_KEY, OPENAI_API_KEY   at least one (repository secrets)
//   DATA_TOKEN                         the workflow's GITHUB_TOKEN (can write to that repository)
//   DATA_REPO, DATA_BRANCH             the data repository and branch
//   OPENALEX_KEY                       optional
// Model choices come from config.json on the data branch, which the app writes when it syncs.
// The app refuses to sync to a public repository. The log prints only counts, never titles or text.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const env = process.env;
const ROOT = path.resolve(env.APP_DIR || ".");
const MAX_CALLS = Math.max(1, parseInt(env.MAX_CALLS || "120", 10) || 120);
const TIME_LIMIT = Math.max(5, parseInt(env.TIME_LIMIT_MIN || "120", 10) || 120) * 60000;
const DATA_BRANCH = env.DATA_BRANCH || "academic-debate-data";

function missing() {
  const m = [];
  if (!env.ANTHROPIC_API_KEY && !env.OPENAI_API_KEY) m.push("ANTHROPIC_API_KEY or OPENAI_API_KEY");
  if (!env.DATA_TOKEN) m.push("DATA_TOKEN");
  if (!/^[\w.-]+\/[\w.-]+$/.test(env.DATA_REPO || "")) m.push("DATA_REPO (as owner/name)");
  return m;
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".webmanifest": "application/manifest+json" };
function serve() {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/+/, "") || "index.html";
    const file = path.resolve(ROOT, rel);
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server)));
}

// Runs inside the page. Uses the app's own functions, so learning works exactly as on a device.
async function nightly({ maxCalls }) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const idle = async () => { while (SYNC.running || LEARN.running) await sleep(500); };
  const out = { profiles: 0, synced: 0, calls: 0, newClaims: 0, newDocsLearned: 0, inboxAdded: 0, errors: [], note: "" };
  const cfgText = await rawFile("config.json", dataBranch());
  if (cfgText) Object.assign(S.settings, JSON.parse(cfgText).settings || {});
  else out.note = "No config.json on the data branch yet; using default models. Open the app and let it sync once to save your model choices.";
  if (!cfg("claudeModel") && cfg("anthKey")) { try { await loadModels(); } catch {} }
  if (!(await adoptRemoteProfiles())) { out.note = "No profiles on GitHub yet. Open the app with GitHub set up so it syncs at least once."; return out; }
  await idle();
  LEARN.limit = maxCalls; LEARN.calls = 0;
  const done = (s) => s.learn?.digested || s.access === "abstract" || s.note;
  for (const p of [...S.profiles]) {
    if (window.__stop) break;
    out.profiles++;
    LEARN.manualGo = false;
    if (S.profile !== p) await switchProfile(p.id);
    await idle();
    const claims0 = (p.findings || []).length, docs0 = p.sources.filter(done).length, inbox0 = (p.watch?.inbox || []).length;
    S.lastTyped = 0; S.busy = false; LEARN.paused = false; LEARN.errors = 0; LEARN.manualGo = true;
    await learnLoop(); await idle();
    LEARN.manualGo = false;
    if (!window.__stop && watchDue(p) && (hasBrief(p) || (p.entities || []).length)) { try { await runWatch(p); } catch (e) { out.errors.push("Watch: " + e.message); } }
    for (const s of p.sources) if (s.learn?.err && s.learn.failed >= 1) out.errors.push(s.learn.err.slice(0, 200));
    out.newClaims += (p.findings || []).length - claims0;
    out.newDocsLearned += p.sources.filter(done).length - docs0;
    out.inboxAdded += (p.watch?.inbox || []).length - inbox0;
    await idle();
    await syncProfile(p);
    if (/^Synced/.test(SYNC.msg)) out.synced++;
    else out.errors.push("Sync: " + (SYNC.msg || "unknown"));
  }
  out.calls = LEARN.calls;
  out.errors = [...new Set(out.errors)].slice(0, 10);
  return out;
}

async function main() {
  const m = missing();
  if (m.length) { console.log("Nightly learning is not set up. Missing secrets: " + m.join(", ") + ". Nothing to do."); return; }
  const server = await serve();
  const url = `http://127.0.0.1:${server.address().port}/index.html`;
  const browser = await chromium.launch();
  const ctx = await browser.newContext();
  if (env.NIGHTLY_TEST_HOOK) await (await import(path.resolve(env.NIGHTLY_TEST_HOOK))).default(ctx);
  const settings = {
    anthKey: env.ANTHROPIC_API_KEY || "", oaiKey: env.OPENAI_API_KEY || "", oaKey: env.OPENALEX_KEY || "",
    ghToken: env.DATA_TOKEN, ghRepo: env.DATA_REPO, ghDataRepo: env.DATA_REPO, ghDataBranch: DATA_BRANCH, ghBranch: "master", ghSaveBranch: "ai-workspace",
    learnMode: "manual", learnDeep: "on", learnReview: "on", trackChanges: "on", evidence: "on",
  };
  await ctx.addInitScript((s) => { if (!localStorage.getItem("dr.headless")) { localStorage.setItem("dr.headless", "1"); localStorage.setItem("dr.settings", JSON.stringify(s)); } }, settings);
  const page = await ctx.newPage();
  let pageErrors = 0;
  page.on("pageerror", () => pageErrors++);
  await page.goto(url);
  await page.waitForFunction(() => typeof S !== "undefined" && S.profile && typeof learnLoop === "function", null, { timeout: 60000 });
  const stopper = setTimeout(() => { console.log("Time limit reached; finishing the current step and syncing."); page.evaluate(() => { window.__stop = true; LEARN.paused = true; }).catch(() => {}); }, TIME_LIMIT);
  const t0 = Date.now();
  let r;
  try { r = await page.evaluate(nightly, { maxCalls: MAX_CALLS }); }
  finally { clearTimeout(stopper); }
  const min = ((Date.now() - t0) / 60000).toFixed(1);
  if (r.note) console.log(r.note);
  console.log(`Profiles: ${r.profiles}, synced: ${r.synced}`);
  console.log(`Documents newly learned: ${r.newDocsLearned}, new claims: ${r.newClaims}, new papers in the inbox: ${r.inboxAdded}`);
  console.log(`Model calls: ${r.calls} of at most ${MAX_CALLS}. Time: ${min} min.` + (r.calls >= MAX_CALLS ? " The rest continues tomorrow night." : ""));
  if (r.errors.length) console.log("Problems:\n- " + r.errors.join("\n- "));
  if (pageErrors) console.log(`Script errors in the page: ${pageErrors}`);
  await browser.close(); server.close();
  if (r.profiles && r.synced < r.profiles) process.exitCode = 1;
}

main().catch((e) => { console.error("Nightly learning failed: " + e.message); process.exit(1); });
