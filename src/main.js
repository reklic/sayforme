import {
  isConfigured,
  suggestReplies,
  repliesFromAudio,
  expandKeywords,
  deviceModelStatus,
  downloadDeviceModel,
  warmUpDeviceModel,
} from "./ai.js";
import { canRecognise, canRecord, listen, record, speak } from "./speech.js";

const $ = (id) => document.getElementById(id);

const LANG_NAMES = {
  en: "English", es: "Spanish", ru: "Russian", kk: "Kazakh",
  de: "German", fr: "French", ja: "Japanese",
};

// Instant phrases: no AI, no network, always there.
const QUICK = {
  en: ["Yes", "No", "Thank you", "One moment, please", "Can you repeat that?", "I use this app to speak"],
  es: ["Sí", "No", "Gracias", "Un momento, por favor", "¿Puede repetirlo?", "Uso esta aplicación para hablar"],
  ru: ["Да", "Нет", "Спасибо", "Одну минуту, пожалуйста", "Повторите, пожалуйста", "Я говорю с помощью этого приложения"],
};

// ---------- state ----------

const DEFAULT_PROFILE = { name: "", about: "", people: "", style: "", locale: "en-US", rate: "1", mode: "auto" };

function load(key, fallback) {
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem(key) || "{}") };
  } catch {
    return { ...fallback };
  }
}
function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode or storage disabled: keep working in memory */
  }
}

let profile = load("sayforme.profile", DEFAULT_PROFILE);
let history = []; // [{ who: "other" | "me", text }]
let lastHeard = "";
let session = null; // active listen/record handle
let requestId = 0;

function aiProfile() {
  const lang = profile.locale.slice(0, 2);
  return { ...profile, lang, langName: LANG_NAMES[lang] || "English" };
}

// ---------- rendering ----------

function setStatus(text, isError = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
}

function setHeard(text, cls = "") {
  $("heard").textContent = text;
  $("heard").className = `heard-text ${cls}`.trim();
}

function setSource(onDevice, ms) {
  const el = $("source");
  const time = ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
  el.textContent = `${onDevice ? "On device" : "Cloud"} · ${time}`;
  el.className = `badge ${onDevice ? "device" : "cloud"}`;
  el.hidden = false;
}

function showSkeleton() {
  $("replies").replaceChildren(
    ...Array.from({ length: 4 }, () => Object.assign(document.createElement("div"), { className: "skeleton" }))
  );
}

function showReplies(replies) {
  $("replies").replaceChildren(
    ...replies.map((text) => {
      const b = document.createElement("button");
      b.className = "reply";
      b.textContent = text;
      b.onclick = () => {
        say(text);
        for (const other of $("replies").children) other.classList.remove("spoken");
        b.classList.add("spoken");
      };
      return b;
    })
  );
  $("more").hidden = !replies.length;
}

function renderQuick() {
  const phrases = QUICK[profile.locale.slice(0, 2)] || QUICK.en;
  $("quick").replaceChildren(
    ...phrases.map((text) => {
      const b = document.createElement("button");
      b.className = "chip";
      b.textContent = text;
      b.onclick = () => say(text);
      return b;
    })
  );
}

// ---------- actions ----------

function say(text) {
  text = text.trim();
  if (!text) return;
  speak(text, profile.locale, Number(profile.rate));
  history.push({ who: "me", text });
  $("said").textContent = `You said: ${text}`;
  $("said").hidden = false;
}

function friendly(err) {
  const msg = String(err?.message || err);
  console.error("[SayForMe]", err);
  // While developing, show the raw error: it names the exact cause.
  if (import.meta.env.DEV) return msg;
  if (/not configured/i.test(msg)) return msg;
  if (/app.?check|403|permission/i.test(msg)) {
    const code = (msg.match(/\(([a-z-]+\/[a-z-]+)\)/gi) || []).join(" ");
    return `Firebase rejected the request. Check the App Check setup (see README). ${code}`.trim();
  }
  if (/on.?device|unavailable|LanguageModel/i.test(msg) && profile.mode === "device")
    return "The on-device model is not available in this browser. Switch to Auto in Profile.";
  if (!navigator.onLine) return "You are offline and no on-device model is available here.";
  return msg.length > 160 ? "Something went wrong. Try again." : msg;
}

async function generate(heard, { remember = true } = {}) {
  heard = heard.trim();
  if (!heard) return;
  const id = ++requestId;
  lastHeard = heard;
  if (remember) history.push({ who: "other", text: heard });
  setHeard(heard);
  showSkeleton();
  $("more").hidden = true;
  setStatus("Thinking of replies…");
  try {
    // The latest "other" turn is passed separately, so leave it out of the history block.
    const past = history.slice(0, history.map((t) => t.who).lastIndexOf("other"));
    const out = await suggestReplies(heard, aiProfile(), past, profile.mode);
    if (id !== requestId) return;
    showReplies(out.replies);
    setSource(out.onDevice, out.ms);
    setStatus("");
  } catch (err) {
    if (id !== requestId) return;
    showReplies([]);
    setStatus(friendly(err), true);
  }
}

async function generateFromAudio(audio) {
  const id = ++requestId;
  setHeard("Transcribing…", "interim");
  showSkeleton();
  setStatus("Listening to the recording…");
  try {
    const out = await repliesFromAudio(audio.base64, audio.mimeType, aiProfile(), history);
    if (id !== requestId) return;
    if (!out.transcript) {
      showReplies([]);
      setHeard("I couldn't hear anything. Try again.", "placeholder");
      return setStatus("");
    }
    lastHeard = out.transcript;
    history.push({ who: "other", text: out.transcript });
    setHeard(out.transcript);
    showReplies(out.replies);
    setSource(false, out.ms);
    setStatus("");
  } catch (err) {
    if (id !== requestId) return;
    showReplies([]);
    setHeard("Tap Listen when someone speaks to you.", "placeholder");
    setStatus(friendly(err), true);
  }
}

function setListening(on) {
  $("listen").classList.toggle("live", on);
  $("listenLabel").textContent = on ? "Listening… tap to stop" : "Listen";
  if (!on) session = null;
}

async function toggleListen() {
  if (session) return session.stop();
  if ("speechSynthesis" in self) speechSynthesis.cancel();
  const onError = (msg) => setStatus(msg, true);

  if (canRecognise) {
    setListening(true);
    setHeard("…", "interim");
    setStatus("");
    try {
      session = listen(profile.locale, {
        onInterim: (text) => setHeard(text, "interim"),
        onError,
        onEnd: (text) => {
          setListening(false);
          if (text) generate(text);
          else setHeard(lastHeard || "Tap Listen when someone speaks to you.", lastHeard ? "" : "placeholder");
        },
      });
    } catch {
      setListening(false);
      onError("Could not start listening. Try again.");
    }
  } else if (canRecord) {
    // No built-in speech recognition (e.g. Firefox): send the audio to cloud Gemini.
    setListening(true);
    setHeard("Recording…", "interim");
    session = await record({
      onError: (msg) => { setListening(false); onError(msg); },
      onEnd: (audio) => {
        setListening(false);
        if (audio) generateFromAudio(audio);
      },
    });
    if (!session) setListening(false);
  } else {
    onError("This browser has no microphone support. Type what they said instead.");
  }
}

async function expand() {
  const input = $("ownInput");
  const words = input.value.trim();
  if (!words) return input.focus();
  $("expand").disabled = true;
  setStatus("Writing your sentence…");
  try {
    const out = await expandKeywords(words, aiProfile(), history, profile.mode);
    input.value = out.sentence;
    setSource(out.onDevice, out.ms);
    setStatus("");
  } catch (err) {
    setStatus(friendly(err), true);
  } finally {
    $("expand").disabled = false;
  }
}

// ---------- profile dialog ----------

async function refreshDeviceStatus() {
  const status = await deviceModelStatus(profile.locale.slice(0, 2));
  const text = {
    available: "On-device model: ready. Replies can be written without sending anything to the cloud.",
    downloadable: "On-device model: supported here, not downloaded yet.",
    downloading: "On-device model: downloading…",
    unavailable: "On-device model: not available in this browser, so replies use the cloud.",
  }[status];
  $("deviceStatus").textContent = text || "";
  $("download").hidden = !(status === "downloadable" && isConfigured);
}

function openProfile() {
  const form = $("profileForm");
  for (const [k, v] of Object.entries(profile)) if (form.elements[k]) form.elements[k].value = v;
  refreshDeviceStatus();
  $("profile").showModal();
}

function saveProfile() {
  const form = $("profileForm");
  for (const k of Object.keys(DEFAULT_PROFILE)) profile[k] = form.elements[k].value.trim();
  save("sayforme.profile", profile);
  document.documentElement.lang = profile.locale.slice(0, 2);
  renderQuick();
}

// ---------- wiring ----------

$("listen").onclick = toggleListen;
$("more").onclick = () => generate(lastHeard, { remember: false });
$("expand").onclick = expand;
$("openProfile").onclick = openProfile;
$("profileForm").onsubmit = saveProfile;

$("heardForm").onsubmit = (e) => {
  e.preventDefault();
  generate($("heardInput").value);
  $("heardInput").value = "";
};
$("ownForm").onsubmit = (e) => {
  e.preventDefault();
  say($("ownInput").value);
  $("ownInput").value = "";
};
$("clearChat").onclick = () => {
  history = [];
  lastHeard = "";
  showReplies([]);
  setHeard("Tap Listen when someone speaks to you.", "placeholder");
  $("said").hidden = true;
  $("source").hidden = true;
  $("profile").close();
};
$("download").onclick = async () => {
  $("download").disabled = true;
  try {
    await downloadDeviceModel(profile.locale.slice(0, 2), (p) => {
      $("deviceStatus").textContent = `On-device model: downloading ${Math.round(p * 100)}%`;
    });
  } catch (err) {
    $("deviceStatus").textContent = friendly(err);
  }
  $("download").disabled = false;
  refreshDeviceStatus();
};

$("setup").hidden = isConfigured;
// Warm the local model in the background so the first reply is fast.
if (profile.mode !== "cloud") warmUpDeviceModel(profile.locale.slice(0, 2));
renderQuick();
// First visit: ask for the profile, because it is what makes replies personal.
if (!profile.name && !profile.about) openProfile();
