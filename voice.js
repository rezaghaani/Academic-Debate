/* Academic Debate: dictation and voice notes.
   The microphone button dictates into the message box: live, free speech
   recognition where the browser has it (Chrome, Edge, Safari), otherwise
   recording and OpenAI transcription with your key. "Note" saves whatever is in
   the message box, typed or dictated, as a note in the profile's library, where
   it is learned and searchable like any document. */
"use strict";

const VOICE = { rec: null, media: null, chunks: [], on: false };
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
function setMic(on, label) {
  VOICE.on = on;
  const b = $("btnMic"); b.classList.toggle("rec", on); b.textContent = label || (on ? "Stop" : "Dictate");
}
async function toggleDictation() {
  if (VOICE.on) { VOICE.rec?.stop(); VOICE.media?.stop(); VOICE.rec = null; setMic(false); return; }
  const input = $("input"), base = input.value ? input.value.replace(/\s*$/, " ") : "";
  if (SpeechRec) {
    const rec = new SpeechRec(); VOICE.rec = rec;
    rec.lang = navigator.language || "en-GB"; rec.interimResults = true; rec.continuous = true;
    let done = "";
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) done += r[0].transcript + " "; else interim += r[0].transcript; }
      input.value = base + done + interim; autoGrow(); S.lastTyped = Date.now();
    };
    rec.onerror = (e) => { if (e.error === "not-allowed") status("Microphone access was refused. Allow it in the browser's site settings.", true); };
    rec.onend = () => { if (VOICE.rec === rec && VOICE.on) { try { rec.start(); } catch { setMic(false); } } };
    try { rec.start(); setMic(true); status("Listening… press Stop when you're done."); } catch (e) { status(e.message, true); }
    return;
  }
  if (!cfg("oaiKey")) { status("This browser has no built-in dictation. Add an OpenAI key in Settings to use transcription instead.", true); return; }
  let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { status("Microphone access was refused.", true); return; }
  const mr = new MediaRecorder(stream); VOICE.media = mr; VOICE.chunks = [];
  mr.ondataavailable = (e) => VOICE.chunks.push(e.data);
  mr.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop()); setMic(false, "Transcribing…"); $("btnMic").disabled = true;
    try { input.value = base + await transcribe(new Blob(VOICE.chunks, { type: mr.mimeType || "audio/webm" })); autoGrow(); status(""); }
    catch (e) { status("Transcription failed: " + e.message, true); }
    finally { $("btnMic").disabled = false; setMic(false); }
  };
  mr.start(); setMic(true); status("Recording… press Stop when you're done.");
}
async function transcribe(blob) {
  const ext = /mp4|m4a/.test(blob.type) ? "m4a" : /ogg/.test(blob.type) ? "ogg" : "webm";
  for (const model of ["gpt-4o-transcribe", "whisper-1"]) {
    const fd = new FormData(); fd.append("file", blob, "note." + ext); fd.append("model", model);
    const r = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { authorization: "Bearer " + cfg("oaiKey") }, body: fd });
    const d = await r.json().catch(() => ({}));
    if (r.ok) return d.text || "";
    if (!/model|not found|does not exist/i.test(d.error?.message || "")) throw new Error(d.error?.message || r.status);
  }
  throw new Error("No transcription model available.");
}
function saveNote() {
  const text = $("input").value.trim();
  if (!text) { status("Type or dictate a note first, then press Note.", true); return; }
  const when = new Date();
  const s = addSource({ title: `Note, ${when.toLocaleDateString(undefined, { day: "numeric", month: "short" })} ${when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}: ${text.split(/\s+/).slice(0, 8).join(" ")}`, text: text + "\n", by: "you" });
  s.access = "full"; s.note = true; s.learn = {};
  $("input").value = ""; autoGrow(); saveProfiles(); renderSources(); kickLearning();
  status(`Saved as a note in ${S.profile.name}'s library. It will be searchable once learned.`);
}
function initVoice() {
  $("btnMic").onclick = toggleDictation;
  $("btnNote").onclick = saveNote;
  $("btnFigure").onclick = () => openFigureMaker();
}
