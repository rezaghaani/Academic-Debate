/* Academic Debate: templates and file building.
   Each profile keeps its own PowerPoint, Word and LaTeX templates.
   - PowerPoint: slides are built inside your template, using its own layouts,
     so masters, theme colours, fonts and logos are kept.
   - Word: the report is written with your template's styles, page setup,
     headers and footers. Put {{CONTENT}} in the template to choose where the
     report goes; {{TITLE}}, {{DATE}} and {{PROFILE}} are filled in.
   - LaTeX: new manuscripts start from the template, and any manuscript can be
     moved onto a template's preamble. Class and style files are copied next to
     the manuscript in GitHub. */
"use strict";

let jszipReady;
function loadJSZip() {
  jszipReady ||= new Promise((res, rej) => { const s = document.createElement("script"); s.src = "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js"; s.onload = res; s.onerror = () => rej(new Error("Could not load the zip library.")); document.head.appendChild(s); });
  return jszipReady;
}
const xa = (tag, name) => { const m = tag.match(new RegExp("\\b" + name.replace(":", "\\:") + '="([^"]*)"')); return m ? m[1] : null; };
const escX = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const KIND_NAME = { pptx: "PowerPoint", docx: "Word", latex: "LaTeX" };
const tplOf = (kind) => S.profile.templates.filter((t) => t.kind === kind);
const defaultTpl = (kind) => S.profile.templates.find((t) => t.id === S.profile.defaults[kind]) || tplOf(kind)[0] || null;

// ================= template library =================
async function readPptxInfo(buf) {
  await loadJSZip();
  const zip = await JSZip.loadAsync(buf);
  if (!zip.file("ppt/presentation.xml")) throw new Error("This is not a PowerPoint file.");
  const names = [];
  for (const f of Object.keys(zip.files).filter((f) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(f)).sort((a, b) => +a.match(/\d+/)[0] - +b.match(/\d+/)[0])) {
    const x = await zip.file(f).async("string");
    names.push(xa(x.match(/<p:cSld[^>]*>/)?.[0] || "", "name") || f.split("/").pop());
  }
  return { layouts: names, notes: !!zip.file("ppt/notesMasters/notesMaster1.xml") };
}
async function readDocxInfo(buf) {
  await loadJSZip();
  const zip = await JSZip.loadAsync(buf);
  const doc = await zip.file("word/document.xml")?.async("string");
  if (!doc) throw new Error("This is not a Word file.");
  const styles = (await zip.file("word/styles.xml")?.async("string")) || "";
  const have = [...styles.matchAll(/<w:name w:val="([^"]*)"/g)].map((m) => m[1]);
  const want = ["Title", "heading 1", "heading 2", "heading 3", "List Bullet", "List Number", "Table Grid", "Caption", "Quote"];
  return { styles: want.filter((w) => have.some((h) => h.toLowerCase() === w.toLowerCase())), placeholder: doc.includes("{{CONTENT}}") };
}

async function addTemplates(kind, fileList) {
  const files = [...fileList];
  if (!files.length) return;
  try {
    if (kind === "latex") {
      let parts = [];
      for (const f of files) {
        if (/\.zip$/i.test(f.name)) {
          await loadJSZip();
          const zip = await JSZip.loadAsync(await f.arrayBuffer());
          for (const [name, e] of Object.entries(zip.files)) if (!e.dir && !/(^|\/)(__MACOSX|\.)/.test(name)) parts.push({ name: name.split("/").pop(), data: await e.async("arraybuffer") });
        } else parts.push({ name: f.name, data: await f.arrayBuffer() });
      }
      const dec = new TextDecoder();
      const main = parts.find((p) => /\.tex$/i.test(p.name) && /\\documentclass/.test(dec.decode(p.data)));
      if (!main) throw new Error("No .tex file with \\documentclass was found. Include the template's main .tex file.");
      const cls = dec.decode(main.data).match(/\\documentclass(\[[^\]]*\])?\{([^}]+)\}/)?.[2] || "";
      const name = files.length === 1 && /\.zip$/i.test(files[0].name) ? files[0].name.replace(/\.zip$/i, "") : main.name.replace(/\.tex$/i, "");
      addTpl({ kind, name, files: parts, info: { main: main.name, cls, count: parts.length } });
    } else {
      for (const f of files) {
        const data = await f.arrayBuffer();
        const info = kind === "pptx" ? await readPptxInfo(data) : await readDocxInfo(data);
        addTpl({ kind, name: f.name.replace(/\.(pptx|potx|docx|dotx)$/i, ""), files: [{ name: f.name, data }], info });
      }
    }
  } catch (e) { alert(e.message); }
}
function addTpl(t) {
  t.id = uid();
  S.profile.templates.push(t);
  if (!S.profile.defaults[t.kind]) S.profile.defaults[t.kind] = t.id;
  saveProfiles(); renderTemplates();
  status(`${KIND_NAME[t.kind]} template "${t.name}" added to ${S.profile.name}.`);
  if (ghReady()) syncTemplateToGitHub(t, S.profile).catch(() => {});
}
async function syncTemplateToGitHub(t, p) {
  const br = dataBranch(); await assertDataPrivate(); await ensureBranch(br, dataRepo());
  for (const f of t.files) if (!f.gh) { await putFileB64(`profiles/${p.slug}/templates/${t.kind}/${t.id}/${f.name}`, bufToB64(f.data), br, `${p.name}: template ${f.name}`, dataRepo()); f.gh = true; }
  saveProfiles();
}

function renderTemplates() {
  for (const kind of ["pptx", "docx", "latex"]) {
    const el = $("tpl-" + kind); if (!el) continue;
    const def = S.profile.defaults[kind];
    el.innerHTML = tplOf(kind).map((t) => {
      const meta = kind === "pptx" ? `${t.info.layouts.length} layouts: ${t.info.layouts.slice(0, 5).join(", ")}${t.info.layouts.length > 5 ? "\u2026" : ""}${t.info.notes ? "" : " \u00b7 no notes page (quotes go on a final slide)"}`
        : kind === "docx" ? `${t.info.styles.length ? "Styles: " + t.info.styles.join(", ") : "No standard styles found"}${t.info.placeholder ? " \u00b7 has {{CONTENT}}" : ""}`
        : `${t.info.cls ? "\\documentclass{" + t.info.cls + "}" : ""} \u00b7 ${t.info.count} file${t.info.count === 1 ? "" : "s"}`;
      return `<div class="li"><div class="li-main"><div class="li-title">${esc(t.name)} ${t.id === def ? `<span class="acc acc-full">Default</span>` : ""}</div>
        <div class="li-meta">${esc(meta)}</div>
        <div class="li-actions">${t.id === def ? "" : `<button data-tdef="${t.id}">Make default</button>`}${kind === "latex" ? `<button data-tnew="${t.id}">New manuscript</button>` : ""}<button class="del" data-tdel="${t.id}">Remove</button></div></div></div>`;
    }).join("") || `<div class="li"><div class="li-meta">None yet.</div></div>`;
  }
}

// ================= evidence helpers for files =================
function splitMarks(text) {
  const marks = [];
  const clean = text.replace(MARK_RE, (m, n1, q, n2) => { if (m === "[NO SOURCE]") marks.push({ none: true }); else marks.push({ n: +(n1 || n2), q: q || "" }); return ""; })
    .replace(/\s+([.,;:!?)])/g, "$1").replace(/\(\s*\)/g, "").replace(/\s{2,}/g, " ").trim();
  return { clean, marks };
}
function checkQuote(n, q) {
  const s = S.profile.sources.find((x) => x.n === n);
  if (!s) return { s, ok: false, label: "SOURCE MISSING" };
  if (!q) return { s, ok: false, label: "no quote given" };
  const hit = s.text ? locateQuote(s.text, q) : null;
  return { s, ok: !!hit, label: !s.text ? "source not read" : hit ? (hit.exact ? "checked" : "partly matched") : "NOT FOUND IN SOURCE" };
}
const srcShort = (s) => (s?.title || "").replace(/\s+/g, " ").slice(0, 60);

// ================= PowerPoint =================
function parseDeck(md) {
  const lines = md.replace(/\r/g, "").split("\n");
  const deck = { title: "", subtitle: "", slides: [] };
  let cur = null, start = lines.findIndex((l) => /^#\s/.test(l));
  if (start < 0) start = 0;
  for (let k = start; k < lines.length; k++) {
    const l = lines[k]; let m;
    if (/^#\s/.test(l) && !deck.title) { deck.title = l.replace(/^#\s+/, "").trim(); continue; }
    if (/^##\s/.test(l)) {
      let t = l.replace(/^##\s+/, ""); const sec = /^\[section\]\s*/i.test(t);
      cur = { kind: sec ? "section" : "content", title: t.replace(/^\[section\]\s*/i, "").trim(), bullets: [], table: [], notes: "" };
      deck.slides.push(cur); continue;
    }
    if (!cur) { if (l.trim() && !deck.subtitle && !/^[-*|>]/.test(l.trim())) deck.subtitle = l.trim(); continue; }
    if ((m = l.match(/^\s*(?:notes?|speaker notes)\s*:\s*(.*)$/i))) { cur.notes += m[1]; cur.inNotes = true; continue; }
    if (cur.inNotes && l.trim() && !/^\s*([-*\u2022]|\|)/.test(l)) { cur.notes += " " + l.trim(); continue; }
    if ((m = l.match(/^(\s*)[-*\u2022]\s+(.*)$/))) { cur.inNotes = false; cur.bullets.push({ lvl: m[1].replace(/\t/g, "  ").length >= 2 ? 1 : 0, text: m[2] }); continue; }
    if ((m = l.match(/^\s*!\[([^\]]*)\]\(fig:([\w-]+)\)/))) { cur.inNotes = false; cur.image = { caption: m[1], id: m[2] }; continue; }
    if (/^\s*\|/.test(l)) { cur.inNotes = false; if (/^\s*\|?\s*:?-{2,}/.test(l)) continue; cur.table.push(l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim())); continue; }
    if (l.trim()) cur.bullets.push({ lvl: 0, text: l.trim() });
  }
  return deck;
}
function pRuns(text, rpr = "") {
  return text.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/).filter(Boolean).map((part) => {
    const b = /^\*\*.*\*\*$/.test(part), i = !b && /^\*.*\*$/.test(part);
    const t = b ? part.slice(2, -2) : i ? part.slice(1, -1) : part;
    return `<a:r><a:rPr lang="en-GB"${b ? ' b="1"' : ""}${i ? ' i="1"' : ""} dirty="0"${rpr ? " " + rpr : ""}/><a:t>${escX(t)}</a:t></a:r>`;
  }).join("");
}
const aPara = (text, lvl = 0, rpr = "") => `<a:p>${lvl ? `<a:pPr lvl="${lvl}"/>` : ""}${pRuns(text, rpr) || '<a:endParaRPr lang="en-GB"/>'}</a:p>`;
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const GRP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
function phShape(id, phAttrs, paras, name) {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${escX(name)}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph${phAttrs}/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr><a:normAutofit/></a:bodyPr><a:lstStyle/>${paras}</p:txBody></p:sp>`;
}
function textBox(id, x, y, w, h, paras) {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Sources ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="b"><a:normAutofit/></a:bodyPr><a:lstStyle/>${paras}</p:txBody></p:sp>`;
}
function tableFrame(id, x, y, w, rows) {
  const cols = Math.max(...rows.map((r) => r.length)), cw = Math.floor(w / cols), rh = 370840;
  const cell = (t, head) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${pRuns(t, `sz="${rows.length > 8 ? 1100 : 1400}"${head ? ' b="1"' : ""}`) || '<a:endParaRPr lang="en-GB"/>'}</a:p></a:txBody><a:tcPr/></a:tc>`;
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cw * cols}" cy="${rh * rows.length}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr><a:tblGrid>${`<a:gridCol w="${cw}"/>`.repeat(cols)}</a:tblGrid>${rows.map((r, i) => `<a:tr h="${rh}">${Array.from({ length: cols }, (_, c) => cell(r[c] || "", i === 0)).join("")}</a:tr>`).join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

async function buildPptx(tpl, deck) {
  await loadJSZip();
  const zip = await JSZip.loadAsync(tpl.files[0].data);
  const rd = async (f) => (zip.file(f) ? zip.file(f).async("string") : null);
  let pres = await rd("ppt/presentation.xml"), presRels = await rd("ppt/_rels/presentation.xml.rels"), ct = await rd("[Content_Types].xml");
  const dropOverride = (part) => { ct = ct.replace(new RegExp(`<Override[^>]*PartName="/${part.replace(/[.]/g, "\\.")}"[^>]*/>`), ""); };

  // 1. remove the template's own slides (masters, layouts and theme stay)
  for (const rel of presRels.match(/<Relationship\b[^>]*\/>/g) || []) {
    if (!/relationships\/slide"/.test(rel)) continue;
    const path = "ppt/" + xa(rel, "Target").replace(/^\/?(ppt\/)?/, "");
    const relsPath = path.replace(/slides\/(slide\d+\.xml)$/, "slides/_rels/$1.rels");
    const srels = await rd(relsPath);
    for (const n of (srels || "").matchAll(/Target="[^"]*?(notesSlide\d+\.xml)"/g)) { zip.remove("ppt/notesSlides/" + n[1]); zip.remove("ppt/notesSlides/_rels/" + n[1] + ".rels"); dropOverride("ppt/notesSlides/" + n[1]); }
    zip.remove(path); zip.remove(relsPath); dropOverride(path);
    presRels = presRels.replace(rel, "");
  }
  pres = pres.replace(/<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>|<p:sldIdLst\/>/, "")
    .replace(/<p:ext uri="\{521415D9-36F7-43E2-AB2F-B90AF26B5E84\}">[\s\S]*?<\/p:ext>/, "")
    .replace(/<p:custShowLst>[\s\S]*?<\/p:custShowLst>/, "");

  // 2. read layouts and choose one for each kind of slide
  const sz = pres.match(/<p:sldSz[^>]*>/)[0], W = +xa(sz, "cx"), H = +xa(sz, "cy");
  const layouts = [];
  for (const f of Object.keys(zip.files).filter((f) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(f))) {
    const x = await rd(f);
    const phs = [...x.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)].map((m) => {
      const ph = m[0].match(/<p:ph\b([^>]*?)\/?>/); if (!ph) return null;
      const off = m[0].match(/<a:off x="(\d+)" y="(\d+)"\/>\s*<a:ext cx="(\d+)" cy="(\d+)"/);
      return { attrs: ph[1].replace(/\s*\/$/, ""), type: xa(ph[1], "type") || "obj", idx: +(xa(ph[1], "idx") || 0), box: off ? off.slice(1).map(Number) : null };
    }).filter(Boolean);
    layouts.push({ file: f, name: (xa(x.match(/<p:cSld[^>]*>/)?.[0] || "", "name") || "").toLowerCase(), phs });
  }
  const content = (l) => l.phs.filter((p) => p.type === "body" || p.type === "obj");
  const has = (l, t) => l.phs.some((p) => p.type === t);
  const pick = (...tests) => { for (const t of tests) { const l = layouts.find(t); if (l) return l; } return layouts[0]; };
  const L = {
    title: pick((l) => has(l, "ctrTitle"), (l) => /title slide/.test(l.name)),
    content: pick((l) => /title and content|^content|title, content/.test(l.name) && content(l).length === 1, (l) => has(l, "title") && content(l).length === 1, (l) => has(l, "title") && content(l).length),
    section: pick((l) => /section/.test(l.name), (l) => /title only/.test(l.name), (l) => has(l, "title") && !content(l).length),
    tableL: pick((l) => /title only/.test(l.name), (l) => has(l, "title") && !content(l).length, (l) => has(l, "title") && content(l).length === 1),
  };

  // 3. notes master (for speaker notes with the evidence)
  const notesMaster = Object.keys(zip.files).find((f) => /^ppt\/notesMasters\/notesMaster\d+\.xml$/.test(f));

  // 4. slide list: title, content slides, then a sources slide
  const cited = new Map();
  const slides = [{ kind: "title", title: deck.title || "Untitled", subtitle: deck.subtitle || `${S.profile.name} \u00b7 ${new Date().toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}`, bullets: [], table: [], notes: "" }, ...deck.slides];
  let problems = 0;
  const built = slides.map((sl) => {
    const ev = [];
    const clean = (t) => { const r = splitMarks(t); r.marks.forEach((m) => ev.push(m)); return r.clean; };
    const out = { ...sl, title: clean(sl.title || ""), subtitle: clean(sl.subtitle || ""), bullets: sl.bullets.map((b) => ({ ...b, text: clean(b.text) })), table: sl.table.map((r) => r.map(clean)) };
    const lines = [];
    for (const m of ev) {
      if (m.none) { lines.push("NO SOURCE given for one claim on this slide."); problems++; continue; }
      const c = checkQuote(m.n, m.q); if (c.s) cited.set(m.n, c.s);
      if (!c.ok) problems++;
      lines.push(`${c.s ? citeLabel(c.s) : "S" + m.n} [${c.label}] "${m.q}"${sourceDoi(c.s || {}) ? " doi:" + sourceDoi(c.s) : ""}`);
    }
    out.evidence = lines;
    out.srcNums = [...new Set(ev.filter((m) => !m.none).map((m) => m.n))];
    return out;
  });
  const srcList = [...cited.values()].sort(referenceSort);
  for (let i = 0; i < srcList.length; i += 6)
    built.push({ kind: "content", title: srcList.length > 6 ? `References (${i / 6 + 1})` : "References", bullets: srcList.slice(i, i + 6).map((s) => ({ lvl: 0, text: referenceEntry(s) })), table: [], notes: "", evidence: [], srcNums: [], small: true });
  if (!notesMaster) {
    const ev = built.flatMap((b, k) => b.evidence.map((e) => `Slide ${k + 1}: ${e}`));
    for (let i = 0; i < ev.length; i += 7) built.push({ kind: "content", title: "Evidence", bullets: ev.slice(i, i + 7).map((t) => ({ lvl: 0, text: t })), table: [], notes: "", evidence: [], srcNums: [], small: true });
  }

  // 5. write slides
  const ids = [];
  const newRels = [];
  built.forEach((sl, k) => {
    const n = k + 1;
    const fig = sl.image && (S.profile.figures || []).find((f) => f.id === sl.image.id);
    const lay = sl.kind === "title" ? L.title : sl.kind === "section" ? L.section : fig || (sl.table.length && !sl.bullets.length) ? L.tableL : L.content;
    const titlePh = lay.phs.find((p) => p.type === "ctrTitle") || lay.phs.find((p) => p.type === "title");
    const subPh = lay.phs.find((p) => p.type === "subTitle") || (sl.kind === "title" ? content(lay)[0] : null);
    const bodyPh = sl.kind === "title" ? null : content(lay).sort((a, b) => a.idx - b.idx)[0];
    let shapes = "", sid = 2;
    if (titlePh) shapes += phShape(sid++, titlePh.attrs, aPara(sl.title), "Title");
    if (sl.kind === "title" && subPh && sl.subtitle) shapes += phShape(sid++, subPh.attrs, aPara(sl.subtitle), "Subtitle");
    if (sl.kind === "section" && bodyPh && sl.bullets.length) shapes += phShape(sid++, bodyPh.attrs, sl.bullets.map((b) => aPara(b.text)).join(""), "Text");
    if (fig) {
      const bytes = Uint8Array.from(atob(fig.png.split(",")[1]), (c) => c.charCodeAt(0));
      const iw = (bytes[16] << 24 | bytes[17] << 16 | bytes[18] << 8 | bytes[19]) >>> 0, ih = (bytes[20] << 24 | bytes[21] << 16 | bytes[22] << 8 | bytes[23]) >>> 0;
      const bx = Math.round(W * 0.07), by = Math.round(H * 0.22), bw = Math.round(W * 0.86), bh = Math.round(H * 0.58);
      const sc = Math.min(bw / iw, bh / ih), w = Math.round(iw * sc), h = Math.round(ih * sc);
      zip.file(`ppt/media/adimg${n}.png`, bytes);
      shapes += `<p:pic><p:nvPicPr><p:cNvPr id="${sid++}" name="Figure"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdImg"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${bx + Math.round((bw - w) / 2)}" y="${by}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
      if (sl.image.caption) shapes += textBox(sid++, bx, by + h + Math.round(H * 0.015), bw, Math.round(H * 0.06), aPara(sl.image.caption, 0, 'sz="1200"'));
      if (sl.bullets.length) sl.notes = [sl.notes, ...sl.bullets.map((b) => b.text)].filter(Boolean).join(" ");
      sl._imgRel = `adimg${n}.png`;
    }
    if (sl.kind === "content" && sl.bullets.length && !fig) {
      const rpr = sl.small ? 'sz="1400"' : "";
      if (bodyPh) shapes += phShape(sid++, bodyPh.attrs, sl.bullets.map((b) => aPara(b.text, b.lvl, rpr)).join(""), "Content");
      else shapes += textBox(sid++, Math.round(W * 0.07), Math.round(H * 0.24), Math.round(W * 0.86), Math.round(H * 0.6), sl.bullets.map((b) => aPara((b.lvl ? "    \u2013 " : "\u2022 ") + b.text, 0, 'sz="1800"')).join(""));
    }
    if (sl.table.length) {
      const box = (bodyPh || content(L.content)[0])?.box;
      const top = sl.bullets.length ? Math.round(H * 0.62) : box ? box[1] : Math.round(H * 0.25);
      shapes += tableFrame(sid++, box ? box[0] : Math.round(W * 0.07), top, box ? box[2] : Math.round(W * 0.86), sl.table);
    }
    if (sl.srcNums.length) {
      const txt = "Sources: " + sl.srcNums.map((m) => { const s = S.profile.sources.find((x) => x.n === m); return s ? citeLabel(s) : "S" + m; }).join("; ");
      shapes += textBox(sid++, Math.round(W * 0.05), Math.round(H * 0.905), Math.round(W * 0.72), Math.round(H * 0.05), aPara(txt, 0, 'sz="900"'));
    }
    zip.file(`ppt/slides/slide${n}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:sld ${NS}><p:cSld><p:spTree>${GRP}${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`);
    let rels = `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/${lay.file.split("/").pop()}"/>`;
    if (sl._imgRel) { rels += `<Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${sl._imgRel}"/>`; if (!/Extension="png"/i.test(ct)) ct = ct.replace("<Default ", '<Default Extension="png" ContentType="image/png"/><Default '); }
    ct = ct.replace("</Types>", `<Override PartName="/ppt/slides/slide${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>`);
    const noteText = [sl.notes, sl.evidence.length ? "Evidence:" : "", ...sl.evidence].filter(Boolean);
    if (notesMaster && noteText.length) {
      rels += `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${n}.xml"/>`;
      zip.file(`ppt/notesSlides/notesSlide${n}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:notes ${NS}><p:cSld><p:spTree>${GRP}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${noteText.map((t) => aPara(t)).join("")}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`);
      zip.file(`ppt/notesSlides/_rels/notesSlide${n}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="../notesMasters/${notesMaster.split("/").pop()}"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${n}.xml"/></Relationships>`);
      ct = ct.replace("</Types>", `<Override PartName="/ppt/notesSlides/notesSlide${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/></Types>`);
    }
    zip.file(`ppt/slides/_rels/slide${n}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`);
    const rid = `rIdAD${n}`; ids.push(rid);
    newRels.push(`<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${n}.xml"/>`);
  });
  presRels = presRels.replace("</Relationships>", newRels.join("") + "</Relationships>");
  pres = pres.replace(/<p:sldSz\b/, `<p:sldIdLst>${ids.map((r, k) => `<p:sldId id="${256 + k}" r:id="${r}"/>`).join("")}</p:sldIdLst><p:sldSz`);
  ct = ct.replace("presentationml.template.main+xml", "presentationml.presentation.main+xml").replace("presentationml.slideshow.main+xml", "presentationml.presentation.main+xml");
  zip.file("ppt/presentation.xml", pres); zip.file("ppt/_rels/presentation.xml.rels", presRels); zip.file("[Content_Types].xml", ct);
  const app = await rd("docProps/app.xml");
  if (app) zip.file("docProps/app.xml", app.replace(/<Slides>\d+<\/Slides>/, `<Slides>${built.length}</Slides>`).replace(/<Notes>\d+<\/Notes>/, `<Notes>${notesMaster ? built.length : 0}</Notes>`));
  const blob = await zip.generateAsync({ type: "blob", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", compression: "DEFLATE" });
  return { blob, slides: built.length, problems, notes: !!notesMaster };
}

// ================= Word =================
async function buildDocx(tpl, md) {
  await loadJSZip();
  const zip = await JSZip.loadAsync(tpl.files[0].data);
  let doc = await zip.file("word/document.xml").async("string");
  const styles = (await zip.file("word/styles.xml")?.async("string")) || "";
  const sid = {};
  for (const m of styles.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    const name = m[2].match(/<w:name w:val="([^"]*)"/)?.[1];
    if (name) sid[(xa(m[1], "w:type") || "") + ":" + name.toLowerCase()] = xa(m[1], "w:styleId");
  }
  const P = (n) => sid["paragraph:" + n] || null;
  const tblStyle = sid["table:table grid"] || Object.entries(sid).find(([k]) => k.startsWith("table:") && k !== "table:normal table")?.[1];
  const runs = (text) => text.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`)/).filter(Boolean).map((part) => {
    const b = /^\*\*.*\*\*$/.test(part), i = !b && /^\*.*\*$/.test(part), c = /^`.*`$/.test(part);
    const t = b ? part.slice(2, -2) : i || c ? part.slice(1, -1) : part;
    return `<w:r>${b || i || c ? `<w:rPr>${b ? "<w:b/>" : ""}${i ? "<w:i/>" : ""}${c ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : ""}</w:rPr>` : ""}<w:t xml:space="preserve">${escX(t)}</w:t></w:r>`;
  }).join("");
  const para = (text, style, fallbackPrefix = "") => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}${runs((style ? "" : fallbackPrefix) + text)}</w:p>`;
  const table = (rows) => {
    const cols = Math.max(...rows.map((r) => r.length));
    return `<w:tbl><w:tblPr>${tblStyle ? `<w:tblStyle w:val="${tblStyle}"/>` : ""}<w:tblW w:w="5000" w:type="pct"/>${tblStyle ? "" : '<w:tblBorders><w:top w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/></w:tblBorders>'}<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid>${'<w:gridCol/>'.repeat(cols)}</w:tblGrid>${rows.map((r, i) => `<w:tr>${Array.from({ length: cols }, (_, c) => `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr><w:p>${runs(i === 0 ? `**${(r[c] || "").replace(/\*/g, "")}**` : r[c] || "")}</w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl><w:p/>`;
  };

  // markdown -> body xml, collecting evidence
  const evidence = []; let problems = 0;
  const take = (text) => {
    const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z(\[])/);
    return sentences.map((s) => { const r = splitMarks(s); r.marks.forEach((m) => evidence.push({ ...m, claim: r.clean })); const ns = [...new Set(r.marks.filter((m) => !m.none).map((m) => m.n))], cite = ns.length ? citeGroup(ns.map((n) => sourceByN(n) || { n, id: "x" + n })) : "";
      if (!cite) return r.clean;
      const end = r.clean.match(/[.!?:;]$/)?.[0] || "";
      return (end ? r.clean.slice(0, -1) : r.clean) + " " + cite + end; }).join(" ");
  };
  const lines = md.replace(/\r/g, "").split("\n");
  let i = lines.findIndex((l) => /^#\s/.test(l)); if (i < 0) i = 0;
  let title = "", xml = "", buf = [], tbl = [];
  const flush = () => { if (buf.length) { xml += para(take(buf.join(" ")), P("normal") ? null : null); buf = []; } if (tbl.length) { xml += table(tbl.map((r) => r.map(take))); tbl = []; } };
  for (; i < lines.length; i++) {
    const l = lines[i]; let m;
    if (!l.trim()) { flush(); continue; }
    if (/^\s*\|/.test(l)) { if (buf.length) { const b = buf; buf = []; xml += para(take(b.join(" "))); } if (!/^\s*\|?\s*:?-{2,}/.test(l)) tbl.push(l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim())); continue; }
    if (tbl.length) flush();
    if ((m = l.match(/^(#{1,4})\s+(.*)$/))) {
      flush(); const lv = m[1].length, t = take(m[2]);
      if (lv === 1 && !title) { title = splitMarks(m[2]).clean; xml += para(t, P("title") || P("heading 1")); }
      else xml += para(t, P("heading " + Math.max(1, lv - 1)) || P("heading 1"), "");
      continue;
    }
    if ((m = l.match(/^\s*[-*\u2022]\s+(.*)$/))) { flush(); xml += para(take(m[1]), P("list bullet"), "\u2022 "); continue; }
    if ((m = l.match(/^\s*(\d+)[.)]\s+(.*)$/))) { flush(); xml += para(take(m[2]), P("list number"), m[1] + ". "); continue; }
    if ((m = l.match(/^>\s?(.*)$/))) { flush(); xml += para(take(m[1]), P("quote") || P("intense quote"), ""); continue; }
    buf.push(l.trim());
  }
  flush();

  // evidence table and sources list
  if (evidence.length) {
    const rows = [["Claim", "Source", "Quote from the source", "Check"]];
    const cited = new Map();
    for (const e of evidence) {
      if (e.none) { rows.push([e.claim, "none", "", "NO SOURCE"]); problems++; continue; }
      const c = checkQuote(e.n, e.q); if (c.s) cited.set(e.n, c.s); if (!c.ok) problems++;
      rows.push([e.claim, c.s ? citeLabel(c.s) : `S${e.n}`, e.q ? `\u201c${e.q}\u201d` : "", c.label]);
    }
    xml += para("References", P("heading 1"));
    for (const s of [...cited.values()].sort(referenceSort)) xml += para(referenceEntry(s), P("bibliography") || null);
    xml += para("Evidence", P("heading 1")) + table(rows);
  }

  // place into the template body
  const open = doc.indexOf("<w:body>") + 8, close = doc.lastIndexOf("</w:body>");
  let body = doc.slice(open, close);
  const at = body.indexOf("{{CONTENT}}");
  if (at >= 0) {
    const ps = Math.max(body.lastIndexOf("<w:p ", at), body.lastIndexOf("<w:p>", at)), pe = body.indexOf("</w:p>", at) + 6;
    body = body.slice(0, ps) + xml + body.slice(pe);
  } else {
    const sp = body.lastIndexOf("<w:sectPr");
    body = xml + (sp >= 0 ? body.slice(sp) : "");
  }
  doc = doc.slice(0, open) + body + doc.slice(close);
  const date = new Date().toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
  const fill = (x) => x.replace(/\{\{TITLE\}\}/g, escX(title)).replace(/\{\{DATE\}\}/g, escX(date)).replace(/\{\{PROFILE\}\}/g, escX(S.profile.name));
  zip.file("word/document.xml", fill(doc));
  for (const f of Object.keys(zip.files).filter((f) => /^word\/(header|footer)\d*\.xml$/.test(f))) zip.file(f, fill(await zip.file(f).async("string")));
  let ct = await zip.file("[Content_Types].xml").async("string");
  zip.file("[Content_Types].xml", ct.replace("wordprocessingml.template.main+xml", "wordprocessingml.document.main+xml"));
  const blob = await zip.generateAsync({ type: "blob", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", compression: "DEFLATE" });
  return { blob, title, problems, claims: evidence.length };
}

// ================= LaTeX =================
const latexMain = (t) => new TextDecoder().decode(t.files.find((f) => f.name === t.info.main).data);
function mergeIntoTemplate(t, src) {
  const tsrc = latexMain(t);
  const tb = tsrc.indexOf("\\begin{document}"), sb = src.indexOf("\\begin{document}");
  if (tb < 0 || sb < 0) return null;
  let pre = tsrc.slice(0, tb);
  const cur = src.slice(0, sb);
  for (const cmd of ["title", "author", "date"]) {
    const v = preambleArg(cur, cmd); if (v == null) continue;
    const k = pre.search(new RegExp("\\\\" + cmd + "(\\[[^\\]]*\\])?\\s*\\{"));
    if (k >= 0) { const b = pre.indexOf("{", k); const e = readGroup(pre, b, "{", "}"); pre = pre.slice(0, b + 1) + v + pre.slice(e - 1); }
    else pre = pre.replace(/\s*$/, `\n\\${cmd}{${v}}\n`);
  }
  return pre + src.slice(sb);
}
function chooseLatexTemplate() {
  const list = tplOf("latex");
  if (!list.length) { modal(`<h3>No LaTeX template</h3><p class="muted">Add one under Templates (for example a journal's .cls file plus its main .tex, or a .zip of the whole template).</p><div class="row"><button class="primary" onclick="closeModal()">Done</button></div>`); return; }
  const def = defaultTpl("latex");
  modal(`<h3>Apply a LaTeX template</h3><p class="muted small">Replaces this manuscript's preamble with the template's, keeping your title, authors, date and all the text. Undo reverts it. Class and style files are copied next to the manuscript when it saves to GitHub.</p>
    <label>Template<select id="ltSel">${list.map((t) => `<option value="${t.id}" ${t === def ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label>
    <div class="row"><button class="ghost" onclick="closeModal()">Cancel</button><button id="ltOk" class="primary">Apply</button></div>`);
  $("ltOk").onclick = () => {
    const t = list.find((x) => x.id === $("ltSel").value); const out = mergeIntoTemplate(t, S.doc.src); closeModal();
    if (!out) { status("This manuscript has no \\begin{document}, so a template can't be applied.", true); return; }
    S.doc.templateId = t.id; S.doc.tplPushed = false; setDocSource(out); status(`Now using the "${t.name}" template. Undo reverts it.`);
  };
}
async function pushTemplateSupport(d) {
  const t = S.profiles.flatMap((p) => p.templates).find((x) => x.id === d.templateId);
  if (!t || d.tplPushed || !d.path) return;
  const dir = d.path.includes("/") ? d.path.replace(/[^/]*$/, "") : "";
  const br = cfg("ghSaveBranch") || "ai-workspace";
  for (const f of t.files) if (f.name !== t.info.main && /\.(cls|sty|bst|bbx|cbx|clo|def|cfg|png|jpg|jpeg|pdf|eps)$/i.test(f.name)) await putFileB64(dir + f.name, bufToB64(f.data), br, `Add template file ${f.name}`);
  d.tplPushed = true;
}

// ================= create (slides / Word) from the chat =================
function createPrompt(kind, tpl, instructions) {
  if (kind === "pptx") return `Make a slide deck from this conversation's kept answers and the shared sources, for the request below. Write ONLY the outline, in exactly this format, with nothing before or after it:

# Deck title
Optional subtitle line

## Slide title
- Bullet point
  - Sub-point
Notes: what the presenter says, in one short paragraph

Rules:
- Start a section divider slide with "## [section] Section name".
- A slide may hold a small Markdown table instead of bullets.
- At most 6 bullets per slide and about 12 words per bullet.
- Every fact or number carries its evidence marker [S#: "quote"]. The app turns markers into an author-year source line on the slide, puts the quotes in the speaker notes and adds a References slide.
- Don't add a references slide; the app adds one.
- The template "${tpl.name}" has these layouts: ${tpl.info.layouts.join(", ")}.${(S.profile.figures || []).length ? `
- Figures you can place, one per slide, on a line of its own as ![caption](fig:ID): ${S.profile.figures.slice(-12).map((f) => `fig:${f.id} (${f.caption})`).join("; ")}.` : ""}

Request: ${instructions || "A clear summary deck of the work so far."}`;
  return `Write a report from this conversation's kept answers and the shared sources, for the request below. Write ONLY the report in Markdown, starting with "# Title", with nothing before it.

Rules:
- Use ## and ### headings, paragraphs, bullet lists and Markdown tables.
- Every fact or number carries its evidence marker [S#: "quote"]. The app turns markers into author-year citations such as (Smith et al., 2021), adds the reference list and an Evidence table at the end, so don't write your own reference list.
- The report will be laid out with the Word template "${tpl.name}".

Request: ${instructions || "A clear written summary of the work so far."}`;
}

function openCreate() {
  const on = activeSides();
  modal(`<h3>Create a file</h3><p class="muted small">Drafts an outline from this chat's kept answers and ${esc(S.profile.name)}'s sources. You can edit the draft, then build the file with your template.</p>
    <div class="seg create-kind" role="group"><button data-k="pptx" class="toggle on">PowerPoint</button><button data-k="docx" class="toggle">Word report</button></div>
    <label>Template<select id="crTpl"></select></label>
    <div id="crNoTpl" class="acc-help hidden"></div>
    <label>What should it contain?<textarea id="crWhat" rows="3" style="min-height:0;font-family:inherit;font-size:14px" placeholder="For example: 10 slides for a 15-minute lab meeting on the attachment models we discussed"></textarea></label>
    <label>Drafted by<select id="crBy">${on.includes("claude") ? `<option value="claude">Claude</option>` : ""}${on.includes("gpt") ? `<option value="gpt">ChatGPT</option>` : ""}${on.length === 2 ? `<option value="both">Both, side by side</option><option value="debate" selected>Debate, then one agreed draft</option>` : ""}</select></label>
    <div class="row"><button class="ghost" onclick="closeModal()">Cancel</button><button id="crGo" class="primary">Draft</button></div>`);
  let kind = "pptx";
  const fill = () => {
    const list = tplOf(kind), def = defaultTpl(kind);
    $("crTpl").innerHTML = list.map((t) => `<option value="${t.id}" ${t === def ? "selected" : ""}>${esc(t.name)}</option>`).join("");
    $("crNoTpl").classList.toggle("hidden", !!list.length);
    $("crNoTpl").innerHTML = `No ${KIND_NAME[kind]} template in this profile yet. <button class="link-btn inline" style="margin:0" onclick="closeModal();renderTemplates();openDrawer('templates')">Add one in Templates</button>`;
    $("crGo").disabled = !list.length;
  };
  document.querySelectorAll(".create-kind button").forEach((b) => (b.onclick = () => { kind = b.dataset.k; document.querySelectorAll(".create-kind button").forEach((x) => x.classList.toggle("on", x === b)); fill(); }));
  fill();
  if (!on.length) { $("crGo").disabled = true; $("crNoTpl").classList.remove("hidden"); $("crNoTpl").textContent = "Turn on Claude, ChatGPT or both first."; }
  $("crGo").onclick = () => {
    const t = tplOf(kind).find((x) => x.id === $("crTpl").value); if (!t) return;
    const what = $("crWhat").value.trim(), by = $("crBy").value;
    closeModal();
    send(by === "debate" ? "debate" : "chat", { text: `${kind === "pptx" ? "Slides" : "Word report"} with "${t.name}"${what ? ": " + what : ""}`, mode: by === "debate" ? "debate" : by,
      create: { kind, templateId: t.id }, prompt: createPrompt(kind, t, what) });
  };
}

async function buildFromAnswer(t, text) {
  const tpl = S.profile.templates.find((x) => x.id === t.create.templateId) || defaultTpl(t.create.kind);
  if (!tpl) { status(`The ${KIND_NAME[t.create.kind]} template is no longer in this profile.`, true); return; }
  if (!tpl.files.every((f) => f.data)) { status(`The template "${tpl.name}" hasn't finished downloading from GitHub yet. Try Sync now in Profiles.`, true); return; }
  status("Building the file\u2026");
  try {
    const r = t.create.kind === "pptx" ? await buildPptx(tpl, parseDeck(text)) : await buildDocx(tpl, text);
    const title = t.create.kind === "pptx" ? parseDeck(text).title : r.title;
    const fname = `${slugify(title || S.profile.name)}.${t.create.kind}`;
    const a = document.createElement("a"); a.href = URL.createObjectURL(r.blob); a.download = fname; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    const warn = r.problems ? ` ${r.problems} claim${r.problems > 1 ? "s" : ""} could not be matched to a source quote; they are marked in the ${t.create.kind === "pptx" ? (r.notes ? "speaker notes" : "Evidence slides") : "Evidence table"}.` : "";
    status(`Downloaded ${fname}.${warn}`, !!r.problems);
    t.built = fname; saveConv();
    if (ghReady()) {
      const br = dataBranch(); assertDataPrivate().then(() => ensureBranch(br, dataRepo())).then(async () => putFileB64(`profiles/${S.profile.slug}/outputs/${fname}`, bufToB64(await r.blob.arrayBuffer()), br, `${S.profile.name}: ${fname}`, dataRepo())).catch(() => {});
    }
  } catch (e) { status("Could not build the file: " + e.message, true); }
}

function initTemplates() {
  renderTemplates();
  $("btnTemplates").onclick = () => { renderTemplates(); openDrawer("templates"); };
  $("btnCreate").onclick = openCreate;
  document.querySelectorAll("[data-tplup]").forEach((inp) => (inp.onchange = async (e) => { await addTemplates(e.target.dataset.tplup, e.target.files); e.target.value = ""; }));
  $("templates").addEventListener("click", (e) => {
    const d = e.target.dataset;
    if (d.tdef) { const t = S.profile.templates.find((x) => x.id === d.tdef); S.profile.defaults[t.kind] = t.id; saveProfiles(); renderTemplates(); }
    if (d.tdel) { const t = S.profile.templates.find((x) => x.id === d.tdel); if (!confirm(`Remove the template "${t.name}" from ${S.profile.name}?`)) return;
      S.profile.templates = S.profile.templates.filter((x) => x !== t); tomb(S.profile, t.id); if (S.profile.defaults[t.kind] === t.id) S.profile.defaults[t.kind] = tplOf(t.kind)[0]?.id || null; saveProfiles(); renderTemplates(); }
    if (d.tnew) { const t = S.profile.templates.find((x) => x.id === d.tnew); const doc = newDoc(latexMain(t)); doc.templateId = t.id; openDoc(doc.id); }
  });
}
