# Academic Debate

Claude and ChatGPT side by side in one window, for academic work. You keep the answer you prefer (after editing it if you like), and that kept answer becomes the shared history for both models.

The app runs entirely in your browser. There is no server: your keys stay in the browser on your device and are sent only to Anthropic, OpenAI and GitHub.

## Your devices share one memory

With your GitHub token and repository set in Settings, each profile lives in `profiles/<folder>/` on the data branch (`academic-debate-data` by default): its chats, manuscripts, experts, templates, document texts, search index, claims, topics and summaries. When the app opens, it pulls what your other devices have added, so a paper learned on your laptop is already learned on your phone, with no extra model cost. After learning or chatting it pushes what this device added. Deletions travel too. A brand-new device with nothing on it downloads all your profiles by itself. **Sync now** and **Get a profile from GitHub** are in the Profiles panel. API keys are never synced; enter them on each device.

## Skills

Open **Skills** and paste a GitHub link to a skills repository or a folder in it: the app finds every SKILL.md there and lets you choose which to import. You can also upload a SKILL.md or a .zip. Give each skill to Claude, ChatGPT or both, in one profile or all profiles. Skills apply to every message (experts, by contrast, are picked per message), are stored with your data and synced through GitHub, and can be refreshed from their repository with **Update from GitHub**. Scripts inside a skill can't run in a browser; its written instructions are used.

## Usage and costs

Answers now appear word by word, and each answer shows its tokens in and out. Settings > Usage shows this month's tokens per model; enter each model's price per million tokens to see costs, and set a monthly cap if you like: the app then asks before sending and pauses learning once the cap is reached. Prices are never guessed.

## Profiles

Click the name at the top left to switch profile. A profile is one research topic: it has its own sources, chats, manuscripts, experts and templates, and nothing crosses between profiles. Create as many as you need.

Everything is stored in this browser's database. **Back up to GitHub** (in the Profiles panel) writes the profile to `profiles/<folder>/` on the data branch (`academic-debate-data` by default) of your repository: `profile.json`, one text file per source, your templates and built files. That branch is never merged, so it never reaches Overleaf. **Restore from GitHub** brings a profile back, for example on another computer.

## One paper, one identity, author-year citations

Every paper is identified by its DOI before anything is spent on it. When a document arrives, the app reads the DOI printed on its first page and takes a fingerprint of its text, then compares both with the library:
- **A copy** (same fingerprint, or same DOI as a full-text paper already there) is skipped, with a note saying which entry it matches. Renamed files are caught too.
- **The PDF of a paper held only as an abstract** completes that entry instead of becoming a second one. It keeps its S-number and is then read in full.

The first learning step confirms the DOI with Crossref; the paper's title must appear in the document, so a DOI belonging to another paper is rejected. A document with no printed DOI is found in Crossref by its opening text. If two documents turn out to be the same paper, the abstract-only one is merged into the full text. A near-identical title with a different DOI, such as a preprint and its published version, is shown in the Documents list with **Keep both** or **Remove this copy**, and it isn't read until you decide.

The models cite internally with S-numbers, which are checked against quotes. Everywhere you read, a citation shows as author and year from the Crossref record: "(Smith et al., 2021)" in chat, "Smith et al. (2021)" for `\citet`, with 2021a and 2021b when one author group has two papers in a year. In the editor, `\cite{S11}` and real BibTeX keys both show this way; keys that are only in the manuscript's .bib file are read from it, and unknown keys are shown in red. Word reports get author-year citations and an APA 7 reference list with DOI links; slides get an author-year source line and a References slide.

When a model mentions a paper by DOI in an answer, every DOI is checked with Crossref and listed under the answer: **In library**, **Exists** (with Add to library), or **Not found**, which marks a reference the model probably invented.

## Starting a profile: brief, deep search and weekly updates

Each profile starts from a **brief** (Library > Brief). Describe the project in a few sentences and give the DOIs of a few papers you already trust. Claude drafts the brief and ChatGPT reviews it: the research question, what is in and out of scope, the key terms with their synonyms, and search strings for a scholarly database. You can edit all of it. Both models get the brief with every message, and the deep reading of each paper uses it.

**Deep search** then gathers candidates in four ways:
- **Backward snowballing:** the papers your seed papers cite, ranked by how many seeds cite them.
- **Forward snowballing:** the papers that cite your seeds.
- **Database search:** OpenAlex, using your search strings.
- **Web search:** each model searches the web on its own.

Every DOI is resolved in OpenAlex, so a reference a model invented is dropped and counted. Retracted papers are left out. The best candidates are ranked by how many routes found them, citation links, key terms and closeness to the brief. Both models then screen them blind, from titles and abstracts against your scope, and give a reason for each decision. A paper both include is **Recommended**; a disagreement is marked **Check**; a paper both exclude is hidden. They wait in the Inbox, and nothing joins the library until you add it (**Add all recommended** adds them in one go). Open-access PDFs are read in full. The rest come in from the abstract and are marked "No full access", so you can download them through your university. **Snowball again** repeats the citation chasing from the papers you have added, until few new ones turn up.

**Every week**, OpenAlex is searched for new papers matching the search strings, together with new papers citing any paper in your library, and both models screen them the same way. OpenAlex is free and indexes over 250 million works, merging Crossref, PubMed, arXiv and institutional repositories. As the library is learned, recurring terms (topics with several claims, keywords shared by several papers) join the brief marked [learned], and the search strings are rewritten to include them. The weekly check also runs in the nightly GitHub job.

## Library and learning

Open **Library** and click **Add a folder** (or drop a folder onto the panel) to add a profile's papers in one go: PDF, Word, text, LaTeX and BibTeX files, including subfolders. Text is read on your computer straight away; scanned PDFs without a text layer can't be read.

The app learns each document in the background, ahead of your writing, and stores what it learns in layers:

1. **Documents:** the full text with page numbers and sections (Methods, Results...), so every quote can be traced to, for example, "p. 6, Results".
2. **Passages:** the text split for keyword search and meaning-based search (the latter needs the OpenAI key and costs very little).
3. **Claims:** the reading model extracts 5 to 15 structured claims per paper: what it is about, the measure, value and unit, conditions, method, direction of effect, and the exact quote. Quotes not found in the paper are dropped. With both API keys, **the other model reviews every claim** against its quote and marks it *agreed* or *disputed* (with its reason), and adds important findings the first model missed.
4. **Topics:** materials, methods, conditions and outcomes become topics, with abbreviations and variant names merged (for example "nZVI" and "nanoscale zero-valent iron"). Each topic links to its claims; where studies report opposite effects for the same measure, the topic is flagged as a possible conflict.
5. **Summaries:** each topic with three or more claims gets a short living summary in which every sentence cites its claims. It is refreshed as new papers add claims.

The **Claims** tab lists everything with its review status (filter to *Disputed* to check those). The **Topics** tab opens a topic's summary and a table comparing all studies on it, which you can download as CSV.

Learning pauses whenever an answer is being written or you have typed in the last 30 seconds. In Settings > Learning you can make it run only overnight (22:00 to 07:00) or only when you press Start, choose the reading model, and switch the second-model review off. It runs only while the app is open (a background tab is fine).

When you ask or write, both models receive the same material: the relevant topic summaries, passages (with page and section) and checked claims (with their review status). You just type; there is no separate mode. Verified facts in answers you keep become claims too.

**Back up to GitHub** also writes the knowledge as plain JSON-lines files in `profiles/<folder>/knowledge/`: `documents.jsonl`, `claims.jsonl`, `entities.jsonl` and `links.jsonl` (about, evidence, supports, contradicts). Any model, Python or R can read them, and the GitHub history shows what each learning run added.

## References, fact-check and track changes

**References.** While learning, every document is matched to its Crossref record (DOI, authors, journal, year) and checked for retractions, corrections and expressions of concern; the Library shows the result on each document and re-checks monthly. In the editor, **References** replaces S-number citations with real BibTeX keys, adds the missing entries to your .bib file on GitHub (existing entries are kept), and checks every reference in the .bib file against Crossref.

**Fact-check.** In the editor, **Fact-check** compares every checkable sentence with the library (and with the document it cites) and highlights it: green supported, orange partly supported or quote not verified, grey no support, red contradicted. Double-click a highlighted sentence to see the evidence and use **Ask to fix**, which selects the sentence and writes the request for you.

**Track changes.** Rewrites from the chat no longer replace text directly: the passage shows each changed sentence struck through with its replacement highlighted, and you accept or reject each one (or all). The manuscript changes once every change in the passage is decided, and Undo still works. You can switch this off in Settings > Writing.

## Literature watch, extraction tables and research gaps

**Inbox.** Each profile watches for new papers on its main topics (or your own search terms) through OpenAlex, with Crossref as a fallback, once a week while the app is open. New papers appear in the Library's **Inbox** with the reason they were picked (matching topics, the most similar paper you have). **Add to library** reads the open-access PDF where there is one, or the abstract, flagged so you can download the full text through your university. OpenAlex works without a key; an optional free key (Settings > Learning) raises its daily allowance.

**Tables.** In the Library's **Tables** tab, create an extraction table by naming its columns (for example particle size, pH, removal %). Claude, ChatGPT or both fill one row per document in the background, each value with a word-for-word quote that is checked against the document; where both models fill a cell, agreements are tinted green and disagreements show both answers. Click any value for its quote; download as CSV for Excel, R or Python.

**Research gaps.** In the **Topics** tab, **Find research gaps** lists conflicts between studies, topics resting on one or two papers, materials and conditions never studied together, and conditions only tested within a narrow range, all computed from your knowledge graph without any model. **Explain and rank** asks one model to pick the strongest five, cite the evidence and suggest a study design.

## Peer review, figures and notes

**Review** (in the editor) runs a simulated peer review for a journal you name. The reviewers are the profile's experts (or three general roles), alternating between Claude and ChatGPT so their reports are independent, with the library's evidence at hand; an editor then writes the decision. For real reviews, paste the decision letter and comments. **Draft response letter** writes a point-by-point response, and every change it proposes arrives in the manuscript as a tracked change; the letter downloads as Markdown or as a Word file with your template.

**Figure** (next to the message box, or **Plot** on an extraction table) takes a CSV and a description. Each model that is switched on writes matplotlib code, which runs in your browser (the first figure takes about 20 seconds while Python loads). Insert a figure into the open manuscript (the PNG is uploaded to `figures/` in your repository and a figure environment added), download PNG or SVG, or **Use in slides**: Create > PowerPoint can then place it on a slide.

**Dictate** turns speech into text in the message box (built into Chrome, Edge and Safari; otherwise OpenAI transcription with your key). **Note** saves whatever is in the message box, typed or dictated, as a note in the profile's library, where it is learned and searchable.

## Templates and files

Open **Templates** to add the current profile's own templates; the first of each kind becomes the default.

- **PowerPoint (.pptx or .potx):** click **Create** next to the message box, choose PowerPoint and say what you want. The models draft an outline from the chat's kept answers and the profile's sources (one model, both side by side, or a debate). Edit it if you like, then **Build PowerPoint**. Slides are built inside your template with its own layouts, so masters, colours, fonts and logos are kept. Each slide gets a source line; the quotes and their check results go into the speaker notes (or onto Evidence slides if the template has no notes page). A Sources slide is added at the end.
- **Word (.docx or .dotx):** same, choosing Word report. The report uses your template's styles, margins, headers and footers. Type `{{CONTENT}}` in the template where the report should go; `{{TITLE}}`, `{{DATE}}` and `{{PROFILE}}` are filled in. An Evidence table (claim, source, quote, check) and a source list are added at the end.
- **LaTeX (main .tex plus .cls, .sty, .bst, or a .zip):** new manuscripts in the profile start from the default template, manuscripts opened from an answer are put onto it, and **Template** in the editor moves any manuscript onto a template while keeping your title, authors and text. Class and style files are copied next to the manuscript when it saves to GitHub.

Built files download straight away and, if GitHub is set up, are also saved to `profiles/<folder>/outputs/`.

## How it works

Two switches next to the message box turn Claude and ChatGPT on or off. Your choice is remembered.

| Button | What happens |
|---|---|
| Send, one model on | That model answers; the answer is kept automatically. |
| Send, both on | Both answer side by side. Click Keep on one, or Edit and keep to merge them. |
| Run debate (both on) | Both answer independently, then read each other's answer and argue for the set number of rounds (default 3). You see only the agreed answer at the end; the transcript is available underneath. Stop ends it early. |
| Search web | Each model that is on searches the web. Every source found goes into a single shared pool, the app reads each page, and from then on both models work from the same material. |
| Make image (ChatGPT on) | ChatGPT generates an image. Claude's API cannot generate images. For charts and diagrams, ask for a figure: the models write Python or SVG, and the "Run figure" button draws it in the app. |

You can switch models on and off between messages. A model that was off still receives the full kept history when you turn it back on.

Links pasted in a message are read automatically and added to the shared sources. You can also attach files (in the Sources panel or with Attach), or add files from your GitHub repo. Open Sources to untick or remove anything.

**No full access.** If a page only shows an abstract or a login screen, the source is marked "No full access". Open it with your university login, download the PDF and click Attach PDF on that source; both models then read the full text.

**Evidence rule** (Settings > Writing, on by default). Every fact or number must carry a marker such as [S3: "exact quote"]. The app checks each quote against the source text: green means found, orange means partly found, red means not found or no source. Click a marker to see the quote highlighted in the source. Sentences with numbers but no marker are counted under the answer.

Experts are instruction sets (for example a SKILL.md) that you save once and choose per message. The same expert is given to both models.

## Manuscript editor

Click **Manuscripts** to open a .tex file from your repository (for example `main.tex`) or start a blank one. Any answer that contains a LaTeX manuscript also gets an **Open in editor** button. The paper opens on the right as formatted text; drag the handle between the two sides to change the width (double-click it to reset).

- Type straight into the formatted text. Only the paragraph you change is rewritten in the LaTeX; everything else keeps its exact source.
- Equations, figures, tables, TikZ and other environments are locked blocks: click one to edit its LaTeX. The title block opens the preamble. **LaTeX** shows the whole source.
- Select any text and your next prompt is about that passage. Each model answers with a rewrite; **Apply to selection** puts it into the paper (and keeps that answer as the shared history). Run debate works the same way and gives one agreed rewrite.
- While a manuscript is open, the chat is that manuscript's own chat, and both models see the full LaTeX. Closing the editor returns you to the standalone chat, which knows nothing about the manuscript.
- **Undo / Redo** (Ctrl or Cmd + Z, Shift for redo) cover typing, applied rewrites and restored versions.
- **Saving:** every change is saved on this device at once. If the manuscript has a GitHub path, it autosaves to the `ai-workspace` branch about 15 seconds after you stop typing (Ctrl or Cmd + S saves immediately). **Versions** keeps the last five editing sessions; a version is recorded each time you close the editor after making changes. **GitHub > Send to Overleaf** opens a pull request into your main branch.
- Figures from `\includegraphics` are loaded from your repository (PNG, JPG, SVG or the first page of a PDF).

## Put it online with GitHub Pages (free)

1. Create a new repository on GitHub, for example `academic-debate`. It can be public, because the code contains no keys.
2. Upload every file in this folder to it (Add file > Upload files).
3. Go to Settings > Pages, set Source to "Deploy from a branch", choose `main` and `/ (root)`, then Save.
4. After a minute the app is live at `https://<your-username>.github.io/academic-debate/`.

## Install it on Mac or Windows

Open that address in Chrome or Edge, then choose the install icon in the address bar (or menu > Cast, save and share > Install page as app). It then opens in its own window and appears in your Applications folder or Start menu. Safari on macOS 14 or later can also do this with File > Add to Dock.

## First-time setup in the app

1. Open Settings and paste your Anthropic key and your OpenAI key.
2. Click "Load model lists" and choose a model and reasoning effort for each side. Higher effort means the model thinks longer before answering: more careful, slower and more expensive.
3. For GitHub, create a fine-grained token at github.com > Settings > Developer settings > Personal access tokens, limited to your paper repository, with Contents and Pull requests set to Read and write. Enter it with the manuscript repository (`username/paper`), the main branch name (Overleaf projects usually use `master`) and a private data repository (see below).
4. Press **Check setup** at the top of Settings. It tests each key, the chosen models, the search index, GitHub (including writing to the data branch), Crossref and OpenAlex in a few seconds, and says what to fix for anything that fails. It costs a few tokens.

If a model rejects the effort setting, or OpenAI streams a model only for verified organisations, the app retries without that setting and remembers it for that model. Check setup tests again from scratch, so a fixed account is noticed.

## Keeping your data private

The app on GitHub Pages is only the program; a stranger who opens it sees an empty app. Your profiles, papers, claims, search index, chats and skills go to the **data repository** in Settings, and only someone with your GitHub token can read it. That repository must be private: the app refuses to sync to a public one, and Check setup shows it in red. Create one on GitHub (New repository, Private), for example `username/research-data`, add it to your token's repository access, and enter it as Data repository. If you leave the field empty, the manuscript repository is used, which then also has to be private.

## Nightly learning (app closed)

A scheduled GitHub job can do the learning every night, so papers you add during the day are read, reviewed and indexed by morning without the app open. It runs the app itself in a headless browser on GitHub's servers, learns every profile, runs the literature watch when it is due, and syncs back. Your devices pick up the results on their next sync with no extra model cost.

1. In Settings, press **Turn on nightly learning**. The app adds `.github/workflows/nightly-learning.yml` to your private data repository. Your token needs Workflows set to Read and write for this; otherwise the app offers the file to download and add yourself.
2. In that repository on GitHub, open Settings > Secrets and variables > Actions and add `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` as repository secrets (`OPENALEX_KEY` is optional). Secrets are encrypted and never shown again, even to you.

The job runs at 01:43 UTC; to run it now, open Actions > Nightly learning > Run workflow. It writes with the repository's own temporary token, so no GitHub token is stored. Models and reading options come from `config.json`, which the app writes when it syncs (never keys). Each run makes at most 120 model calls and stops after two hours; what is left continues the next night. Private repositories get 2,000 free Actions minutes a month and a typical night takes a few minutes. Check setup shows whether the job is on and how its last run went.

## GitHub and Overleaf

- "Write to repo" on a kept answer creates a new branch, writes the file and opens a pull request. Your main branch, and therefore Overleaf, is unchanged until you merge it on GitHub and then pull in Overleaf.
- "Save to GitHub" stores the whole conversation (Markdown and JSON) in `conversations/` on a separate branch (`ai-workspace` by default).

## Costs

Both and Research use roughly twice the tokens of one model. A three-round debate makes about nine model calls. Reading each link uses one small Claude call.
