/* Academic Debate: figures from data.
   Give it a CSV (or plot an extraction table) and say what to show. Each model
   that is switched on writes matplotlib code; the app runs it in the browser
   (Python via Pyodide, with pandas) and shows the figures side by side. Keep one,
   insert it into the open manuscript (the PNG goes to your repository's figures/
   folder and a figure environment is added), or save it for slides. */
"use strict";

let pyData;
async function pyodideWithPandas() {
  pyData ||= (async () => {
    if (!window.loadPyodide) await new Promise((res, rej) => { const s = document.createElement("script"); s.src = "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js"; s.onload = res; s.onerror = () => rej(new Error("Couldn't load Python.")); document.head.appendChild(s); });
    const py = await loadPyodide(); await py.loadPackage(["matplotlib", "numpy", "pandas"]); return py;
  })();
  return pyData;
}
function dataSummary(csv) {
  const lines = csv.replace(/\r/g, "").split("\n").filter((l) => l.trim());
  const sep = (lines[0].match(/\t/g) || []).length > (lines[0].match(/,/g) || []).length ? "\t" : (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length ? ";" : ",";
  return { sep, rows: lines.length - 1, head: lines.slice(0, 21).join("\n") };
}
const FIG_PROMPT = (name, sum, what) => `Make a publication-quality figure from the data file "${name}" (${sum.rows} rows, separator ${JSON.stringify(sum.sep)}). The first rows are:
\`\`\`
${sum.head}
\`\`\`
Request: ${what || "Choose the most informative plot for these data."}
Write ONE Python block (\`\`\`python) that reads the file with pandas.read_csv("data.csv", sep=${JSON.stringify(sum.sep)}), cleans what it needs (numbers may contain units or text), and draws the figure with matplotlib: readable axis labels with units, no title (the caption goes in the paper), a size suitable for one journal column or two, and no plt.show(). Then give a one-sentence caption on a line starting "Caption:".`;

async function runFigureCode(code, csv) {
  const py = await pyodideWithPandas();
  py.FS.writeFile("data.csv", csv);
  py.globals.set("USER_CODE", code);
  const out = await py.runPythonAsync(`
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt, io, base64
plt.close("all")
exec(USER_CODE, {"__name__": "__main__"})
fig = plt.gcf()
a = io.BytesIO(); fig.savefig(a, format="png", dpi=200, bbox_inches="tight")
b = io.BytesIO(); fig.savefig(b, format="svg", bbox_inches="tight")
[base64.b64encode(a.getvalue()).decode(), b.getvalue().decode()]`);
  const [png, svg] = out.toJs(); out.destroy?.();
  return { png: "data:image/png;base64," + png, svg };
}
async function drawFigureFor(t, side) {
  const r = t[side]; if (!r?.text) return;
  const code = (r.text.match(/```python\s*\n([\s\S]*?)```/) || [])[1];
  r.caption = (r.text.match(/^Caption:\s*(.+)$/m) || [])[1] || "";
  if (!code) { r.figErr = "No Python code in the answer."; return; }
  r.figStatus = "Running the code\u2026"; render();
  try { const f = await runFigureCode(code, t.figure.csv); r.fig = f.png; r.svg = f.svg; delete r.figErr; }
  catch (e) { r.figErr = String(e.message || e).split("\n").filter(Boolean).slice(-2).join(" "); }
  delete r.figStatus; saveConv(); render();
}
function figureBlock(t, side) {
  const r = t[side];
  const box = document.createElement("div"); box.className = "fig-result";
  if (r.figStatus) box.innerHTML = `<div class="thinking">${esc(r.figStatus)}</div>`;
  else if (r.figErr) box.innerHTML = `<div class="err small">The code didn't run: ${esc(r.figErr)}</div><button class="ghost" data-figretry="1">Try again</button>`;
  else if (r.fig) {
    box.innerHTML = `<img src="${r.fig}" alt="figure"><div class="li-meta">${esc(r.caption || "")}</div>
      <div class="card-actions"><button data-fig="insert">${S.doc ? "Insert in manuscript" : "Insert (open a manuscript first)"}</button><button data-fig="slides">Use in slides</button><button data-fig="png">PNG</button><button data-fig="svg">SVG</button></div>`;
  }
  box.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.figretry) { await drawFigureFor(t, side); return; }
    const k = b.dataset.fig, name = slugify(r.caption || t.figure.what || "figure").slice(0, 40) || "figure";
    if (k === "png" || k === "svg") { const a = document.createElement("a"); a.href = k === "png" ? r.fig : URL.createObjectURL(new Blob([r.svg], { type: "image/svg+xml" })); a.download = name + "." + k; a.click(); }
    if (k === "slides") { (S.profile.figures ||= []).push({ id: uid().slice(0, 6), name, caption: r.caption || name, png: r.fig, at: Date.now() }); saveProfiles(); status(`Saved for slides. When you Create a PowerPoint, the models can place it.`); }
    if (k === "insert") { if (!S.doc) { status("Open a manuscript first (Manuscripts).", true); return; } await insertFigure(r.fig, r.caption, name); }
  });
  return box;
}
async function insertFigure(png, caption, name) {
  const d = S.doc; flushEdits();
  const dir = d.path?.includes("/") ? d.path.replace(/[^/]*$/, "") : "";
  const rel = `figures/${name}`;
  ED.imgCache.set(dir + rel, png); ED.imgCache.set(dir + rel + ".png", png);
  if (d.path && cfg("ghToken") && cfg("ghRepo")) {
    try { const br = cfg("ghSaveBranch") || "ai-workspace"; await ensureBranch(br); await putFileB64(dir + rel + ".png", png.split(",")[1], br, `Add figure ${name}.png (Academic Debate)`); }
    catch (e) { status("The figure couldn't be uploaded to GitHub: " + e.message, true); }
  }
  let src = d.src;
  if (!/\\usepackage(\[[^\]]*\])?\{[^}]*graphicx/.test(src)) src = src.replace(/\\begin\{document\}/, "\\usepackage{graphicx}\n\\begin{document}");
  const env = `\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{${rel}}\n  \\caption{${(caption || "").replace(/([&%#_$])/g, "\\$1")}}\n  \\label{fig:${name}}\n\\end{figure}\n\n`;
  let at = -1;
  if (S.target) { const b = d.parsed.blocks[S.target.to]; const k = src.indexOf(b?.src || "\u0000"); if (k >= 0) at = k + b.src.length + 2; }
  if (at < 0) { const m = src.search(/\\(bibliographystyle|bibliography|printbibliography|end\{document\})/); at = m >= 0 ? m : src.length; }
  setDocSource(src.slice(0, at) + env + src.slice(at));
  status(`Figure inserted${d.path && cfg("ghToken") ? ` and uploaded to ${dir}${rel}.png` : ""}. Undo removes it.`);
}
function openFigureMaker(preset) {
  const sides = activeSides();
  modal(`<h3>Figure from data</h3><p class="muted small">${sides.length === 2 ? "Claude and ChatGPT each write the plot, so you get two versions to choose from." : `${sideName(sides[0] || "claude")} writes the plot.`} The code runs in your browser; the first figure takes about 20 seconds while Python loads.</p>
    ${preset ? `<p class="small"><b>Data:</b> ${esc(preset.name)} (${dataSummary(preset.csv).rows} rows)</p>` : `<label>Data file (CSV or TSV)<input id="fgFile" type="file" accept=".csv,.tsv,.txt"></label>`}
    <label>What should the figure show?<textarea id="fgWhat" rows="3" style="min-height:0;font-family:inherit;font-size:14px" placeholder="e.g. removal efficiency against pH, one line per nanoparticle type, with error bars"></textarea></label>
    <div class="row"><button class="ghost" onclick="closeModal()">Cancel</button><button class="primary" id="fgGo">Make figure</button></div>`);
  $("fgGo").onclick = async () => {
    let data = preset;
    if (!data) { const f = $("fgFile").files[0]; if (!f) { $("fgFile").focus(); return; } data = { name: f.name, csv: await f.text() }; }
    const what = $("fgWhat").value.trim(); closeModal();
    send("chat", { text: `Figure from ${data.name}${what ? ": " + what : ""}`, figure: { ...data, what }, prompt: FIG_PROMPT(data.name, dataSummary(data.csv), what) });
  };
}
