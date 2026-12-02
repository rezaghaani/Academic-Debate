/* Academic Debate: manuscript editor.
   LaTeX source is split into blocks. Each block is shown as formatted text.
   Editing a block rewrites only that block's LaTeX; untouched blocks keep their
   exact source. Equations, figures, tables and unknown environments are locked
   blocks: click one to edit its LaTeX directly. */
"use strict";

// ================= LaTeX parsing =================
const HEAD_RE = /^\\(part|chapter|section|subsection|subsubsection|paragraph)(\*?)\s*(\[[^\]]*\])?\s*\{/;
const BLOCK_CMDS = /^\\(maketitle|tableofcontents|listoffigures|listoftables|bibliography|bibliographystyle|printbibliography|input|include|appendix|newpage|clearpage|pagebreak|vspace\*?|vfill|bigskip|medskip|smallskip|label|newcommand|renewcommand|setcounter|addcontentsline|thispagestyle|pagestyle|onecolumn|twocolumn|FloatBarrier|balance)(?![a-zA-Z])/;
const MATH_ENVS = /^(equation|align|gather|multline|eqnarray|displaymath|flalign|alignat)\*?$/;
const TEXT_ENVS = /^(abstract|theorem|lemma|proposition|corollary|definition|remark|example|proof|quote|quotation|claim|conjecture|note|assumption|hypothesis|center|flushleft|flushright|keywords)\*?$/;
const LIST_ENVS = /^(itemize|enumerate)$/;

function readGroup(s, i, open, close) {
  let d = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === "\\") { j++; continue; }
    if (c === open) d++;
    else if (c === close) { d--; if (!d) return j + 1; }
  }
  return s.length;
}
const lineEnd = (s, i) => { const n = s.indexOf("\n", i); return n < 0 ? s.length : n; };

function envEnd(s, i, name) {
  const b = "\\begin{" + name + "}", e = "\\end{" + name + "}";
  let d = 0, j = i;
  while (j < s.length) {
    const nb = s.indexOf(b, j), ne = s.indexOf(e, j);
    if (ne < 0) return s.length;
    if (nb >= 0 && nb < ne) { d++; j = nb + b.length; }
    else { d--; j = ne + e.length; if (d <= 0) return j; }
  }
  return s.length;
}

function blockEnd(s, i) {
  const r = s.slice(i, i + 300);
  if (r[0] === "%") {
    let j = i;
    for (;;) { j = lineEnd(s, j); const k = s.slice(j).match(/^\n[ \t]*/); if (k && s[j + k[0].length] === "%") j += k[0].length; else return j; }
  }
  let m = r.match(/^\\begin\{([^}]+)\}/);
  if (m) return envEnd(s, i, m[1]);
  if (r.startsWith("\\[")) { const k = s.indexOf("\\]", i + 2); return k < 0 ? s.length : k + 2; }
  if (r.startsWith("$$")) { const k = s.indexOf("$$", i + 2); return k < 0 ? s.length : k + 2; }
  m = r.match(HEAD_RE);
  if (m) { let j = readGroup(s, i + m[0].length - 1, "{", "}"); const lab = s.slice(j).match(/^[ \t]*\\label\{[^}]*\}/); if (lab) j += lab[0].length; return j; }
  if (BLOCK_CMDS.test(r)) return lineEnd(s, i);
  let j = i;
  for (;;) {
    const n = s.indexOf("\n", j);
    if (n < 0) return s.length;
    const rest = s.slice(n + 1);
    if (/^[ \t]*(\n|$)/.test(rest)) return n;
    const t = rest.replace(/^[ \t]*/, "");
    if (/^\\begin\{(?!math\})/.test(t) || t.startsWith("\\[") || t.startsWith("$$") || HEAD_RE.test(t) || t.startsWith("\\end{document}") || BLOCK_CMDS.test(t) && !/^\\label/.test(t)) return n;
    j = n + 1;
  }
}

function kindOf(src) {
  if (src[0] === "%") return "comment";
  const m = src.match(/^\\begin\{([^}]+)\}/);
  if (m) {
    const n = m[1];
    if (MATH_ENVS.test(n)) return "math";
    if (LIST_ENVS.test(n)) return /\\begin\{(itemize|enumerate|description)\}[\s\S]*\\begin\{(itemize|enumerate|description)\}/.test(src) || /\\item\s*\[/.test(src) ? "env" : "list";
    if (/^(figure|wrapfigure|SCfigure)\*?$/.test(n)) return "figure";
    if (/^(table|longtable)\*?$/.test(n)) return "table";
    if (TEXT_ENVS.test(n)) return "textenv";
    return "env";
  }
  if (src.startsWith("\\[") || src.startsWith("$$")) return "math";
  if (HEAD_RE.test(src)) return "heading";
  if (BLOCK_CMDS.test(src)) return "cmd";
  return "para";
}

function parseDoc(src) {
  let pre = "", body = src, post = "";
  const bd = src.indexOf("\\begin{document}");
  if (bd >= 0) {
    const ed = src.lastIndexOf("\\end{document}");
    pre = src.slice(0, bd + 16);
    body = ed > bd ? src.slice(bd + 16, ed) : src.slice(bd + 16);
    post = ed > bd ? src.slice(ed) : "";
  }
  const lead = body.match(/^\s*/)[0];
  const blocks = [];
  let i = lead.length;
  while (i < body.length) {
    let end = blockEnd(body, i);
    if (end <= i) end = i + 1;
    const sep = body.slice(end).match(/^\s*/)[0];
    const s = body.slice(i, end);
    blocks.push({ src: s, sep, kind: kindOf(s) });
    i = end + sep.length;
  }
  return { pre, lead, blocks, post };
}
const buildSrc = (d) => d.pre + d.lead + d.blocks.map((b) => b.src + b.sep).join("") + d.post;

// ================= inline LaTeX -> HTML =================
const FMT = { textbf: "b", textit: "i", emph: "i", textsl: "i", underline: "u", texttt: "code", textsc: "span", textsf: "span", textrm: "span", textup: "span", mbox: "span" };
const CITE = /^(cite|citep|citet|citealp|citealt|citeauthor|citeyear|parencite|textcite|autocite|footcite|nocite|Cite|Citep|Citet)$/;
// \cite{S11} and \cite{smith2021cerium} both show as author-year from the library, or from the .bib file
function citeChip(cmd, list) {
  const keys = list.split(",").map((k) => k.trim()).filter(Boolean), narrative = /^(citet|textcite|Citet)$/.test(cmd);
  const parts = keys.map((k) => {
    const s = sourceByKey(k);
    if (s && citeMap(S.profile).has(s.id)) return { k, label: citeLabel(s, { narrative }), doi: sourceDoi(s) };
    const b = ED.bib?.get(k);
    if (b?.author) { const fam = b.author.split(/\s+and\s+/i).map((a) => (a.includes(",") ? a.split(",")[0] : a.trim().split(/\s+/).pop()).trim()); const who = fam.length === 1 ? fam[0] : fam.length === 2 ? `${fam[0]} and ${fam[1]}` : `${fam[0]} et al.`; return { k, label: narrative ? `${who} (${b.year})` : `${who}, ${b.year}`, doi: b.doi }; }
    return { k, label: s ? "S" + s.n : k, unknown: !s };
  });
  if (cmd === "nocite") return { text: "", title: "" };
  const text = narrative ? parts.map((x) => x.label).join("; ") : "(" + parts.map((x) => x.label).join("; ") + ")";
  return { text, unknown: parts.some((x) => x.unknown), title: "Citation: " + parts.map((x) => x.k + (x.doi ? " (doi " + x.doi + ")" : x.unknown ? " (not in the library or the .bib file)" : "")).join(", ") };
}
const REF = /^(ref|eqref|autoref|cref|Cref|pageref|nameref|vref)$/;
const SYM = { ldots: "…", dots: "…", textendash: "–", textemdash: "—", LaTeX: "LaTeX", TeX: "TeX", textbackslash: "\\",
  textasciitilde: "~", textasciicircum: "^", S: "§", P: "¶", copyright: "©", textregistered: "®", texttrademark: "™",
  textdegree: "°", pounds: "£", euro: "€", textbar: "|", textless: "<", textgreater: ">", ie: "i.e.", eg: "e.g.", etal: "et al." };
const escA = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const atom = (src, html, cls, title) =>
  `<span class="ax ${cls}" contenteditable="false" data-src="${escA(src)}"${title ? ` title="${escA(title)}"` : ""}>${html}</span>`;
function katexHtml(tex, display) {
  try { return katex.renderToString(tex, { displayMode: display, throwOnError: false, strict: false }); }
  catch { return esc(tex); }
}

function inline(s) {
  let out = "", txt = "", i = 0;
  const flush = () => { if (txt) { out += esc(txt); txt = ""; } };
  while (i < s.length) {
    const c = s[i];
    if (c === "\\") {
      const nx = s[i + 1];
      if (nx && "%&_#${}".includes(nx)) { txt += nx; i += 2; continue; }
      if (nx === "\\") { flush(); let j = i + 2; j += s.slice(j).match(/^\*?(\[[^\]]*\])?/)[0].length; out += atom(s.slice(i, j), "<br>", "ax-br"); i = j; continue; }
      if (nx && ",; !:/@".includes(nx)) { flush(); out += atom(s.slice(i, i + 2), " ", "ax-sp"); i += 2; continue; }
      const m = s.slice(i + 1).match(/^[a-zA-Z@]+\*?/);
      if (!m) { txt += c; i++; continue; }
      flush();
      const name = m[0].replace("*", "");
      const j = i + 1 + m[0].length;
      if (FMT[name] && s[j] === "{") {
        const e = readGroup(s, j, "{", "}"); const tag = FMT[name];
        out += `<${tag} data-cmd="${m[0]}" class="f-${name}">${inline(s.slice(j + 1, e - 1))}</${tag}>`; i = e; continue;
      }
      const args = []; let k = j;
      while (k < s.length) {
        if (s[k] === "{") { const e = readGroup(s, k, "{", "}"); args.push(s.slice(k + 1, e - 1)); k = e; }
        else if (s[k] === "[") { k = readGroup(s, k, "[", "]"); }
        else break;
      }
      if (!args.length && /^[a-zA-Z]/.test(m[0]) && s[k] === " " && SYM[name] !== undefined) {} // keep the space as text
      const src = s.slice(i, k);
      let html, cls = "ax-cmd", title;
      if (CITE.test(name)) { const c = citeChip(name, args.at(-1) || ""); html = esc(c.text); cls = "ax-cite" + (c.unknown ? " ax-cite-unknown" : ""); title = c.title; }
      else if (REF.test(name)) { html = (name === "eqref" ? "(" : "") + esc(args[0] || "?") + (name === "eqref" ? ")" : ""); cls = "ax-ref"; title = "Reference to " + (args[0] || ""); }
      else if (name === "label" || name === "noindent" || name === "centering" || name === "par" || name === "index" || name === "nopagebreak") { html = ""; cls = "ax-hide"; }
      else if (name === "footnote") { html = "<sup>*</sup>"; cls = "ax-fn"; title = args[0] || ""; }
      else if (name === "url") { html = esc(args[0] || ""); cls = "ax-url"; }
      else if (name === "href") { html = inline(args[1] || ""); cls = "ax-url"; title = args[0]; }
      else if (SYM[name] !== undefined) { html = esc(SYM[name]); cls = "ax-sym"; }
      else { html = esc(src.length > 42 ? src.slice(0, 40) + "…" : src); title = "LaTeX command (edit in the LaTeX view)"; }
      out += atom(src, html, cls, title);
      i = k; continue;
    }
    if (c === "$") {
      flush();
      const d = s[i + 1] === "$" ? "$$" : "$";
      let k = i + d.length;
      while (k < s.length) { if (s[k] === "\\") { k += 2; continue; } if (s.startsWith(d, k)) break; k++; }
      const e = Math.min(s.length, k + d.length);
      out += atom(s.slice(i, e), katexHtml(s.slice(i + d.length, k), d === "$$"), "ax-math");
      i = e; continue;
    }
    if (c === "%") { flush(); let e = lineEnd(s, i); if (e < s.length) e++; out += atom(s.slice(i, e), "", "ax-hide"); i = e; continue; }
    if (c === "{") { flush(); const e = readGroup(s, i, "{", "}"); out += atom(s.slice(i, e), inline(s.slice(i + 1, e - 1)), "ax-grp"); i = e; continue; }
    if (c === "~") { txt += " "; i++; continue; }
    if (s.startsWith("``", i)) { txt += "“"; i += 2; continue; }
    if (s.startsWith("''", i)) { txt += "”"; i += 2; continue; }
    if (c === "`") { txt += "‘"; i++; continue; }
    if (s.startsWith("---", i)) { txt += "—"; i += 3; continue; }
    if (s.startsWith("--", i)) { txt += "–"; i += 2; continue; }
    if (c === "\n") { txt += " "; i++; while (s[i] === " " || s[i] === "\t") i++; continue; }
    txt += c; i++;
  }
  flush();
  return out;
}

// ================= HTML -> LaTeX =================
const TXT_MAP = { "\\": "\\textbackslash{}", "%": "\\%", "&": "\\&", "#": "\\#", "_": "\\_", "$": "\\$", "{": "\\{", "}": "\\}",
  "~": "\\textasciitilde{}", "^": "\\textasciicircum{}", " ": "~", "“": "``", "”": "''", "‘": "`", "—": "---", "–": "--" };
function escText(t) { let o = ""; for (const ch of t) o += TXT_MAP[ch] ?? ch; return o; }
function ser(node) {
  let o = "";
  node.childNodes.forEach((n) => {
    if (n.nodeType === 3) { o += escText(n.nodeValue); return; }
    if (n.nodeType !== 1) return;
    if (n.dataset && n.dataset.src != null) { o += n.dataset.src; return; }
    const tag = n.tagName;
    if (tag === "BR") { if (n.nextSibling) o += "\n\n"; return; }
    const inner = ser(n);
    if (n.dataset?.cmd) { if (inner) o += `\\${n.dataset.cmd}{${inner}}`; return; }
    if (tag === "B" || tag === "STRONG") { if (inner) o += `\\textbf{${inner}}`; }
    else if (tag === "I" || tag === "EM") { if (inner) o += `\\emph{${inner}}`; }
    else if (tag === "U") { if (inner) o += `\\underline{${inner}}`; }
    else if (tag === "DIV" || tag === "P") o += "\n\n" + inner;
    else o += inner;
  });
  return o;
}

// ================= block rendering =================
const ENV_LABEL = { abstract: "Abstract", theorem: "Theorem", lemma: "Lemma", proposition: "Proposition", corollary: "Corollary", definition: "Definition",
  remark: "Remark", example: "Example", proof: "Proof", claim: "Claim", conjecture: "Conjecture", note: "Note", assumption: "Assumption", hypothesis: "Hypothesis", keywords: "Keywords" };
const HEAD_TAG = { part: "h1", chapter: "h1", section: "h2", subsection: "h3", subsubsection: "h4", paragraph: "h5" };
let R = []; // per-block render info: { pre, suf, indent }

function preambleArg(pre, cmd) {
  const k = pre.search(new RegExp("\\\\" + cmd + "(\\[[^\\]]*\\])?\\s*\\{"));
  if (k < 0) return null;
  const b = pre.indexOf("{", k);
  return pre.slice(b + 1, readGroup(pre, b, "{", "}") - 1);
}
function mathBody(src) {
  let m = src.match(/^\\begin\{([^}]+)\}([\s\S]*)\\end\{[^}]+\}$/);
  let env = m ? m[1] : "", body = m ? m[2] : src.replace(/^\\\[|\\\]$|^\$\$|\$\$$/g, "");
  if (/^alignat/.test(env)) body = body.replace(/^\s*\{[^}]*\}/, "");
  body = body.replace(/\\label\{[^}]*\}/g, "").replace(/\\(nonumber|notag)\b/g, "");
  const base = env.replace("*", "");
  if (/^(align|flalign|alignat|eqnarray)$/.test(base)) body = `\\begin{aligned}${body}\\end{aligned}`;
  else if (/^(gather|multline)$/.test(base)) body = `\\begin{gathered}${body}\\end{gathered}`;
  return { body, numbered: !!env && !env.endsWith("*") && env !== "displaymath" };
}
function captionOf(src) {
  const k = src.search(/\\caption(\[[^\]]*\])?\s*\{/);
  if (k < 0) return "";
  const b = src.indexOf("{", src.indexOf("\\caption", k) + 8);
  return src.slice(b + 1, readGroup(src, b, "{", "}") - 1);
}
function tabularHtml(src) {
  const m = src.match(/\\begin\{tabular[x*]?\}(\{[^}]*\})?(\{(?:[^{}]|\{[^{}]*\})*\})?([\s\S]*?)\\end\{tabular[x*]?\}/);
  if (!m) return "";
  const rows = m[3].replace(/\\(hline|toprule|midrule|bottomrule)\b/g, "").replace(/\\cline\{[^}]*\}|\\cmidrule(\([^)]*\))?\{[^}]*\}/g, "")
    .split(/\\\\(?:\[[^\]]*\])?/).map((r) => r.trim()).filter(Boolean);
  return `<table class="tbl">${rows.map((r, i) => `<tr>${r.split(/(?<!\\)&/).map((c) => `<${i ? "td" : "th"}>${inline(c.trim())}</${i ? "td" : "th"}>`).join("")}</tr>`).join("")}</table>`;
}

function renderBlocks(d) {
  R = [];
  let eq = 0, fig = 0, tab = 0;
  const html = d.blocks.map((b, i) => {
    const s = b.src;
    const lockedAttrs = `class="blk locked k-${b.kind}" data-i="${i}" tabindex="0" title="Click to edit the LaTeX of this block"`;
    switch (b.kind) {
      case "comment": return `<div class="blk blk-hide" data-i="${i}"></div>`;
      case "heading": {
        const m = s.match(HEAD_RE); const open = m[0].length - 1; const close = readGroup(s, open, "{", "}");
        R[i] = { pre: s.slice(0, open + 1), suf: s.slice(close - 1) };
        const tag = HEAD_TAG[m[1]];
        return `<${tag} class="blk h h-${m[1]}${m[2] ? " unnum" : ""}" data-i="${i}" contenteditable="true">${inline(s.slice(open + 1, close - 1))}</${tag}>`;
      }
      case "para":
        R[i] = { pre: "", suf: "" };
        return `<p class="blk p" data-i="${i}" contenteditable="true">${inline(s)}</p>`;
      case "textenv": {
        const m = s.match(/^\\begin\{([^}]+)\}(\[[^\]]*\])?[ \t]*\n?[ \t]*/); const e = s.match(/\s*\\end\{[^}]+\}$/);
        R[i] = { pre: m[0], suf: e[0] };
        const name = m[1].replace("*", "");
        const opt = m[2] ? ` (${inline(m[2].slice(1, -1))})` : "";
        const label = ENV_LABEL[name] ? `<div class="env-label" contenteditable="false">${ENV_LABEL[name]}${opt}${name === "abstract" || name === "proof" ? "" : "."}</div>` : "";
        return `<div class="blk-wrap env env-${name}">${label}<div class="blk env-body" data-i="${i}" contenteditable="true">${inline(s.slice(m[0].length, s.length - e[0].length))}</div></div>`;
      }
      case "list": {
        const name = s.match(/^\\begin\{([^}]+)\}/)[1];
        const first = s.indexOf("\\item"); const endIdx = s.lastIndexOf("\\end{");
        const pre = s.slice(0, first); const indent = (pre.match(/\n([ \t]*)$/) || ["", ""])[1];
        R[i] = { pre, suf: "\n\\end{" + name + "}", indent };
        const items = s.slice(first, endIdx).split(/\\item\b/).slice(1).map((x) => x.trim());
        const tag = name === "enumerate" ? "ol" : "ul";
        return `<${tag} class="blk list" data-i="${i}" contenteditable="true">${items.map((x) => `<li>${inline(x) || "<br>"}</li>`).join("")}</${tag}>`;
      }
      case "math": {
        const { body, numbered } = mathBody(s);
        return `<div ${lockedAttrs}><div class="eq">${katexHtml(body, true)}</div>${numbered ? `<span class="eqno">(${++eq})</span>` : ""}</div>`;
      }
      case "figure": {
        fig++;
        const imgs = [...s.matchAll(/\\includegraphics(\[[^\]]*\])?\{([^}]+)\}/g)].map((x) => x[2]);
        return `<figure ${lockedAttrs}>${imgs.map((p) => `<div class="fig-img" data-path="${escA(p)}"><span>${esc(p)}</span></div>`).join("") || `<div class="fig-img"><span>Figure</span></div>`}
          <figcaption><b>Figure ${fig}.</b> ${inline(captionOf(s))}</figcaption></figure>`;
      }
      case "table": {
        tab++;
        return `<figure ${lockedAttrs}><figcaption><b>Table ${tab}.</b> ${inline(captionOf(s))}</figcaption>${tabularHtml(s) || `<div class="muted small">Table</div>`}</figure>`;
      }
      case "cmd": {
        const name = s.match(/^\\([a-zA-Z]+)/)[1];
        if (name === "maketitle") {
          const ti = preambleArg(d.pre, "title"), au = preambleArg(d.pre, "author"), da = preambleArg(d.pre, "date");
          return `<header class="blk locked k-title" data-i="${i}" tabindex="0" title="Click to edit the title, authors and date">
            <h1 class="doc-title">${ti ? inline(ti.replace(/\\\\/g, " ")) : "Untitled"}</h1>
            ${au ? `<div class="doc-author">${inline(au.replace(/\s*\\and\b\s*/g, ", ").replace(/\\\\/g, ", "))}</div>` : ""}
            ${da != null ? `<div class="doc-date">${inline(da.replace(/\\today/g, new Date().toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })))}</div>` : ""}</header>`;
        }
        if (name === "input" || name === "include") {
          const p = (s.match(/\{([^}]+)\}/) || [])[1] || "";
          return `<div ${lockedAttrs}><div class="include">Included file <b>${esc(p)}</b><button class="link-btn inline" data-open="${escA(p)}">Open</button></div></div>`;
        }
        if (/^(bibliography|printbibliography)$/.test(name)) return `<div ${lockedAttrs}><h2 class="h unnum refs">References</h2><div class="muted small">Added from your .bib file when the paper is compiled in Overleaf.</div></div>`;
        if (name === "appendix") return `<div ${lockedAttrs}><div class="appendix">Appendix</div></div>`;
        return `<div ${lockedAttrs}><span class="ax ax-cmd">${esc(s.length > 60 ? s.slice(0, 58) + "…" : s)}</span></div>`;
      }
      default: {
        const name = (s.match(/^\\begin\{([^}]+)\}/) || [])[1] || "block";
        const lines = s.split("\n");
        return `<div ${lockedAttrs}><div class="env-code"><div class="env-name">${esc(name)}</div><pre>${esc(lines.slice(0, 8).join("\n"))}${lines.length > 8 ? "\n…" : ""}</pre></div></div>`;
      }
    }
  }).join("\n");
  return html;
}

// ================= editor state =================
const ED = { timer: null, pendingEl: null, ghTimer: null, localTimer: null, branchReady: false, sessionStart: "", imgCache: new Map() };
// in-memory editor fields (parsed blocks, undo stacks) are never written to storage
const slimDoc = ({ parsed, undo, redo, _lastPush, ...rest }) => rest;
const saveDocs = () => saveProfiles();
const BLANK = `\\documentclass{article}
\\title{Untitled manuscript}
\\author{}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{abstract}
Write your abstract here.
\\end{abstract}

\\section{Introduction}
Start writing here.

\\end{document}
`;

function docName(src, fallback) {
  const t = preambleArg(src, "title");
  return (t && t.replace(/\\\\|[{}]|\\[a-zA-Z]+/g, " ").replace(/\s+/g, " ").trim()) || fallback || "Untitled manuscript";
}
function newDoc(src, { name, path } = {}) {
  const d = { id: uid(), name: name || docName(src, path), path: path || "", src, versions: [], conv: newConv(), updated: Date.now() };
  S.profile.docs.unshift(d); saveDocs(); return d;
}

// the manuscript's .bib file, so \cite keys not in the library still show as author-year
async function loadBib(d) {
  ED.bib = new Map();
  const path = bibPathOf(d); if (!path || !cfg("ghToken") || !cfg("ghRepo")) return;
  try { const t = await readBib(path); if (S.doc !== d) return; ED.bib = new Map(parseBib(t).map((e) => [e.key, e])); refreshCites(); } catch {}
}
function refreshCites() {
  document.querySelectorAll("#paper .ax-cite").forEach((el) => {
    const m = (el.dataset.src || "").match(/^\\(\w+)\*?(?:\[[^\]]*\])*\{([^}]*)\}/); if (!m) return;
    const c = citeChip(m[1], m[2]); el.textContent = c.text; el.title = c.title; el.classList.toggle("ax-cite-unknown", !!c.unknown);
  });
}
function openDoc(id) {
  if (S.busy) { status("Wait for the current answer to finish, or press Stop.", true); return; }
  const d = S.profile.docs.find((x) => x.id === id); if (!d) return;
  if (S.doc) closeDoc({ keepOpen: true });
  S.doc = d; S.conv = d.conv; S.target = null;
  d.undo = []; d.redo = []; d._lastPush = 0;
  ED.sessionStart = d.src; ED.branchReady = false;
  d.parsed = parseDoc(d.src);
  S.profile.openDoc = d.id; saveProfiles();
  document.body.classList.add("editor-open");
  $("edName").textContent = d.name;
  setView("text");
  renderPaper(); renderTarget(); renderSources(); render(); renderDocs(); closeSheets();
  loadBib(d);
  setSaveLabel(d.path ? `GitHub: ${d.path}` : "Saved on this device");
}

function closeDoc({ keepOpen } = {}) {
  const d = S.doc; if (!d) return;
  if (S.busy) { status("Wait for the current answer to finish, or press Stop.", true); return; }
  flushEdits();
  if (d.src !== ED.sessionStart) {
    d.versions = [{ date: new Date().toISOString(), src: d.src }, ...(d.versions || [])].slice(0, 5);
  }
  ghSaveNow(d);
  delete d.parsed; delete d.undo; delete d.redo;
  saveDocs();
  S.doc = null; S.target = null;
  if (!keepOpen) {
    S.conv = S.profile.conv; S.profile.openDoc = null;
    document.body.classList.remove("editor-open", "show-chat");
    renderTarget(); renderSources(); render(); renderDocs();
  }
}

function setView(v) {
  ED.view = v;
  $("edViewText").classList.toggle("on", v === "text");
  $("edViewCode").classList.toggle("on", v === "code");
  $("paper").classList.toggle("hidden", v !== "text");
  $("code").classList.toggle("hidden", v !== "code");
  if (v === "code") $("code").value = S.doc.src;
}

function renderPaper() {
  const d = S.doc; if (!d) return;
  $("paper").innerHTML = renderBlocks(d.parsed);
  placeChanges();
  loadFigures();
  paintFactCheck();
  $("edUndo").disabled = !d.undo.length; $("edRedo").disabled = !d.redo.length;
}

// ---- edits ----
function scheduleCommit(el) {
  if (ED.pendingEl && ED.pendingEl !== el) commitEl(ED.pendingEl);
  ED.pendingEl = el; clearTimeout(ED.timer);
  ED.timer = setTimeout(() => { if (ED.pendingEl) commitEl(ED.pendingEl); }, 700);
}
function flushEdits() {
  clearTimeout(ED.timer);
  if (ED.pendingEl) commitEl(ED.pendingEl);
  if (ED.view === "code" && S.doc && $("code").value !== S.doc.src) codeCommit();
}
function pushUndo(force) {
  const d = S.doc, now = Date.now();
  if (force || now - (d._lastPush || 0) > 1200) { d.undo.push(d.src); if (d.undo.length > 200) d.undo.shift(); d.redo = []; }
  d._lastPush = force ? 0 : now;
  $("edUndo").disabled = false; $("edRedo").disabled = true;
}
function commitEl(el) {
  ED.pendingEl = null;
  const d = S.doc; if (!d || !el.isConnected) return;
  const i = +el.dataset.i, b = d.parsed.blocks[i], r = R[i];
  if (!b || !r) return;
  let inner;
  if (b.kind === "list") inner = [...el.children].filter((x) => x.tagName === "LI").map((li) => ser(li).replace(/\s*\n\s*/g, " ").trim()).filter(Boolean).map((t) => "\\item " + t).join("\n" + r.indent);
  else if (b.kind === "heading") inner = ser(el).replace(/\s*\n\s*/g, " ").trim();
  else inner = ser(el).replace(/[ \t]*\n\n+[ \t]*/g, "\n\n").replace(/^\n+|\s+$/g, "");
  let ns = r.pre + inner + r.suf;
  if (b.kind === "list") ns = r.pre.replace(/\s*$/, "\n" + r.indent) + inner + r.suf;
  if (ns === b.src) return;
  pushUndo();
  const structural = (b.kind === "para" && (/\n\n/.test(inner) || !inner)) || (b.kind === "list" && !inner);
  if (structural && !inner) { b.src = ""; b.sep = ""; } else b.src = ns;
  d.src = buildSrc(d.parsed);
  if (structural) { d.parsed = parseDoc(d.src); S.target = null; renderTarget(); const y = $("edScroll").scrollTop; renderPaper(); $("edScroll").scrollTop = y; }
  docChanged();
}
function codeCommit() {
  const d = S.doc; const v = $("code").value; if (v === d.src) return;
  pushUndo(); d.src = v; d.parsed = parseDoc(v); docChanged();
}
function setDocSource(src) {
  const d = S.doc; flushEdits();
  if (src === d.src) return;
  pushUndo(true); d.src = src; d.parsed = parseDoc(src); S.target = null;
  renderTarget(); if (ED.view === "code") $("code").value = src; else renderPaper(); docChanged();
}
function undo() { const d = S.doc; flushEdits(); if (!d?.undo.length) return; d.redo.push(d.src); restore(d.undo.pop()); }
function redo() { const d = S.doc; flushEdits(); if (!d?.redo.length) return; d.undo.push(d.src); restore(d.redo.pop()); }
function restore(src) {
  const d = S.doc; d.src = src; d.parsed = parseDoc(src); d._lastPush = 0; S.target = null; renderTarget();
  const y = $("edScroll").scrollTop;
  if (ED.view === "code") $("code").value = src; else renderPaper();
  $("edScroll").scrollTop = y;
  $("edUndo").disabled = !d.undo.length; $("edRedo").disabled = !d.redo.length;
  docChanged();
}

// ---- saving: device immediately, GitHub working branch after a pause ----
function docChanged() {
  const d = S.doc; d.updated = Date.now(); d.name = d.path ? d.name : docName(d.src, d.name);
  clearTimeout(ED.localTimer); ED.localTimer = setTimeout(saveDocs, 400);
  setSaveLabel("Editing…");
  clearTimeout(ED.ghTimer);
  if (d.path && cfg("ghToken") && cfg("ghRepo")) ED.ghTimer = setTimeout(() => ghSaveNow(d), 15000);
  else setTimeout(() => setSaveLabel("Saved on this device"), 450);
}
async function ghSaveNow(d) {
  clearTimeout(ED.ghTimer);
  if (!d.path || !cfg("ghToken") || !cfg("ghRepo") || d.ghSrc === d.src) { if (S.doc === d && d.path && d.ghSrc === d.src) setSaveLabel(`Saved to GitHub · ${d.path}`); return; }
  const branch = cfg("ghSaveBranch") || "ai-workspace";
  const src = d.src;
  if (S.doc === d) setSaveLabel("Saving to GitHub…");
  try {
    if (!ED.branchReady) { await ensureBranch(branch); ED.branchReady = true; }
    await putFile(d.path, src, branch, `Autosave ${d.path} (Academic Debate)`);
    d.ghSrc = src; d.ghSavedAt = Date.now(); saveDocs();
    if (d.templateId && !d.tplPushed) pushTemplateSupport(d).then(saveDocs).catch(() => {});
    if (S.doc === d) setSaveLabel(`Saved to GitHub · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
  } catch (e) { if (S.doc === d) setSaveLabel("GitHub save failed, saved on this device"); status(e.message, true); }
}
function setSaveLabel(t) { $("edSave").textContent = t; }

// ---- figures from the repository ----
async function loadFigures() {
  if (!cfg("ghToken") || !cfg("ghRepo")) return;
  const dir = S.doc.path.includes("/") ? S.doc.path.replace(/[^/]*$/, "") : "";
  for (const box of $("paper").querySelectorAll(".fig-img[data-path]")) {
    const p = box.dataset.path;
    const url = await repoImage(dir, p);
    if (url && box.isConnected) box.innerHTML = `<img src="${url}" alt="${escA(p)}">`;
  }
}
async function repoImage(dir, p) {
  const key = dir + p;
  if (ED.imgCache.has(key)) return ED.imgCache.get(key);
  const tries = /\.[a-z]{3,4}$/i.test(p) ? [p] : [p + ".png", p + ".jpg", p + ".jpeg", p + ".pdf"];
  for (const ref of [cfg("ghSaveBranch") || "ai-workspace", cfg("ghBranch") || "master"]) {
    for (const t of tries) {
      for (const full of [dir + t, t]) {
        try {
          const r = await gh(`/contents/${encodePath(full)}?ref=${encodeURIComponent(ref)}`, { raw: true });
          const buf = await r.arrayBuffer();
          let url;
          if (/\.pdf$/i.test(full)) {
            await loadPdfJs();
            const pg = await (await pdfjsLib.getDocument({ data: buf }).promise).getPage(1);
            const vp = pg.getViewport({ scale: 2 }); const cv = document.createElement("canvas"); cv.width = vp.width; cv.height = vp.height;
            await pg.render({ canvasContext: cv.getContext("2d"), viewport: vp }).promise; url = cv.toDataURL("image/png");
          } else if (/\.(png|jpe?g|gif|svg|webp)$/i.test(full)) {
            url = URL.createObjectURL(new Blob([buf], { type: /\.svg$/i.test(full) ? "image/svg+xml" : "" }));
          }
          if (url) { ED.imgCache.set(key, url); return url; }
        } catch {}
      }
    }
  }
  ED.imgCache.set(key, null); return null;
}

// ---- selection -> chat target ----
function blockIndexOf(node) {
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  const b = el?.closest?.("[data-i]");
  return b && $("paper").contains(b) ? +b.dataset.i : -1;
}
function onSelection() {
  if (!S.doc || ED.view !== "text") return;
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return;
  if (!$("paper").contains(sel.anchorNode) || !$("paper").contains(sel.focusNode)) return;
  const a = blockIndexOf(sel.anchorNode), f = blockIndexOf(sel.focusNode);
  if (a < 0 || f < 0) return;
  const text = sel.toString().replace(/\s+/g, " ").trim();
  if (!text) return;
  S.target = { from: Math.min(a, f), to: Math.max(a, f), text: text.slice(0, 600) };
  renderTarget();
}
function targetSource() {
  const t = S.target, b = S.doc.parsed.blocks;
  return b.slice(t.from, t.to + 1).map((x, k, arr) => x.src + (k < arr.length - 1 ? x.sep : "")).join("");
}
function renderTarget() {
  const chip = $("targetChip");
  if (!S.target) { chip.classList.add("hidden"); return; }
  const t = S.target.text;
  chip.querySelector(".tc-text").textContent = "“" + (t.length > 140 ? t.slice(0, 138) + "…" : t) + "”";
  chip.classList.remove("hidden");
  [...$("paper").querySelectorAll(".targeted")].forEach((e) => e.classList.remove("targeted"));
  for (let i = S.target.from; i <= S.target.to; i++) $("paper").querySelector(`[data-i="${i}"]`)?.classList.add("targeted");
}
function clearTarget() { S.target = null; renderTarget(); [...$("paper").querySelectorAll(".targeted")].forEach((e) => e.classList.remove("targeted")); }

// ---- prompts used by app.js while a manuscript is open ----
function manuscriptBlock() {
  if (!S.doc) return "";
  const src = S.doc.src.length > 150000 ? S.doc.src.slice(0, 150000) + "\n% [manuscript truncated]" : S.doc.src;
  return `\n\n<manuscript name="${esc(S.doc.name)}"${S.doc.path ? ` path="${esc(S.doc.path)}"` : ""}>\n${src}\n</manuscript>
The researcher is editing this LaTeX manuscript in a visual editor next to this chat. When you propose a change to the manuscript, give the complete revised LaTeX of the passage in one \`\`\`latex block. Keep \\label, \\cite and \\ref keys unchanged unless asked. Never invent references or data.`;
}
function targetPrompt(user, text, src) {
  return `The researcher selected this passage in the manuscript:
<selected_text>${text}</selected_text>
It sits in these LaTeX source blocks:
<passage>
${src}
</passage>

Request: ${user}

If the request needs a change, return the complete revised passage (all of the LaTeX blocks above, not only the selected words) in one \`\`\`latex block, changing only what the request needs. Keep LaTeX comments (lines starting with %), \\label, \\cite and \\ref commands. Then explain the changes briefly.`;
}
function extractLatex(text) {
  const m = text.match(/```(?:latex|tex)\s*\n([\s\S]*?)```/i);
  return m ? m[1].replace(/\s+$/, "") : null;
}
const looksLikeManuscript = (l) => /\\documentclass|\\begin\{document\}|\\section\*?\{/.test(l);

function applyAnswer(t, from, text) {
  const latex = extractLatex(text); const d = S.doc;
  if (!latex || !d) return;
  flushEdits();
  if (t.kept == null) { t.kept = text; t.keptFrom = from; }
  let next, mark;
  if (t.target) {
    const k = d.src.indexOf(t.target.src);
    if (k < 0) { status("That passage has changed since you selected it, so it can't be replaced automatically. Use Copy instead.", true); return; }
    next = d.src.slice(0, k) + latex + d.src.slice(k + t.target.src.length); mark = latex;
  } else if (/\\begin\{document\}/.test(latex)) { next = latex; }
  else { status("No passage was selected for this answer.", true); return; }
  if (trackOn()) {
    // show the rewrite as tracked changes to accept or reject sentence by sentence
    let a = t.target ? t.target.src : d.src, b = t.target ? latex : next;
    const bd = (x) => { const i = x.indexOf("\\begin{document}"); return i < 0 ? null : [x.slice(0, i), x.slice(i)]; };
    if (!t.target) { const A = bd(a), B = bd(b); if (A && B && A[0].trim() === B[0].trim()) { a = A[1]; b = B[1]; } else { a = null; } }
    if (a != null) {
      const ch = proposeChange(d, a, b, from === "claude" ? "Claude" : from === "gpt" ? "ChatGPT" : from === "debate" ? "the debate" : "the kept answer");
      if (!ch) { status("The suggestion is the same as the current text."); return; }
      t.applied = from; saveConv(); saveDocs(); render(); renderPaper();
      document.querySelector(`[data-change="${ch.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      status("Review the suggested changes in the paper: accept or reject each one.");
      return;
    }
  }
  t.applied = from;
  setDocSource(next); saveConv(); render();
  if (mark) {
    const probe = mark.slice(0, 60);
    const i = d.parsed.blocks.findIndex((b) => b.src.includes(probe) || probe.includes(b.src.slice(0, 40)));
    const el = $("paper").querySelector(`[data-i="${i}"]`);
    if (el) { el.scrollIntoView({ behavior: "smooth", block: "center" }); el.classList.add("flash"); setTimeout(() => el.classList.remove("flash"), 1800); }
  }
  status("Applied to the manuscript. Undo reverts it.");
}

// ---- locked block editing ----
function editBlockSource(i) {
  const d = S.doc; flushEdits();
  const b = d.parsed.blocks[i]; if (!b) return;
  const isTitle = b.kind === "cmd" && /^\\maketitle/.test(b.src);
  modal(`<h3>${isTitle ? "Title, authors and date" : "Edit LaTeX"}</h3><p class="muted small">${isTitle ? "These live in the preamble, before \\begin{document}." : "Changes replace this block in the manuscript. Undo reverts them."}</p>
    <textarea id="blkSrc" spellcheck="false"></textarea>
    <div class="row">${isTitle ? "" : `<button id="blkDel" class="ghost">Delete block</button>`}<span style="flex:1"></span><button id="blkCancel" class="ghost">Cancel</button><button id="blkOk" class="primary">Save</button></div>`);
  $("blkSrc").value = isTitle ? d.parsed.pre : b.src;
  $("blkCancel").onclick = closeModal;
  if (!isTitle) $("blkDel").onclick = () => { closeModal(); b.src = ""; b.sep = ""; setDocSource(buildSrc(d.parsed).replace(/\n{3,}/g, "\n\n")); };
  $("blkOk").onclick = () => {
    const v = $("blkSrc").value; closeModal();
    if (isTitle) { const p = { ...d.parsed, pre: v }; setDocSource(buildSrc(p)); }
    else { const copy = d.parsed.blocks.map((x) => ({ ...x })); copy[i].src = v.replace(/\s+$/, ""); setDocSource(buildSrc({ ...d.parsed, blocks: copy })); }
  };
}

// ---- versions ----
function showVersions() {
  const d = S.doc; flushEdits();
  const vs = d.versions || [];
  const fmt = (iso) => new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  modal(`<h3>Versions</h3><p class="muted small">A version is saved each time you close the editor with changes. The last five are kept on this device. Every GitHub autosave is also in the history of the <b>${esc(cfg("ghSaveBranch") || "ai-workspace")}</b> branch.</p>
    <div class="group list" style="margin-top:14px">
      <div class="li"><div class="li-main"><div class="li-title">Current</div><div class="li-meta">${(d.src.length / 1000).toFixed(1)}k characters · open now</div></div></div>
      ${vs.map((v, k) => `<div class="li"><div class="li-main"><div class="li-title">${fmt(v.date)}</div><div class="li-meta">${(v.src.length / 1000).toFixed(1)}k characters</div></div>
        <div class="li-btns"><button data-v="${k}">Restore</button></div></div>`).join("") || `<div class="li"><div class="li-main"><div class="li-meta">No earlier versions yet. One is saved when you close the editor after editing.</div></div></div>`}
    </div><div class="row"><button id="vClose" class="primary">Done</button></div>`);
  $("vClose").onclick = closeModal;
  $("modalBody").querySelectorAll("[data-v]").forEach((b) => (b.onclick = () => { closeModal(); setDocSource(vs[+b.dataset.v].src); status("Version restored. Undo returns to what you had."); }));
}

// ---- GitHub panel for the manuscript ----
function showGitHub() {
  const d = S.doc; flushEdits();
  const br = cfg("ghSaveBranch") || "ai-workspace", main = cfg("ghBranch") || "master";
  modal(`<h3>GitHub</h3><p class="muted small">Edits autosave to the <b>${esc(br)}</b> branch about 15 seconds after you stop typing. Your <b>${esc(main)}</b> branch, and so Overleaf, changes only when you merge the pull request.</p>
    <label>File path in the repository<input id="ghPath" placeholder="main.tex" value="${escA(d.path)}"></label>
    <div class="row"><button id="ghDl" class="ghost">Download .tex</button><span style="flex:1"></span><button id="ghSaveBtn" class="ghost">Save now</button><button id="ghPr" class="primary">Send to Overleaf</button></div>
    <div id="ghMsg" class="small" style="margin-top:10px"></div>`);
  const usePath = () => { const p = $("ghPath").value.trim(); if (p !== d.path) { d.path = p; d.ghSrc = null; saveDocs(); } return p; };
  $("ghDl").onclick = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([d.src], { type: "text/x-tex" })); a.download = (d.path.split("/").pop() || "manuscript.tex"); a.click(); };
  $("ghSaveBtn").onclick = async () => { if (!usePath()) { $("ghMsg").textContent = "Enter a file path first."; return; } $("ghMsg").textContent = "Saving…"; await ghSaveNow(d); $("ghMsg").textContent = d.ghSrc === d.src ? `Saved to ${br}.` : "Not saved; see the message below the chat."; };
  $("ghPr").onclick = async () => {
    if (!usePath()) { $("ghMsg").textContent = "Enter a file path first."; return; }
    $("ghMsg").textContent = "Saving and opening a pull request…";
    try {
      await ghSaveNow(d);
      let pr;
      try { pr = await gh("/pulls", { method: "POST", body: JSON.stringify({ title: `Manuscript edits: ${d.name}`, head: br, base: main,
        body: "Edits made in Academic Debate. Check the diff, merge, then pull into Overleaf." }) }); }
      catch (e) {
        if (e.status !== 422) throw e;
        const owner = cfg("ghRepo").split("/")[0];
        pr = (await gh(`/pulls?head=${encodeURIComponent(owner + ":" + br)}&base=${encodeURIComponent(main)}&state=open`))[0];
        if (!pr) throw new Error("Nothing to send: the branch has no changes compared with " + main + ".");
      }
      $("ghMsg").innerHTML = `Ready: <a href="${pr.html_url}" target="_blank" rel="noopener">open the pull request</a>, merge it, then pull in Overleaf.`;
    } catch (e) { $("ghMsg").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
  };
}

// ---- manuscripts list ----
function renderDocs() {
  const el = $("docList"); if (!el) return;
  el.innerHTML = S.profile.docs.map((d) => `<div class="li${S.doc === d ? " current" : ""}"><div class="li-main"><div class="li-title">${esc(d.name)}</div>
    <div class="li-meta">${d.path ? esc(d.path) + " · " : ""}edited ${new Date(d.updated).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</div></div>
    <div class="li-btns">${S.doc === d ? `<span class="li-meta">open</span>` : `<button data-docopen="${d.id}">Open</button><button class="del" data-docdel="${d.id}">Remove</button>`}</div></div>`).join("");
}
async function openFromRepo(path) {
  path = path.trim(); if (!path) return;
  if (!/\.[a-z]+$/i.test(path)) path += ".tex";
  const ex = S.profile.docs.find((d) => d.path === path);
  if (ex) { openDoc(ex.id); return; }
  status(`Opening ${path} from GitHub…`);
  try {
    let src;
    try { src = await (await gh(`/contents/${encodePath(path)}?ref=${encodeURIComponent(cfg("ghSaveBranch") || "ai-workspace")}`, { raw: true })).text(); }
    catch { src = await (await gh(`/contents/${encodePath(path)}?ref=${encodeURIComponent(cfg("ghBranch") || "master")}`, { raw: true })).text(); }
    const d = newDoc(src, { path }); d.ghSrc = src; openDoc(d.id); status("");
  } catch (e) { status(e.message, true); }
}

// ================= wiring =================
function initEditor() {
  const paper = $("paper");
  paper.addEventListener("input", (e) => { const el = e.target.closest?.("[data-i]"); if (el) scheduleCommit(el); });
  paper.addEventListener("focusout", (e) => { const el = e.target.closest?.("[data-i]"); if (el && ED.pendingEl === el) { clearTimeout(ED.timer); commitEl(el); } });
  paper.addEventListener("paste", (e) => { e.preventDefault(); document.execCommand("insertText", false, (e.clipboardData || window.clipboardData).getData("text/plain")); });
  paper.addEventListener("keydown", (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
    if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); flushEdits(); ghSaveNow(S.doc); return; }
    if (e.key === "Enter" && e.target.closest?.(".h")) { e.preventDefault(); return; }
    const lk = e.target.closest?.(".locked");
    if (lk && e.key === "Enter") { e.preventDefault(); editBlockSource(+lk.dataset.i); }
  });
  paper.addEventListener("click", (e) => {
    const o = e.target.closest("[data-open]");
    if (o) { e.stopPropagation(); const base = S.doc.path.includes("/") ? S.doc.path.replace(/[^/]*$/, "") : ""; openFromRepo(base + o.dataset.open); return; }
    const lk = e.target.closest(".locked");
    if (lk && getSelection().isCollapsed) { editBlockSource(+lk.dataset.i); return; }
    // a click on a citation, maths or other chip puts the cursor just after it
    const ax = e.target.closest(".ax");
    const ck = ax?.classList.contains("ax-cite") && (ax.dataset.src.match(/\{([^}]*)\}\s*$/) || [])[1];
    const cs = ck && ck.split(",").map((k) => sourceByKey(k.trim())).find(Boolean);
    if (cs && getSelection().isCollapsed) { showEvidence(cs.n, ""); return; }
    if (ax && ax.closest('[contenteditable="true"]') && getSelection().isCollapsed) {
      let top = ax; while (top.parentElement?.closest(".ax")) top = top.parentElement.closest(".ax");
      const r = document.createRange(); r.setStartAfter(top); r.collapse(true);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    }
  });
  document.addEventListener("selectionchange", () => { clearTimeout(ED.selT); ED.selT = setTimeout(onSelection, 120); });
  $("code").addEventListener("input", () => { clearTimeout(ED.timer); ED.timer = setTimeout(codeCommit, 600); });
  $("code").addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); codeCommit(); ghSaveNow(S.doc); } });
  $("edViewText").onclick = () => { if (ED.view === "text") return; flushEdits(); setView("text"); renderPaper(); };
  $("edViewCode").onclick = () => { if (ED.view === "code") return; flushEdits(); setView("code"); };
  $("edUndo").onclick = undo; $("edRedo").onclick = redo;
  $("edVersions").onclick = showVersions;
  $("edGitHub").onclick = showGitHub;
  $("edClose").onclick = () => closeDoc();
  $("edChat").onclick = () => document.body.classList.add("show-chat");
  $("btnPaper").onclick = () => document.body.classList.remove("show-chat");
  $("tcClear").onclick = clearTarget;
  $("btnDocs").onclick = () => { renderDocs(); openDrawer("manuscripts"); };
  $("btnDocNew").onclick = () => { const t = defaultTpl("latex"); const d = newDoc(t ? latexMain(t) : BLANK); if (t) d.templateId = t.id; openDoc(d.id); };
  $("edTemplate").onclick = () => { flushEdits(); chooseLatexTemplate(); };
  $("btnDocRepo").onclick = () => openFromRepo($("docPath").value);
  $("docList").addEventListener("click", (e) => {
    const o = e.target.dataset.docopen, x = e.target.dataset.docdel;
    if (o) openDoc(o);
    if (x && confirm("Remove this manuscript and its chat from this device? Anything saved to GitHub stays there.")) { S.profile.docs = S.profile.docs.filter((d) => d.id !== x); tomb(S.profile, x); saveDocs(); renderDocs(); }
  });

  // resizable split
  const sp = $("splitter");
  const setW = (pct) => { pct = Math.max(28, Math.min(75, pct)); document.documentElement.style.setProperty("--editor-w", pct + "%"); return pct; };
  setW(store.get("dr.editorW", 50));
  sp.addEventListener("pointerdown", (e) => {
    sp.setPointerCapture(e.pointerId); document.body.classList.add("resizing");
    const move = (ev) => setW((1 - ev.clientX / innerWidth) * 100);
    const up = (ev) => { sp.removeEventListener("pointermove", move); sp.removeEventListener("pointerup", up); document.body.classList.remove("resizing");
      store.set("dr.editorW", setW((1 - ev.clientX / innerWidth) * 100)); };
    sp.addEventListener("pointermove", move); sp.addEventListener("pointerup", up);
  });
  sp.addEventListener("dblclick", () => store.set("dr.editorW", setW(50)));
  sp.addEventListener("keydown", (e) => {
    const cur = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--editor-w")) || 50;
    if (e.key === "ArrowLeft") store.set("dr.editorW", setW(cur + 2));
    if (e.key === "ArrowRight") store.set("dr.editorW", setW(cur - 2));
  });

  addEventListener("pagehide", () => {
    if (!S.doc) return; flushEdits();
    if (S.doc.src !== ED.sessionStart) { S.doc.versions = [{ date: new Date().toISOString(), src: S.doc.src }, ...(S.doc.versions || [])].slice(0, 5); ED.sessionStart = S.doc.src; }
    saveDocs();
  });

  const last = S.profile.openDoc;
  if (last && S.profile.docs.some((d) => d.id === last)) openDoc(last);
}
