/* Academic Debate: skills for each model.
   A skill is a SKILL.md (name and description in its front matter, instructions
   below), optionally with reference files. Skills can be given to Claude, ChatGPT
   or both, in one profile or all profiles. Add them from a GitHub link (every
   SKILL.md in the repository or folder is found), or upload SKILL.md, .md or .zip.
   Skills are stored on this device and synced through GitHub, so every device
   has them. Scripts inside a skill cannot run in a browser; their written
   instructions are used. */
"use strict";

let skillsSaveT;
function saveSkills() { clearTimeout(skillsSaveT); skillsSaveT = setTimeout(() => idb.set("skills", { list: S.skills, deleted: S.skillsDeleted || [] }).catch(() => {}), 300); if (typeof scheduleSync === "function") scheduleSync(15000); }
async function loadSkills() {
  try { const d = await idb.get("skills"); S.skills = d?.list || []; S.skillsDeleted = d?.deleted || []; } catch { S.skills = []; S.skillsDeleted = []; }
}

function parseSkill(text, fallbackName) {
  const fm = text.match(/^﻿?---\s*\n([\s\S]*?)\n---\s*\n?/);
  const meta = {};
  if (fm) for (const line of fm[1].split("\n")) { const m = line.match(/^([A-Za-z_-]+)\s*:\s*(.*)$/); if (m) meta[m[1].toLowerCase()] = m[2].replace(/^["']|["']$/g, "").trim(); }
  const body = fm ? text.slice(fm[0].length) : text;
  return { name: meta.name || fallbackName || "Untitled skill", description: meta.description || (body.match(/^[^#\n].{20,200}/m)?.[0] || "").trim(), body: body.trim() };
}
const skillFor = (k) => k.for === "claude" ? "Claude only" : k.for === "gpt" ? "ChatGPT only" : "Both models";

function activeSkills(side) {
  return S.skills.filter((k) => k.on !== false && (k.for === "both" || k.for === side) && (k.scope === "all" || k.scope === S.profile.id));
}
// Small sets go in whole; large sets go in as a menu, with the most relevant skills in full.
function skillsBlock(side, t) {
  if (!side) return "";
  const list = activeSkills(side); if (!list.length) return "";
  const who = side === "gpt" ? "ChatGPT" : "Claude";
  const full = (k) => `<skill name="${esc(k.name)}" for="${k.for === "both" ? "both assistants" : who + " only"}">\n${k.body.slice(0, 30000)}${(k.refs || []).map((r) => `\n<reference file="${esc(r.name)}">\n${r.text.slice(0, 12000)}\n</reference>`).join("")}\n</skill>`;
  const size = list.reduce((a, k) => a + Math.min(k.body.length, 30000) + (k.refs || []).reduce((b, r) => b + Math.min(r.text.length, 12000), 0), 0);
  let inner;
  if (size <= 45000) inner = list.map(full).join("\n");
  else {
    const q = new Set(tokens([t?.user, t?.target?.text, t?.prompt?.slice(0, 2000)].filter(Boolean).join(" ")));
    const ranked = list.map((k) => ({ k, s: tokens(k.name + " " + k.description).reduce((a, w) => a + (q.has(w) ? 1 : 0), 0) })).sort((a, b) => b.s - a.s);
    const pick = ranked.filter((x) => x.s > 0).slice(0, 3).map((x) => x.k);
    inner = `Available skills (the most relevant are given in full below):\n${list.map((k) => `- ${k.name}: ${k.description}`).join("\n")}\n${pick.map(full).join("\n")}`;
  }
  return `\n\n<skills given_to="${who}">\n${inner}\n</skills>\nFollow a skill's instructions whenever it applies to the researcher's request. Skills that mention scripts or tools you don't have: follow the written guidance only.`;
}

// ---------- import ----------
function parseGitHubUrl(url) {
  const m = String(url).trim().match(/github\.com\/([^/\s]+)\/([^/\s#?]+)(?:\/(?:tree|blob)\/([^/\s]+)(?:\/([^\s#?]*))?)?/i);
  return m ? { owner: m[1], repo: m[2].replace(/\.git$/, ""), branch: m[3] || null, path: (m[4] || "").replace(/\/?SKILL\.md$/i, "").replace(/\/$/, "") } : null;
}
async function ghPublic(path) {
  const tries = cfg("ghToken") ? [{ authorization: "Bearer " + cfg("ghToken") }, {}] : [{}];
  let last;
  for (const h of tries) {
    const r = await fetch("https://api.github.com" + path, { headers: { accept: "application/vnd.github+json", ...h } });
    if (r.ok) return r.json();
    last = r.status;
    if (![401, 403, 404].includes(r.status)) break;
  }
  throw new Error(last === 404 ? "Repository or folder not found (private repositories need a token with access)." : last === 403 ? "GitHub rate limit reached; try again in an hour or add your token in Settings." : "GitHub error " + last);
}
async function ghRawText(owner, repo, branch, path) {
  const r = await fetch(`https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(branch)}/${encodePath(path)}`);
  if (r.ok) return r.text();
  const d = await ghPublic(`/repos/${owner}/${repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(branch)}`);
  return new TextDecoder().decode(Uint8Array.from(atob(d.content.replace(/\n/g, "")), (c) => c.charCodeAt(0)));
}
async function findSkillsInGitHub(url) {
  const g = parseGitHubUrl(url);
  if (!g) throw new Error("That doesn't look like a GitHub link, e.g. https://github.com/owner/repo or a folder inside it.");
  const branch = g.branch || (await ghPublic(`/repos/${g.owner}/${g.repo}`)).default_branch;
  const tree = await ghPublic(`/repos/${g.owner}/${g.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
  const files = tree.tree.filter((x) => x.type === "blob" && (!g.path || x.path === g.path || x.path.startsWith(g.path + "/")));
  const skillFiles = files.filter((x) => /(^|\/)SKILL\.md$/i.test(x.path));
  return { g: { ...g, branch }, files, found: skillFiles.map((x) => ({ path: x.path, dir: x.path.replace(/\/?SKILL\.md$/i, "") })) };
}
async function importFromGitHub(g, files, picks, assign) {
  const out = [];
  for (const f of picks) {
    const text = await ghRawText(g.owner, g.repo, g.branch, f.path);
    const sk = parseSkill(text, f.dir.split("/").pop());
    const refs = [];
    for (const x of files.filter((x) => x.path !== f.path && x.path.startsWith(f.dir ? f.dir + "/" : "") && /\.(md|txt)$/i.test(x.path) && !/(^|\/)SKILL\.md$/i.test(x.path)).slice(0, 6)) {
      if (f.dir === "" && x.path.includes("/")) continue;
      try { refs.push({ name: x.path.slice(f.dir ? f.dir.length + 1 : 0), text: (await ghRawText(g.owner, g.repo, g.branch, x.path)).slice(0, 20000) }); } catch {}
    }
    const url = `https://github.com/${g.owner}/${g.repo}/tree/${g.branch}/${f.dir}`;
    out.push(upsertSkill({ ...sk, refs, url, repo: `${g.owner}/${g.repo}`, path: f.path, branch: g.branch, ...assign }));
  }
  return out;
}
function upsertSkill(k) {
  const ex = S.skills.find((x) => (k.path && x.path === k.path && x.repo === k.repo) || (!k.path && x.name === k.name && x.for === k.for));
  const now = Date.now();
  if (ex) { Object.assign(ex, k, { id: ex.id, for: ex.for, scope: ex.scope, on: ex.on, updatedAt: now }); return ex; }
  const n = { id: uid(), on: true, for: "both", scope: "all", refs: [], ...k, added: now, updatedAt: now };
  S.skills.push(n); return n;
}
async function importSkillFiles(fileList, assign) {
  const files = [...fileList]; let n = 0;
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      await loadJSZip();
      const zip = await JSZip.loadAsync(await f.arrayBuffer());
      const entries = Object.entries(zip.files).filter(([p, e]) => !e.dir && !/(^|\/)(__MACOSX|\.)/.test(p));
      const skillPaths = entries.filter(([p]) => /(^|\/)SKILL\.md$/i.test(p));
      for (const [p] of skillPaths) {
        const dir = p.replace(/\/?SKILL\.md$/i, "");
        const sk = parseSkill(await zip.file(p).async("string"), dir.split("/").pop() || f.name.replace(/\.zip$/i, ""));
        const refs = [];
        for (const [q, e] of entries) if (q !== p && (dir ? q.startsWith(dir + "/") : !q.includes("/")) && /\.(md|txt)$/i.test(q) && refs.length < 6) refs.push({ name: q.slice(dir ? dir.length + 1 : 0), text: (await e.async("string")).slice(0, 20000) });
        upsertSkill({ ...sk, refs, file: f.name + (dir ? "/" + dir : ""), ...assign }); n++;
      }
    } else if (/\.(md|txt)$/i.test(f.name)) {
      upsertSkill({ ...parseSkill(await f.text(), f.name.replace(/\.(md|txt)$/i, "").replace(/^SKILL$/i, "Skill")), file: f.name, ...assign }); n++;
    }
  }
  return n;
}

// ---------- UI ----------
function renderSkills() {
  const box = $("skillList"); if (!box) return;
  const p = S.profile;
  box.innerHTML = S.skills.map((k) => `<div class="li${k.on === false ? " off" : ""}"><input type="checkbox" data-kon="${k.id}" ${k.on !== false ? "checked" : ""} aria-label="Use this skill">
    <div class="li-main"><div class="li-title">${esc(k.name)}</div>
      <div class="li-sub">${esc((k.description || "").slice(0, 200))}</div>
      <div class="skill-ctl">
        <select data-kfor="${k.id}"><option value="both" ${k.for === "both" ? "selected" : ""}>Both models</option><option value="claude" ${k.for === "claude" ? "selected" : ""}>Claude only</option><option value="gpt" ${k.for === "gpt" ? "selected" : ""}>ChatGPT only</option></select>
        <select data-kscope="${k.id}"><option value="all" ${k.scope === "all" ? "selected" : ""}>All profiles</option><option value="${p.id}" ${k.scope === p.id ? "selected" : ""}>Only ${esc(p.name)}</option>${k.scope !== "all" && k.scope !== p.id ? `<option value="${esc(k.scope)}" selected>Only ${esc(S.profiles.find((x) => x.id === k.scope)?.name || "another profile")}</option>` : ""}</select>
      </div>
      <div class="li-meta">${k.repo ? `<a href="${escA(k.url)}" target="_blank" rel="noopener">${esc(k.repo)}</a>` : esc(k.file || "uploaded")}${(k.refs || []).length ? ` · ${k.refs.length} reference file${k.refs.length > 1 ? "s" : ""}` : ""} · ${Math.round(k.body.length / 1000) || 1}k characters</div>
      <div class="li-actions"><button data-kview="${k.id}">View</button>${k.repo ? `<button data-kupd="${k.id}">Update from GitHub</button>` : ""}<button class="del" data-kdel="${k.id}">Remove</button></div>
    </div></div>`).join("") || `<div class="li"><div class="li-meta">No skills yet. Paste a GitHub link or upload a SKILL.md above.</div></div>`;
  const c = activeSkills("claude").length, g = activeSkills("gpt").length;
  $("skillSummary").textContent = `In ${p.name}: ${c} skill${c === 1 ? "" : "s"} for Claude, ${g} for ChatGPT.`;
}
function assignFromForm() { return { for: $("skFor").value, scope: $("skScope").value === "profile" ? S.profile.id : "all" }; }

function initSkills() {
  $("btnSkills").onclick = () => { renderSkills(); openDrawer("skills"); };
  $("skFind").onclick = async () => {
    const url = $("skUrl").value.trim(); if (!url) return;
    const out = $("skFound"); out.innerHTML = `<div class="li"><div class="li-meta">Looking for SKILL.md files…</div></div>`;
    try {
      const r = await findSkillsInGitHub(url);
      if (!r.found.length) { out.innerHTML = `<div class="li"><div class="li-meta">No SKILL.md files found there.</div></div>`; return; }
      out.innerHTML = r.found.map((f, i) => `<label class="li sk-pick"><input type="checkbox" data-i="${i}" checked><div class="li-main"><div class="li-title">${esc(f.dir || r.g.repo)}</div><div class="li-meta">${esc(f.path)}</div></div></label>`).join("")
        + `<div class="row-btns"><button id="skImport" class="btn btn-primary">Import ${r.found.length} skill${r.found.length > 1 ? "s" : ""}</button></div>`;
      $("skImport").onclick = async () => {
        const picks = r.found.filter((_, i) => out.querySelector(`input[data-i="${i}"]`).checked);
        $("skImport").disabled = true; $("skImport").textContent = "Importing…";
        try { const done = await importFromGitHub(r.g, r.files, picks, assignFromForm()); saveSkills(); renderSkills(); out.innerHTML = ""; $("skUrl").value = ""; status(`Imported ${done.length} skill${done.length > 1 ? "s" : ""} from ${r.g.owner}/${r.g.repo}.`); }
        catch (e) { out.innerHTML = `<div class="li"><div class="li-meta err">${esc(e.message)}</div></div>`; }
      };
    } catch (e) { out.innerHTML = `<div class="li"><div class="li-meta err">${esc(e.message)}</div></div>`; }
  };
  $("skFiles").onchange = async (e) => { const n = await importSkillFiles(e.target.files, assignFromForm()); e.target.value = ""; saveSkills(); renderSkills(); status(n ? `Added ${n} skill${n > 1 ? "s" : ""}.` : "No SKILL.md found in that file.", !n); };
  $("skillList").addEventListener("change", (e) => {
    const d = e.target.dataset, k = S.skills.find((x) => x.id === (d.kon || d.kfor || d.kscope)); if (!k) return;
    if (d.kon) k.on = e.target.checked; if (d.kfor) k.for = e.target.value; if (d.kscope) k.scope = e.target.value;
    k.updatedAt = Date.now(); saveSkills(); renderSkills();
  });
  $("skillList").addEventListener("click", async (e) => {
    const d = e.target.dataset;
    if (d.kdel) { const k = S.skills.find((x) => x.id === d.kdel); if (!confirm(`Remove the skill "${k.name}" from every profile and device?`)) return; S.skills = S.skills.filter((x) => x !== k); (S.skillsDeleted ||= []).push({ id: k.id, at: Date.now() }); saveSkills(); renderSkills(); }
    if (d.kview) { const k = S.skills.find((x) => x.id === d.kview); modal(`<h3>${esc(k.name)}</h3><p class="muted small">${esc(skillFor(k))} · ${esc(k.description || "")}</p><textarea readonly></textarea><div class="row"><button class="primary" onclick="closeModal()">Done</button></div>`); $("modalBody").querySelector("textarea").value = k.body + (k.refs || []).map((r) => `\n\n----- ${r.name} -----\n${r.text}`).join(""); }
    if (d.kupd) {
      const k = S.skills.find((x) => x.id === d.kupd); e.target.textContent = "Updating…";
      try { const [owner, repo] = k.repo.split("/"); const r = await findSkillsInGitHub(`https://github.com/${owner}/${repo}/tree/${k.branch}/${k.path.replace(/\/?SKILL\.md$/i, "")}`); const f = r.found.find((x) => x.path === k.path) || r.found[0]; if (!f) throw new Error("The skill is no longer in that repository.");
        await importFromGitHub(r.g, r.files, [f], { for: k.for, scope: k.scope }); saveSkills(); renderSkills(); status(`Updated "${k.name}".`); }
      catch (err) { status(err.message, true); renderSkills(); }
    }
  });
}
