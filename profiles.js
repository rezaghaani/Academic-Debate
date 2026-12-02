/* Academic Debate: profiles. A profile is one research topic with its own
   sources, chats, manuscripts, experts and templates. Profiles are stored in
   the browser's IndexedDB (room for many full-text papers) and can be backed
   up to, and restored from, one GitHub repository (profiles/<folder>/). */
"use strict";

// ---------- IndexedDB key-value store ----------
const idb = (() => {
  let dbp;
  const open = () => (dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open("academic-debate", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const run = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction("kv", mode); const req = fn(t.objectStore("kv"));
      t.oncomplete = () => res(req?.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  };
  return { get: (k) => run("readonly", (s) => s.get(k)), set: (k, v) => run("readwrite", (s) => s.put(v, k)), del: (k) => run("readwrite", (s) => s.delete(k)) };
})();

const slugify = (s) => (s || "topic").toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 48) || "topic";
function makeProfile(name) {
  let slug = slugify(name), k = 2;
  while ((S.profiles || []).some((p) => p.slug === slug)) slug = slugify(name) + "-" + k++;
  return { id: uid(), name, slug, conv: newConv(), sources: [], experts: [], docs: [], templates: [], defaults: {}, openDoc: null, created: Date.now() };
}
// source texts live under their own keys ("text:<id>"), so saving a profile stays fast with hundreds of papers
const slimProfile = (p) => ({ ...p, sources: p.sources.map(({ text, ...m }) => m), docs: (p.docs || []).map(slimDoc) });

let profSaveT;
function saveProfiles(now) {
  clearTimeout(profSaveT);
  const run = async () => {
    try { for (const p of S.profiles) await storeTexts(p); await idb.set("profiles", S.profiles.map(slimProfile)); }
    catch (e) { status("Could not save on this device: " + e.message, true); }
  };
  if (now) return run();
  profSaveT = setTimeout(run, 300);
}

async function loadProfiles() {
  let profiles = null;
  try { profiles = await idb.get("profiles"); } catch {}
  S.profiles = profiles && profiles.length ? profiles : [];
  if (!S.profiles.length) {
    // first run, or data from the earlier single-workspace version
    const p = makeProfile("My first topic");
    const conv = store.get("dr.conv", null);
    const docs = store.get("dr.docs", []);
    if (conv) p.conv = conv;
    p.docs = docs;
    p.experts = store.get("dr.experts", []);
    const pool = [...(conv?.sources || [])];
    for (const d of docs) for (const s of d.conv?.sources || []) if (!pool.some((x) => x.url && x.url === s.url)) pool.push({ ...s, n: pool.reduce((m, x) => Math.max(m, x.n), 0) + 1 });
    p.sources = pool;
    S.profiles = [p];
    saveProfiles(true);
  }
  for (const p of S.profiles) { p.templates ||= []; p.defaults ||= {}; p.experts ||= []; p.sources ||= []; p.docs ||= []; p.findings ||= []; p.conv ||= newConv(); }
  const act = store.get("dr.profile", null);
  S.profile = S.profiles.find((p) => p.id === act) || S.profiles[0];
  S.conv = S.profile.conv;
  await loadTexts(S.profile);
  await loadSkills();
  await loadUsage();
}

async function switchProfile(id) {
  if (S.busy) { status("Wait for the current answer to finish, or press Stop.", true); return; }
  const p = S.profiles.find((x) => x.id === id);
  if (!p || p === S.profile) return;
  if (S.doc) closeDoc();
  LEARN.paused = false; LEARN.manualGo = false;
  S.profile = p; S.conv = p.conv; S.target = null; S.pending = []; KB.dirty = true;
  await loadTexts(p);
  store.set("dr.profile", p.id);
  renderAttach(); rerenderAll(); renderSources(); renderExperts(); renderDocs(); renderTemplates(); renderProfiles(); renderProfileName(); renderLearn(); renderSkills(); renderBrief(); renderInbox(); renderLibTabs();
  if (ghReady()) syncProfile(p); // pull what other devices learned before learning here
  kickLearning();
  if (p.openDoc && p.docs.some((d) => d.id === p.openDoc)) openDoc(p.openDoc);
  status(`Switched to ${p.name}.`);
}

function renderProfileName() {
  $("profName").textContent = S.profile.name;
  document.title = `${S.profile.name} · Academic Debate`;
  const ex = $("expertsTitle"); if (ex) ex.textContent = `Experts · ${S.profile.name}`;
  const tp = $("templatesTitle"); if (tp) tp.textContent = `Templates · ${S.profile.name}`;
}

function renderProfiles() {
  const p = S.profile;
  $("profList").innerHTML = S.profiles.map((x) => `<div class="li${x === p ? " current" : ""}">
    <div class="li-main"><div class="li-title">${esc(x.name)}</div>
      <div class="li-meta">${x.sources.length} source${x.sources.length === 1 ? "" : "s"} · ${x.docs.length} manuscript${x.docs.length === 1 ? "" : "s"} · ${x.experts.length} expert${x.experts.length === 1 ? "" : "s"}</div></div>
    <div class="li-btns">${x === p ? "" : `<button data-switch="${x.id}">Open</button>`}</div></div>`).join("");
  $("profNameInput").value = p.name;
  $("profSlug").value = p.slug;
  $("profGhInfo").textContent = ghReady() ? `Shared through profiles/${p.slug}/ on the ${cfg("ghDataBranch") || "academic-debate-data"} branch, so every device uses the same library and learning.` : "Add your GitHub token and repository in Settings to share this profile across devices.";
  setSyncLabel(SYNC.msg || (p.syncedAt ? `Last synced ${new Date(p.syncedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""));
}

// ---------- GitHub backup and restore ----------
const dataBranch = () => cfg("ghDataBranch") || "academic-debate-data";
const textHash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33) ^ s.charCodeAt(i); return (h >>> 0).toString(36) + ":" + s.length; };
const bufToB64 = (buf) => { const b = new Uint8Array(buf); let x = ""; for (let i = 0; i < b.length; i += 0x8000) x += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(x); };
async function putFileB64(path, b64, branch, message, repo) {
  const o = repo ? { repo } : {};
  let sha;
  try { sha = (await gh(`/contents/${encodePath(path)}?ref=${encodeURIComponent(branch)}`, o)).sha; } catch (e) { if (e.status !== 404) throw e; }
  return gh(`/contents/${encodePath(path)}`, { ...o, method: "PUT", body: JSON.stringify({ message, content: b64, branch, sha }) });
}
const slimSide = (r) => r && (r.image || r.fig || r.svg) ? { ...r, image: r.image ? "(image not saved)" : undefined, fig: undefined, svg: undefined } : r;
const slimConvForGit = (c) => ({ ...c, sources: undefined, turns: (c?.turns || []).map((t) => ({ ...t, images: [], claude: slimSide(t.claude), gpt: slimSide(t.gpt), figure: t.figure ? { ...t.figure, csv: t.figure.csv.slice(0, 200000) } : undefined })) });

async function backupProfile(p = S.profile) {
  const br = dataBranch(), dir = `profiles/${p.slug}`;
  const msg = (m) => { $("profMsg").textContent = m; };
  msg("Connecting to GitHub…");
  await assertDataPrivate();
  await ensureBranch(br, dataRepo());
  let n = 0;
  for (const s of p.sources) {
    if (!s.text || s.ghHash === textHash(s.text)) continue;
    msg(`Saving source S${s.n}…`);
    await putFile(`${dir}/sources/S${s.n}.txt`, s.text, br, `${p.name}: source S${s.n}`, dataRepo()); s.ghHash = textHash(s.text); n++;
  }
  for (const t of p.templates) for (const f of t.files) {
    if (f.gh) continue;
    msg(`Saving template ${f.name}…`);
    await putFileB64(`${dir}/templates/${t.kind}/${t.id}/${f.name}`, bufToB64(f.data), br, `${p.name}: template ${f.name}`); f.gh = true; n++;
  }
  const meta = {
    version: 1, name: p.name, slug: p.slug, experts: p.experts, defaults: p.defaults,
    sources: p.sources.map(({ text, _stored, ...m }) => m),
    findings: p.findings || [],
    entities: p.entities || [],
    templates: p.templates.map((t) => ({ id: t.id, kind: t.kind, name: t.name, info: t.info, files: t.files.map((f) => f.name) })),
    conv: slimConvForGit(p.conv),
    docs: p.docs.map((d) => ({ ...slimDoc(d), conv: slimConvForGit(d.conv) })),
  };
  msg("Saving the knowledge files…");
  for (const [name, body] of Object.entries(knowledgeFiles(p))) await putFile(`${dir}/knowledge/${name}`, body, br, `${p.name}: knowledge ${name}`);
  msg("Saving profile…");
  await putFile(`${dir}/profile.json`, JSON.stringify(meta, null, 1), br, `${p.name}: profile backup`);
  p.backedUp = Date.now(); saveProfiles();
  msg(`Backed up ${p.name} (${n} new file${n === 1 ? "" : "s"}).`);
  renderProfiles();
}

async function restoreList() {
  const box = $("profRestore");
  box.innerHTML = `<div class="li"><div class="li-meta">Looking in GitHub…</div></div>`;
  try {
    const items = await gh(`/contents/profiles?ref=${encodeURIComponent(dataBranch())}`, { repo: dataRepo() });
    const dirs = items.filter((i) => i.type === "dir");
    box.innerHTML = dirs.map((d) => `<div class="li"><div class="li-main"><div class="li-title">${esc(d.name)}</div></div><div class="li-btns"><button data-restore="${escA(d.name)}">Restore</button></div></div>`).join("")
      || `<div class="li"><div class="li-meta">No profiles backed up yet.</div></div>`;
  } catch (e) { box.innerHTML = `<div class="li"><div class="li-meta err">${esc(e.status === 404 ? "No profiles backed up yet." : e.message)}</div></div>`; }
}
async function restoreProfile(slug) {
  const br = dataBranch(), dir = `profiles/${slug}`;
  const raw = async (path) => (await gh(`/contents/${encodePath(path)}?ref=${encodeURIComponent(br)}`, { raw: true }));
  $("profMsg").textContent = `Restoring ${slug}…`;
  try {
    const meta = JSON.parse(await (await raw(`${dir}/profile.json`)).text());
    const existing = S.profiles.find((p) => p.slug === meta.slug);
    if (existing && !confirm(`Replace the profile "${existing.name}" on this device with the copy from GitHub?`)) { $("profMsg").textContent = ""; return; }
    const p = { ...makeProfile(meta.name), slug: meta.slug, experts: meta.experts || [], defaults: meta.defaults || {}, conv: { ...newConv(), ...meta.conv }, docs: meta.docs || [], sources: meta.sources || [], findings: meta.findings || [], entities: meta.entities || [] };
    for (const s of p.sources) {
      $("profMsg").textContent = `Restoring ${slug}: source S${s.n}\u2026`;
      try { s.text = await (await raw(`${dir}/sources/S${s.n}.txt`)).text(); s.ghHash = textHash(s.text); } catch {}
      s._stored = false; s.learn = { digested: !!s.learn?.digested, reviewed: !!s.learn?.reviewed, findings: s.learn?.findings }; // passages are rebuilt; claims and topics come back with the profile
    }
    p.templates = [];
    for (const t of meta.templates || []) {
      const files = [];
      for (const name of t.files) { try { files.push({ name, data: await (await raw(`${dir}/templates/${t.kind}/${t.id}/${name}`)).arrayBuffer(), gh: true }); } catch {} }
      if (files.length) p.templates.push({ ...t, files });
    }
    if (existing) { if (S.profile === existing) { if (S.doc) closeDoc(); } p.id = existing.id; S.profiles[S.profiles.indexOf(existing)] = p; }
    else S.profiles.push(p);
    saveProfiles(true);
    if (S.profile?.id === p.id) S.profile = null; // the old copy was replaced
    switchProfile(p.id);
    renderProfiles();
    $("profMsg").textContent = `Restored ${p.name}.`;
  } catch (e) { $("profMsg").textContent = e.message; }
}

function initProfiles() {
  renderProfileName(); renderProfiles();
  $("btnProfile").onclick = () => { renderProfiles(); openDrawer("profiles"); };
  $("profList").addEventListener("click", (e) => { const id = e.target.dataset.switch; if (id) { switchProfile(id); closeSheets(); } });
  $("btnProfNew").onclick = () => {
    const name = $("profNewName").value.trim(); if (!name) { $("profNewName").focus(); return; }
    const p = makeProfile(name); S.profiles.push(p); saveProfiles(); $("profNewName").value = "";
    switchProfile(p.id).then(() => { closeSheets(); openDrawer("sources"); document.querySelector('.lib-tabs [data-tab="brief"]')?.click(); });
    status(`New profile "${name}" created. Start with its brief: describe the project and give a few key papers.`);
  };
  $("profNameInput").addEventListener("change", (e) => { const v = e.target.value.trim(); if (!v) return; S.profile.name = v; saveProfiles(); renderProfileName(); renderProfiles(); });
  $("profSlug").addEventListener("change", (e) => {
    const v = slugify(e.target.value);
    if (S.profiles.some((p) => p !== S.profile && p.slug === v)) { alert("Another profile already uses that folder."); e.target.value = S.profile.slug; return; }
    S.profile.slug = v; S.profile.backedUp = null; S.profile.sources.forEach((s) => delete s.ghHash); S.profile.templates.forEach((t) => t.files.forEach((f) => delete f.gh));
    saveProfiles(); renderProfiles();
  });
  $("btnProfBackup").onclick = () => syncProfile(S.profile, { quiet: false });
  $("btnProfRestore").onclick = async () => {
    const box = $("profRestore"); box.innerHTML = `<div class="li"><div class="li-meta">Looking in GitHub\u2026</div></div>`;
    try {
      const list = await remoteProfiles();
      box.innerHTML = list.map((r) => `<div class="li"><div class="li-main"><div class="li-title">${esc(r.name)}</div><div class="li-meta">${r.sources} documents \u00b7 profiles/${esc(r.slug)}</div></div><div class="li-btns"><button data-restore="${escA(r.slug)}">Get</button></div></div>`).join("")
        || `<div class="li"><div class="li-meta">Every profile on GitHub is already on this device.</div></div>`;
    } catch (e) { box.innerHTML = `<div class="li"><div class="li-meta err">${esc(e.message)}</div></div>`; }
  };
  $("profRestore").addEventListener("click", (e) => { const s = e.target.dataset.restore; if (s) { $("profRestore").innerHTML = ""; closeSheets(); getRemoteProfile(s).catch((err) => status(err.message, true)); } });
  $("btnProfDelete").onclick = () => {
    if (S.profiles.length < 2) { alert("This is your only profile. Create another one first."); return; }
    if (!confirm(`Delete the profile "${S.profile.name}" from this device, with its chats, sources, manuscripts, experts and templates? A GitHub backup, if any, stays on GitHub.`)) return;
    const gone = S.profile; if (S.doc) closeDoc();
    gone.sources.forEach(forgetSource);
    S.profiles = S.profiles.filter((p) => p !== gone); saveProfiles(true);
    S.profile = null; switchProfile(S.profiles[0].id); renderProfiles();
  };
  addEventListener("pagehide", () => saveProfiles(true));
}
