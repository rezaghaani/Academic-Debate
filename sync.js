/* Academic Debate: one shared memory for all your devices.
   Each profile lives in profiles/<folder>/ on the data branch of your repository:
     profile.json         chats, manuscripts, experts, sources list, claims, topics
     sources/<id>.txt     document texts
     index/<id>.json      search passages (with page and section)
     index/<id>.emb       meaning-search vectors
     templates/...        your template files
     knowledge/*.jsonl    readable export of documents, claims, topics and links
   Skills are shared across profiles in skills/skills.json.
   When the app opens, it pulls what other devices learned, so nothing is learned
   twice; after learning or chatting, it pushes what this device added. Changes
   are merged item by item, and deletions travel as "tombstones". */
"use strict";

const SYNC = { running: false, again: false, timer: null, branchOk: false, last: 0, msg: "" };
// Profiles, the library and learning live in the data repository, which must be private.
// It defaults to the manuscript repository when no separate one is set.
const dataRepo = () => cfg("ghDataRepo") || cfg("ghRepo");
const ghReady = () => !!(cfg("ghToken") && dataRepo());
const ghd = (path, opts = {}) => gh(path, { ...opts, repo: dataRepo() });
const PRIVATE_OK = {};
async function assertDataPrivate() {
  const repo = dataRepo();
  if (PRIVATE_OK[repo]) return;
  const info = await ghd("");
  if (!info.private) { const e = new Error(`${repo} is public, so your library and learning would be visible to anyone. Make it private on GitHub (Settings, Danger zone, Change visibility) or choose a private data repository in Settings.`); e.public = true; throw e; }
  PRIVATE_OK[repo] = true;
}

// ---------- GitHub plumbing ----------
async function rawFile(path, branch, as = "text") {
  try { const r = await ghd(`/contents/${encodePath(path)}?ref=${encodeURIComponent(branch)}`, { raw: true }); return as === "buf" ? r.arrayBuffer() : r.text(); }
  catch (e) { if (/404/.test(e.message)) return null; throw e; }
}
// One commit for many files (git data API): blobs, then a tree, a commit, and a fast-forward.
async function commitFiles(branch, files, message, onProgress) {
  for (let start = 0; start < files.length; start += 60) {
    const batch = files.slice(start, start + 60);
    const tree = [];
    for (let i = 0; i < batch.length; i += 4) {
      await Promise.all(batch.slice(i, i + 4).map(async (f) => {
        const blob = await ghd("/git/blobs", { method: "POST", body: JSON.stringify(f.b64 != null ? { content: f.b64, encoding: "base64" } : { content: f.content, encoding: "utf-8" }) });
        tree.push({ path: f.path, mode: "100644", type: "blob", sha: blob.sha });
      }));
      onProgress?.(Math.min(start + i + 4, files.length), files.length);
    }
    for (let attempt = 0; ; attempt++) {
      const ref = await ghd(`/git/ref/heads/${encodeURIComponent(branch)}`);
      const base = await ghd(`/git/commits/${ref.object.sha}`);
      const t = await ghd("/git/trees", { method: "POST", body: JSON.stringify({ base_tree: base.tree.sha, tree }) });
      const c = await ghd("/git/commits", { method: "POST", body: JSON.stringify({ message: files.length > 60 ? `${message} (${start / 60 + 1})` : message, tree: t.sha, parents: [ref.object.sha] }) });
      try { await ghd(`/git/refs/heads/${encodeURIComponent(branch)}`, { method: "PATCH", body: JSON.stringify({ sha: c.sha, force: false }) }); break; }
      catch (e) { if (attempt < 3 && (e.status === 422 || e.status === 409)) continue; throw e; }
    }
  }
}

// ---------- merge rules ----------
const stampOf = (s) => s?.learn?.at || 0;
function tomb(p, id) { (p.deleted ||= []).push({ id, at: Date.now() }); }
function dedupeEntities(p) {
  const out = [], remap = new Map();
  for (const e of p.entities || []) {
    const keep = out.find((x) => x.keys.some((k) => e.keys.includes(k)));
    if (!keep) { out.push(e); continue; }
    remap.set(e.id, keep.id);
    for (const k of e.keys) if (!keep.keys.includes(k)) keep.keys.push(k);
    for (const a of e.aliases || []) if (!keep.aliases.includes(a)) keep.aliases.push(a);
    if ((e.summaryAt || 0) > (keep.summaryAt || 0)) Object.assign(keep, { summary: e.summary, summaryAt: e.summaryAt, summaryCount: e.summaryCount, summaryBy: e.summaryBy });
  }
  if (remap.size) for (const f of p.findings || []) f.about = [...new Set((f.about || []).map((id) => remap.get(id) || id))];
  p.entities = out;
}
function mergeTurns(local, remote) {
  if (!remote?.turns) return local || remote;
  const conv = local || { ...remote, turns: [] };
  const byId = new Map(conv.turns.map((t) => [t.id, t]));
  for (const rt of remote.turns) {
    const lt = byId.get(rt.id);
    if (!lt) conv.turns.push(rt);
    else if (lt.kept == null && rt.kept != null) Object.assign(lt, rt);
  }
  return conv;
}
// Merge a remote profile record into the local one. Returns what still has to be downloaded.
function mergeRemote(p, R) {
  const need = { text: [], index: [], tpl: [] };
  const dead = new Map([...(p.deleted || []), ...(R.deleted || [])].map((d) => [d.id, d]));
  p.deleted = [...dead.values()].filter((d) => Date.now() - d.at < 400 * 864e5);
  const alive = (x) => x && !dead.has(x.id);

  // sources: newest learning wins; a new remote source takes its number, a clashing local one moves
  const takeRemoteClaims = new Set();
  for (const rs of R.sources || []) {
    if (!alive(rs)) continue;
    let ls = p.sources.find((s) => s.id === rs.id);
    if (!ls) {
      const clash = p.sources.find((s) => s.n === rs.n);
      if (clash) clash.n = Math.max(0, ...p.sources.map((s) => s.n), ...(R.sources || []).map((s) => s.n)) + 1;
      ls = { ...rs, text: "", _stored: false, learn: { ...(rs.learn || {}), indexed: false, embedded: false } };
      delete ls.ghHash; delete ls.ghIndex;
      p.sources.push(ls); need.text.push(ls);
      if (rs.learn?.indexed) need.index.push({ s: ls, emb: !!rs.learn.embedded });
      takeRemoteClaims.add(rs.id);
    } else if (stampOf(rs) > stampOf(ls)) {
      const keep = { indexed: ls.learn?.indexed, embedded: ls.learn?.embedded };
      Object.assign(ls, { title: rs.title, meta: rs.meta, access: rs.access, attached: rs.attached, url: rs.url, learn: { ...rs.learn, ...keep } });
      if (rs.learn?.indexed && !keep.indexed) need.index.push({ s: ls, emb: !!rs.learn.embedded });
      else if (rs.learn?.embedded && !keep.embedded) need.index.push({ s: ls, emb: true });
      takeRemoteClaims.add(rs.id);
    }
  }
  p.sources = p.sources.filter(alive);

  // claims: paper claims follow their source's newest learning; other claims are a union
  const localIds = new Set((p.findings || []).map((f) => f.id));
  p.findings = (p.findings || []).filter((f) => alive(f) && !(f.from === "paper" && takeRemoteClaims.has(f.sid)));
  for (const f of R.findings || []) {
    if (!alive(f) || !p.sources.some((s) => s.id === f.sid)) continue;
    if (f.from === "paper" ? takeRemoteClaims.has(f.sid) : !localIds.has(f.id)) p.findings.push(f);
  }
  // topics: union, newer summary wins, then merge duplicates by name
  for (const e of R.entities || []) {
    if (!alive(e)) continue;
    const le = (p.entities ||= []).find((x) => x.id === e.id);
    if (!le) p.entities.push(e);
    else if ((e.summaryAt || 0) > (le.summaryAt || 0)) Object.assign(le, e);
  }
  dedupeEntities(p);

  for (const ex of R.experts || []) if (alive(ex) && !p.experts.some((x) => x.id === ex.id)) p.experts.push(ex);
  p.experts = p.experts.filter(alive);
  for (const t of R.templates || []) if (alive(t) && !p.templates.some((x) => x.id === t.id)) { const nt = { ...t, files: t.files.map((name) => ({ name, data: null, gh: true })) }; p.templates.push(nt); need.tpl.push(nt); }
  p.templates = p.templates.filter(alive);
  for (const [k, v] of Object.entries(R.defaults || {})) if (!p.defaults[k] && v) p.defaults[k] = v;

  for (const rt of R.tables || []) {
    if (!alive(rt)) continue;
    const lt = (p.tables ||= []).find((x) => x.id === rt.id);
    if (!lt) p.tables.push(rt);
    else for (const [sid, row] of Object.entries(rt.rows || {})) if (!lt.rows[sid] || Object.keys(row).length > Object.keys(lt.rows[sid]).length) lt.rows[sid] = row;
  }
  p.tables = (p.tables || []).filter(alive);
  if (R.brief && (R.brief.updatedAt || 0) > (p.brief?.updatedAt || 0)) p.brief = R.brief;
  if (R.discover) { const d = (p.discover ||= { chased: [], runs: [] }); d.chased = [...new Set([...d.chased, ...(R.discover.chased || [])])]; for (const r of R.discover.runs || []) if (!d.runs.some((x) => x.at === r.at)) d.runs.push(r); d.runs.sort((a, b) => b.at - a.at); d.runs = d.runs.slice(0, 20); }
  if (R.watch) {
    const w = (p.watch ||= { on: true, every: 7, terms: [], inbox: [], seen: [], lastRun: 0 });
    w.seen = [...new Set([...(w.seen || []), ...(R.watch.seen || [])])];
    for (const it of R.watch.inbox || []) { const li = w.inbox.find((x) => x.key === it.key); if (!li) w.inbox.push(it); else if (li.status === "new" && it.status !== "new") li.status = it.status; }
    w.lastRun = Math.max(w.lastRun || 0, R.watch.lastRun || 0); if (!w.terms.length && R.watch.terms?.length) w.terms = R.watch.terms;
  }
  if (R.gapsReport && (!p.gapsReport || R.gapsReport.at > p.gapsReport.at)) p.gapsReport = R.gapsReport;
  p.conv = mergeTurns(p.conv, R.conv);
  for (const rd of R.docs || []) {
    if (!alive(rd)) continue;
    const ld = p.docs.find((d) => d.id === rd.id);
    if (!ld) p.docs.push(rd);
    else { if ((rd.updated || 0) > (ld.updated || 0) && S.doc !== ld) Object.assign(ld, { ...rd, conv: ld.conv }); ld.conv = mergeTurns(ld.conv, rd.conv); }
  }
  p.docs = p.docs.filter(alive);
  return need;
}

const syncRecord = (p) => ({
  version: 2, id: p.id, name: p.name, slug: p.slug, savedAt: Date.now(), experts: p.experts, defaults: p.defaults, deleted: p.deleted || [],
  sources: p.sources.map(({ text, _stored, ghHash, ghIndex, _remoteLearn, status, ...m }) => m),
  findings: p.findings || [], entities: p.entities || [], tables: p.tables || [], watch: p.watch || null, gapsReport: p.gapsReport || null, brief: p.brief || null, discover: p.discover || null,
  templates: p.templates.map((t) => ({ id: t.id, kind: t.kind, name: t.name, info: t.info, files: t.files.map((f) => f.name) })),
  conv: slimConvForGit(p.conv), docs: p.docs.map((d) => ({ ...slimDoc(d), conv: slimConvForGit(d.conv) })),
});
const b64ToU8 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

// ---------- sync one profile ----------
async function syncProfile(p = S.profile, { quiet = true } = {}) {
  if (!ghReady()) { setSyncLabel("Not synced: add your GitHub token and repository in Settings."); return false; }
  if (SYNC.running) { SYNC.again = true; return false; }
  SYNC.running = true; clearTimeout(SYNC.timer);
  const br = dataBranch(), dir = `profiles/${p.slug}`;
  const say = (m) => { setSyncLabel(m); if (!quiet) status(m); };
  let changedLocal = false;
  try {
    say("Syncing with GitHub…");
    await assertDataPrivate();
    if (SYNC.branchOk !== dataRepo() + ":" + br) { await ensureBranch(br, dataRepo()); SYNC.branchOk = dataRepo() + ":" + br; }
    // 1. pull
    const rtxt = await rawFile(`${dir}/profile.json`, br);
    if (rtxt) {
      const R = JSON.parse(rtxt);
      if (R.id && R.id !== p.id) {
        // the folder belongs to another profile: adopt it only if this one is still empty
        if (!isEmptyProfile(p)) { say(`Not synced: another profile ("${R.name}") already uses the GitHub folder "${p.slug}". Rename this profile's GitHub folder in Profiles.`); return false; }
        p.id = R.id; p.name = R.name; store.set("dr.profile", p.id);
      }
      const need = mergeRemote(p, R);
      let i = 0;
      for (const s of need.text) {
        say(`Downloading documents ${++i} of ${need.text.length}…`);
        s.text = (await rawFile(`${dir}/sources/${s.id}.txt`, br)) ?? (await rawFile(`${dir}/sources/S${s.n}.txt`, br)) ?? "";
        s._stored = false; s.ghHash = textHash(s.text); changedLocal = true;
      }
      i = 0;
      for (const { s, emb } of need.index) {
        say(`Downloading search index ${++i} of ${need.index.length}…`);
        const js = await rawFile(`${dir}/index/${s.id}.json`, br);
        if (!js) continue;
        const rec = { chunks: JSON.parse(js).chunks, emb: null };
        if (emb) { const buf = await rawFile(`${dir}/index/${s.id}.emb`, br, "buf"); if (buf) rec.emb = new Float32Array(buf); }
        await idb.set("chunks:" + s.id, rec);
        s.learn.indexed = true; s.learn.embedded = !!rec.emb; s.ghIndex = (rec.emb ? 2 : 1); changedLocal = true;
      }
      for (const t of need.tpl) for (const f of t.files) { const buf = await rawFile(`${dir}/templates/${t.kind}/${t.id}/${f.name}`, br, "buf"); if (buf) f.data = buf; }
      if (need.text.length || need.index.length) KB.dirty = true;
    }
    // 2. push what this device has that GitHub doesn't
    const files = [], after = [];
    for (const s of p.sources) {
      if (s.text && s.ghHash !== textHash(s.text)) { files.push({ path: `${dir}/sources/${s.id}.txt`, content: s.text }); const h = textHash(s.text); after.push(() => (s.ghHash = h)); }
      const state = s.learn?.indexed ? (s.learn.embedded ? 2 : 1) : 0;
      if (state && (s.ghIndex || 0) < state) {
        const rec = await idb.get("chunks:" + s.id);
        if (rec) {
          files.push({ path: `${dir}/index/${s.id}.json`, content: JSON.stringify({ chunks: rec.chunks }) });
          if (rec.emb) files.push({ path: `${dir}/index/${s.id}.emb`, b64: bufToB64(rec.emb.buffer.slice(rec.emb.byteOffset, rec.emb.byteOffset + rec.emb.byteLength)) });
          after.push(() => (s.ghIndex = rec.emb ? 2 : 1));
        }
      }
    }
    for (const t of p.templates) for (const f of t.files) if (!f.gh && f.data) { files.push({ path: `${dir}/templates/${t.kind}/${t.id}/${f.name}`, b64: bufToB64(f.data) }); after.push(() => (f.gh = true)); }
    const rec = syncRecord(p);
    const recText = JSON.stringify(rec, null, 1);
    const recHash = textHash(JSON.stringify({ ...rec, savedAt: 0 }));
    if (files.length || recHash !== p.ghRecHash || !rtxt) {
      for (const [name, body] of Object.entries(knowledgeFiles(p))) files.push({ path: `${dir}/knowledge/${name}`, content: body });
      files.push({ path: `${dir}/profile.json`, content: recText });
      await commitFiles(br, files, `${p.name}: sync from ${navigator.platform || "a device"}`, (a, b) => say(`Uploading ${a} of ${b} files…`));
      after.forEach((f) => f()); p.ghRecHash = recHash;
    }
    // 3. skills (shared by all profiles)
    await syncSkills(br);
    // 4. model choices for the nightly job (never keys)
    if (!HEADLESS) await pushConfig(br);
    p.syncedAt = Date.now(); SYNC.last = p.syncedAt;
    saveProfiles();
    say(`Synced with GitHub at ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
    return changedLocal;
  } catch (e) {
    if (e.public) { say("Not synced: " + e.message); status("Not synced: " + e.message, true); }
    else say("Sync failed: " + e.message);
    return false;
  } finally {
    SYNC.running = false;
    if (changedLocal && S.profile === p) { await loadTexts(p); rerenderAll(); renderSources(); renderExperts(); renderDocs(); renderTemplates(); renderLearn(); }
    if (S.profile === p) { renderBrief(); renderInbox(); renderLibTabs(); }
    if (SYNC.again) { SYNC.again = false; scheduleSync(3000); }
  }
}
const SHARED_SETTINGS = ["claudeModel", "gptModel", "claudeEffort", "gptEffort", "imgModel", "learnModel", "learnDeep", "learnReview", "evidence", "ghBranch", "ghSaveBranch"];
async function pushConfig(br) {
  const c = {}; for (const k of SHARED_SETTINGS) if (cfg(k)) c[k] = cfg(k);
  const text = JSON.stringify({ note: "Model choices for the nightly learning job. API keys are never stored here.", settings: c }, null, 1);
  if (store.get("dr.cfgPushed", "") === textHash(text)) return;
  await commitFiles(br, [{ path: "config.json", content: text }], "Settings for nightly learning (Academic Debate)");
  store.set("dr.cfgPushed", textHash(text));
}
async function syncSkills(br) {
  const txt = await rawFile("skills/skills.json", br);
  const R = txt ? JSON.parse(txt) : { list: [], deleted: [] };
  const dead = new Map([...(S.skillsDeleted || []), ...(R.deleted || [])].map((d) => [d.id, d]));
  S.skillsDeleted = [...dead.values()];
  const byId = new Map(S.skills.map((k) => [k.id, k]));
  for (const k of R.list || []) { const l = byId.get(k.id); if (!l) byId.set(k.id, k); else if ((k.updatedAt || 0) > (l.updatedAt || 0)) byId.set(k.id, k); }
  const merged = [...byId.values()].filter((k) => !dead.has(k.id));
  const changed = JSON.stringify(merged) !== JSON.stringify(S.skills);
  S.skills = merged;
  const out = JSON.stringify({ list: merged, deleted: S.skillsDeleted });
  if (out !== JSON.stringify({ list: R.list || [], deleted: R.deleted || [] })) await commitFiles(br, [{ path: "skills/skills.json", content: out }], "Skills: sync");
  if (changed) { idb.set("skills", { list: S.skills, deleted: S.skillsDeleted }).catch(() => {}); renderSkills(); }
}
function scheduleSync(ms = 60000) {
  if (!ghReady()) return;
  clearTimeout(SYNC.timer); SYNC.timer = setTimeout(() => syncProfile(S.profile), ms);
}
function setSyncLabel(m) { SYNC.msg = m; const el = $("syncLabel"); if (el) el.textContent = m; }

const isEmptyProfile = (p) => !p.brief && !p.sources.length && !p.conv.turns.length && !p.docs.length && !p.experts.length && !p.templates.length;
// A device with nothing yet takes the profiles that are already on GitHub.
async function adoptRemoteProfiles() {
  if (!ghReady() || S.profiles.length !== 1 || !isEmptyProfile(S.profile)) return false;
  let list; try { list = await remoteProfiles(true); } catch { return false; }
  if (!list.length) return false;
  status(`Found ${list.length} profile${list.length > 1 ? "s" : ""} on GitHub. Downloading\u2026`);
  const empty = S.profile;
  for (const r of list) {
    const p = { ...makeProfile(r.name), id: r.id || uid(), slug: r.slug, conv: newConv() };
    S.profiles.push(p);
  }
  S.profiles = S.profiles.filter((p) => p !== empty);
  S.profile = null;
  await switchProfile(S.profiles[0].id);
  for (const p of S.profiles.slice(1)) await syncProfile(p);
  renderProfiles();
  return true;
}
async function remoteProfiles(includeSameSlugEmpty = false) {
  const items = await ghd(`/contents/profiles?ref=${encodeURIComponent(dataBranch())}`).catch((e) => { if (e.status === 404) return []; throw e; });
  const out = [];
  for (const d of items.filter((i) => i.type === "dir")) {
    const local = S.profiles.find((p) => p.slug === d.name);
    if (local && !(includeSameSlugEmpty && isEmptyProfile(local))) continue;
    try { const R = JSON.parse(await rawFile(`profiles/${d.name}/profile.json`, dataBranch())); out.push({ slug: d.name, name: R.name, id: R.id, sources: (R.sources || []).length }); } catch {}
  }
  return out;
}
async function getRemoteProfile(slug) {
  const R = JSON.parse(await rawFile(`profiles/${slug}/profile.json`, dataBranch()));
  const clash = S.profiles.find((p) => p.slug === slug);
  if (clash) { if (!isEmptyProfile(clash)) throw new Error(`A profile on this device already uses the folder "${slug}".`); if (S.profile === clash) { S.profile = null; } S.profiles = S.profiles.filter((p) => p !== clash); }
  const p = { ...makeProfile(R.name), id: R.id || uid(), slug, conv: newConv() };
  S.profiles.push(p);
  await switchProfile(p.id);
  await syncProfile(p, { quiet: false });
}
