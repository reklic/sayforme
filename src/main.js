import {
  isConfigured,
  suggestReplies,
  repliesFromAudio,
  expandKeywords,
  deviceModelStatus,
  downloadDeviceModel,
  warmUpDeviceModel,
  GEMINI_VOICES,
  initAi,
} from "./ai.js";
import { isQuotaError } from "./replies.js";
import { canRecognise, canRecord, listen, record, voicesFor, onVoicesChanged } from "./speech.js";
import { KOKORO_VOICES, configureVoice, sayText, stopSpeaking, prepareKokoro, getKokoroState } from "./voice.js";

const $ = (id) => document.getElementById(id);

const LANG_NAMES = {
  en: "English", es: "Spanish", ru: "Russian", kk: "Kazakh",
  de: "German", fr: "French", ja: "Japanese",
};

// Instant phrases: no AI, no network, always there. The first one is urgent
// and is shown apart from the rest.
const QUICK = {
  en: ["I need help", "Yes", "No", "Thank you", "One moment, please", "Can you repeat that?", "I use this app to speak"],
  es: ["Necesito ayuda", "Sí", "No", "Gracias", "Un momento, por favor", "¿Puede repetirlo?", "Uso esta aplicación para hablar"],
  ru: ["Мне нужна помощь", "Да", "Нет", "Спасибо", "Одну минуту, пожалуйста", "Повторите, пожалуйста", "Я говорю с помощью этого приложения"],
  kk: ["Маған көмек керек", "Иә", "Жоқ", "Рақмет", "Бір сәт күте тұрыңызшы", "Қайталап жіберіңізші", "Мен осы қолданба арқылы сөйлеймін"],
  de: ["Ich brauche Hilfe", "Ja", "Nein", "Danke", "Einen Moment, bitte", "Können Sie das wiederholen?", "Ich spreche mit dieser App"],
  fr: ["J'ai besoin d'aide", "Oui", "Non", "Merci", "Un instant, s'il vous plaît", "Pouvez-vous répéter ?", "J'utilise cette application pour parler"],
  ja: ["助けてください", "はい", "いいえ", "ありがとうございます", "少々お待ちください", "もう一度お願いします", "このアプリで話しています"],
};

// A made-up person, so the app can be tried without typing anything personal.
const SAMPLE_PROFILE = {
  name: "Alex",
  about: "I'm 34 and work as a designer. I lost my voice after throat surgery. I like football and strong coffee.",
  people: "My wife is Dana. I see Dr. Lee on Tuesdays. I live on Oak Street.",
  style: "Short, friendly, a bit of humour",
};

// Label shown above a reply so "yes" and "no" can be found without reading.
const KIND_LABELS = { yes: "Yes", no: "No", ask: "Ask", me: "About me", say: "Neutral" };

const IDLE_PROMPT = "Tap Listen when someone speaks to you.";

const ICONS = {
  device:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="4" y="4" width="8" height="8" rx="1.6"/><path d="M6.5 1.5v2M9.5 1.5v2M6.5 12.5v2M9.5 12.5v2M1.5 6.5h2M1.5 9.5h2M12.5 6.5h2M12.5 9.5h2"/></svg>',
  cloud:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M4.6 12.5a3.1 3.1 0 0 1-.4-6.2 4 4 0 0 1 7.7 1 2.6 2.6 0 0 1-.4 5.2z"/></svg>',
};

// ---------- state ----------

const DEFAULT_PROFILE = { name: "", about: "", people: "", style: "", locale: "en-US", rate: "1", voice: "", mode: "auto" };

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
let lastSaid = "";
let session = null; // active listen/record handle
let requestId = 0;
let levelTimer = 0;
let useRecorder = !canRecognise; // set when the browser's speech recognition turns out not to work
let currentReplies = []; // what is on screen, so "More options" can ask for different ones
let startingToListen = false; // true while the microphone permission prompt is open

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
  // Screen readers hear the final sentence once, not every interim word.
  if (!cls) $("live").textContent = `They said: ${text}`;
}

/** `ms` is the time until the first reply could be tapped; `totalMs` until all were written. */
function setSource(onDevice, ms, totalMs = ms) {
  const el = $("source");
  const fmt = (v) => (v < 1000 ? `${v} ms` : `${(v / 1000).toFixed(1)} s`);
  const time = fmt(ms);
  el.title = `Written ${onDevice ? "on this device" : "in the cloud"}. First reply after ${fmt(ms)}, all replies after ${fmt(totalMs)}. Opens settings.`;
  el.innerHTML = `${onDevice ? ICONS.device : ICONS.cloud}<span>${onDevice ? "On device" : "Cloud"}</span><time>${time}</time>`;
  el.className = `source ${onDevice ? "device" : "cloud"}`;
  el.hidden = false;
  // Replay the pop so a change of source is noticed.
  void el.offsetWidth;
  el.classList.add("pop");
}

/** The whole conversation so far, at the bottom of the page, newest turn first. */
function renderThread() {
  $("thread").replaceChildren(
    ...history
      .slice(-20)
      .reverse()
      .map((t) => {
        const li = document.createElement("li");
        li.className = t.who;
        li.textContent = t.text;
        return li;
      })
  );
  $("threadSection").hidden = !history.length;
}

function skeleton() {
  const d = document.createElement("div");
  d.className = "skeleton";
  return d;
}

function replyButton(reply) {
  const b = document.createElement("button");
  b.className = "reply";
  b.dataset.kind = reply.kind;
  b.dataset.text = reply.text;
  if (KIND_LABELS[reply.kind]) {
    const kind = document.createElement("span");
    kind.className = "kind";
    kind.textContent = KIND_LABELS[reply.kind];
    b.append(kind);
  }
  const text = document.createElement("span");
  text.className = "text";
  text.textContent = reply.text;
  const eq = document.createElement("span");
  eq.className = "eq";
  eq.setAttribute("aria-hidden", "true");
  eq.innerHTML = "<i></i><i></i><i></i><i></i>";
  b.append(text, eq);
  b.onclick = () => say(reply.text, b);
  return b;
}

/**
 * Show replies. While `pending`, replies that have not arrived yet are shown as
 * placeholders. Replies already on screen are left untouched, so a reply never
 * jumps or re-animates under the user's finger while the rest stream in.
 */
function showReplies(replies, pending = false) {
  currentReplies = replies;
  const box = $("replies");
  const wanted = pending ? Math.max(4, replies.length) : replies.length;
  for (let i = 0; i < wanted; i++) {
    const current = box.children[i];
    const reply = replies[i];
    const same = reply
      ? current?.classList.contains("reply") && current.dataset.text === reply.text && current.dataset.kind === reply.kind
      : current?.classList.contains("skeleton");
    if (same) continue;
    const node = reply ? replyButton(reply) : skeleton();
    if (current) current.replaceWith(node);
    else box.append(node);
  }
  while (box.children.length > wanted) box.lastChild.remove();
  $("repliesSection").hidden = !wanted;
  $("more").hidden = pending || !replies.length;
}

/** Bring what they said and all four replies into view, above the Listen dock. */
function focusReplies() {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  $("heard").closest("section").scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
}

function renderQuick() {
  const phrases = QUICK[profile.locale.slice(0, 2)] || QUICK.en;
  $("quick").replaceChildren(
    ...phrases.map((text, i) => {
      const b = document.createElement("button");
      b.className = i === 0 ? "chip urgent" : "chip";
      b.textContent = text;
      b.onclick = () => say(text);
      return b;
    })
  );
}

// ---------- actions ----------

/** A short message about the voice: under the voice list in Profile, and under the replies otherwise. */
function voiceNote(text) {
  $("voiceHint").textContent = text;
  if (!$("profile").open) setStatus(text);
}

/** Speak a reply. `button` is the reply that was tapped, if any. */
function say(text, button) {
  text = text.trim();
  if (!text) return;
  // Stop listening first, or the microphone would hear the app's own voice.
  // What was being heard or recorded is discarded.
  if (session) {
    session.abort();
    setListenState("idle");
  }
  for (const other of $("replies").children) other.classList.remove("spoken", "speaking");
  button?.classList.add("spoken", "speaking");
  $("said").classList.add("speaking");
  setStatus("");
  sayText(text, {
    voice: profile.voice,
    locale: profile.locale,
    rate: Number(profile.rate),
    style: profile.style,
    onEnd: () => {
      button?.classList.remove("speaking");
      if (lastSaid === text) $("said").classList.remove("speaking");
    },
  });
  history.push({ who: "me", text });
  lastSaid = text;
  $("saidText").textContent = text;
  $("said").hidden = false;
  renderThread();
}

function showLarge() {
  if (!lastSaid) return;
  // Shorter replies get bigger type; long ones still fit one screen.
  const size = Math.max(34, Math.min(88, 520 / Math.sqrt(lastSaid.length)));
  $("showText").style.setProperty("--size", `${size}px`);
  $("showText").textContent = lastSaid;
  $("show").showModal();
}

function friendly(err) {
  const msg = String(err?.message || err);
  console.error("[SayForMe]", err);
  // While developing, show the raw error: it names the exact cause.
  if (import.meta.env.DEV) return msg;
  if (/not configured/i.test(msg)) return msg;
  if (isQuotaError(err))
    return "The reply service has reached its usage limit for now. Quick phrases and typing your own reply still work.";
  if (/timeout|timed out|abort/i.test(msg))
    return "That took too long. Check your connection and try again. Quick phrases still work.";
  if (/app.?check|403|permission/i.test(msg))
    return "The reply service refused the request. Reload the page and try again.";
  if (/on.?device|unavailable|LanguageModel/i.test(msg) && profile.mode === "device")
    return "The on-device model is not available in this browser. Switch to Auto in Profile.";
  if (!navigator.onLine) return "You are offline and no on-device model is available here. Quick phrases still work.";
  return msg.length > 160 ? "Something went wrong. Try again." : msg;
}

/** "idle" | "live" | "busy" */
function setListenState(state) {
  const el = $("listen");
  el.classList.toggle("live", state === "live");
  el.classList.toggle("busy", state === "busy");
  $("listenLabel").textContent =
    state === "live" ? "Listening… tap to stop" : state === "busy" ? "Writing replies…" : "Listen";
  if (state !== "live") session = null;
}

/** Make the wave jump when words arrive, then settle. */
function bumpWave() {
  const wave = $("listen").querySelector(".wave");
  wave.style.setProperty("--level", "1");
  clearTimeout(levelTimer);
  levelTimer = setTimeout(() => wave.style.setProperty("--level", "0.35"), 420);
}

async function generate(heard, { remember = true, avoid = [] } = {}) {
  heard = heard.trim();
  if (!heard) return;
  const id = ++requestId;
  lastHeard = heard;
  if (remember) history.push({ who: "other", text: heard });
  setHeard(heard);
  renderThread();
  showReplies([], true);
  setStatus("");
  setListenState("busy");
  focusReplies();
  try {
    // The latest thing they said is passed separately, so leave it out of the
    // history block. Anything I said after it stays in.
    const latest = history.map((t) => t.who).lastIndexOf("other");
    const past = history.filter((_, i) => i !== latest);
    const out = await suggestReplies(
      heard,
      aiProfile(),
      past,
      profile.mode,
      (partial) => {
        if (id === requestId) showReplies(partial, true); // replies appear one by one as they are written
      },
      { avoid }
    );
    if (id !== requestId) return;
    showReplies(out.replies);
    setSource(out.onDevice, out.firstMs, out.ms);
  } catch (err) {
    if (id !== requestId) return;
    showReplies([]);
    setStatus(friendly(err), true);
  } finally {
    if (id === requestId && !session) setListenState("idle");
  }
}

async function generateFromAudio(audio) {
  const id = ++requestId;
  setHeard("Transcribing…", "interim");
  showReplies([], true);
  setStatus("");
  setListenState("busy");
  try {
    const out = await repliesFromAudio(audio.base64, audio.mimeType, aiProfile(), history);
    if (id !== requestId) return;
    if (!out.transcript) {
      showReplies([]);
      setHeard("I couldn't hear anything. Try again.", "placeholder");
      return;
    }
    lastHeard = out.transcript;
    history.push({ who: "other", text: out.transcript });
    setHeard(out.transcript);
    renderThread();
    showReplies(out.replies);
    setSource(false, out.ms);
    focusReplies();
  } catch (err) {
    if (id !== requestId) return;
    showReplies([]);
    setHeard(IDLE_PROMPT, "placeholder");
    setStatus(friendly(err), true);
  } finally {
    if (id === requestId && !session) setListenState("idle");
  }
}

async function toggleListen() {
  if (session) return session.stop();
  if (startingToListen) return; // the microphone prompt is still open
  stopSpeaking();
  const onError = (msg) => setStatus(msg, true);

  if (!useRecorder) {
    setListenState("live");
    setHeard("…", "interim");
    setStatus("");
    try {
      session = listen(profile.locale, {
        onInterim: (text) => {
          setHeard(text, "interim");
          bumpWave();
        },
        onError: (msg, code) => {
          // Some browsers expose speech recognition that never works (in-app
          // browsers, unsupported languages). Record audio for Gemini instead.
          const broken = ["service-not-allowed", "language-not-supported", "network"].includes(code);
          if (broken && canRecord && isConfigured) {
            useRecorder = true;
            return setStatus("Live captions are not available in this browser. Tap Listen again to record instead.");
          }
          onError(msg);
        },
        onEnd: (text) => {
          setListenState("idle");
          if (text) generate(text);
          else setHeard(lastHeard || IDLE_PROMPT, lastHeard ? "" : "placeholder");
        },
      });
    } catch {
      setListenState("idle");
      onError("Could not start listening. Try again.");
    }
  } else if (profile.mode === "device") {
    // Recording is understood by cloud Gemini, which "This device only" rules out.
    onError("Live captions are not available in this browser, and This device only does not send audio to the cloud. Type what they said, or switch to Auto in Profile.");
  } else if (canRecord) {
    // No working speech recognition (e.g. Firefox): send the audio to cloud Gemini.
    startingToListen = true;
    setListenState("live");
    setHeard("Recording…", "interim");
    try {
      session = await record({
        onError: (msg) => { setListenState("idle"); onError(msg); },
        onEnd: (audio) => {
          setListenState("idle");
          if (audio) generateFromAudio(audio);
          else setHeard(lastHeard || IDLE_PROMPT, lastHeard ? "" : "placeholder");
        },
      });
    } finally {
      startingToListen = false;
    }
    if (!session) setListenState("idle");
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
    // Do not overwrite anything typed while the sentence was being written.
    if (input.value.trim() === words) input.value = out.sentence;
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

/** Fill the voice picker for the chosen language, most natural voices first. */
function fillVoices(selected = $("voice").value) {
  const locale = $("profileForm").elements.locale.value;
  const group = (label, options) => {
    const g = document.createElement("optgroup");
    g.label = label;
    g.append(...options);
    return g;
  };
  const gemini = isConfigured ? GEMINI_VOICES.map((name) => new Option(name, `gemini:${name}`)) : [];
  const neural = locale.startsWith("en")
    ? KOKORO_VOICES.map(([id, name]) => new Option(name, `kokoro:${id}`))
    : [];
  const device = voicesFor(locale).map((v) => new Option(v.name, v.voiceURI));
  $("voice").replaceChildren(
    new Option("Automatic (device voice)", ""),
    ...(neural.length ? [group("Natural voices on this device (private, no limit)", neural)] : []),
    ...(gemini.length ? [group("Gemini voices (cloud, limited daily use)", gemini)] : []),
    ...(device.length ? [group("Voices on this device", device)] : [])
  );
  $("voice").value = [...neural, ...gemini, ...device].some((o) => o.value === selected) ? selected : "";
  updatePreviewButton();
}

/**
 * The button next to the voice list. For a natural on-device voice it is
 * Download until the voice is on the device, then Preview. On a device found
 * too slow for it, Try again repeats the speed check.
 */
function updatePreviewButton() {
  const state = $("voice").value.startsWith("kokoro:") ? getKokoroState() : "ready";
  $("preview").textContent =
    { idle: "Download", failed: "Download", loading: "Downloading…", slow: "Try again" }[state] || "Preview";
  $("preview").disabled = state === "loading";
}

function previewVoice() {
  if ($("voice").value.startsWith("kokoro:") && getKokoroState() !== "ready") {
    return prepareKokoro({ force: true }); // nothing is spoken until the voice is on the device
  }
  const form = $("profileForm");
  const locale = form.elements.locale.value;
  const sample = (QUICK[locale.slice(0, 2)] || QUICK.en).at(-1);
  $("preview").disabled = true;
  sayText(sample, {
    voice: $("voice").value,
    locale,
    rate: Number(form.elements.rate.value),
    style: form.elements.style.value.trim(),
    onEnd: updatePreviewButton,
  });
}

function openProfile() {
  const form = $("profileForm");
  form.elements.locale.value = profile.locale;
  fillVoices(profile.voice);
  for (const [k, v] of Object.entries(profile)) if (form.elements[k]) form.elements[k].value = v;
  refreshDeviceStatus();
  $("profile").showModal();
}

function saveProfile() {
  const form = $("profileForm");
  for (const k of Object.keys(DEFAULT_PROFILE)) profile[k] = form.elements[k].value.trim();
  if (profile.voice.startsWith("kokoro:")) prepareKokoro();
  // Switching to an on-device mode or another language: get the model ready now.
  if (profile.mode !== "cloud") warmUpDeviceModel(profile.locale.slice(0, 2));
  save("sayforme.profile", profile);
  document.documentElement.lang = profile.locale.slice(0, 2);
  renderQuick();
}

// ---------- wiring ----------

$("listen").onclick = toggleListen;
$("more").onclick = () =>
  generate(lastHeard, { remember: false, avoid: currentReplies.map((r) => r.text) });
$("expand").onclick = expand;
$("openProfile").onclick = openProfile;
$("source").onclick = openProfile;
$("profileForm").onsubmit = saveProfile;
$("showLarge").onclick = showLarge;
$("preview").onclick = previewVoice;
$("voice").onchange = updatePreviewButton;
$("profileForm").elements.locale.onchange = () => fillVoices("");
onVoicesChanged(() => $("profile").open && fillVoices());
$("show").onclick = () => $("show").close();

$("heardForm").onsubmit = (e) => {
  e.preventDefault();
  generate($("heardInput").value);
  $("heardInput").value = "";
  $("heardInput").closest("details").open = false;
};
$("ownForm").onsubmit = (e) => {
  e.preventDefault();
  say($("ownInput").value);
  $("ownInput").value = "";
};
$("clearChat").onclick = () => {
  history = [];
  lastHeard = "";
  lastSaid = "";
  requestId++;
  showReplies([]);
  renderThread();
  setStatus("");
  setHeard(IDLE_PROMPT, "placeholder");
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

// Sample profile: try the app without typing anything personal.
function useSampleProfile() {
  profile = { ...profile, ...SAMPLE_PROFILE };
  save("sayforme.profile", profile);
}
$("fillSample").onclick = () => {
  const form = $("profileForm");
  for (const [k, v] of Object.entries(SAMPLE_PROFILE)) form.elements[k].value = v;
};

// First visit: say what this is, then offer to set up the profile that makes replies personal.
$("welcome").addEventListener("close", () => {
  save("sayforme.welcomed", { done: true });
  const choice = $("welcome").returnValue;
  if (choice === "sample") useSampleProfile();
  if (choice === "setup") openProfile();
});

// Desktop Chrome that can run the model but has not downloaded it: offer it up
// front, because otherwise the on-device path stays hidden in Profile.
async function offerDeviceModel() {
  if (!isConfigured || profile.mode === "cloud") return;
  const lang = profile.locale.slice(0, 2);
  if ((await deviceModelStatus(lang)) !== "downloadable") return;
  $("deviceOffer").hidden = false;
  $("deviceOfferNo").onclick = () => ($("deviceOffer").hidden = true);
  $("deviceOfferGo").onclick = async () => {
    $("deviceOfferGo").disabled = true;
    try {
      await downloadDeviceModel(lang, (p) => {
        $("deviceOfferText").textContent = `Downloading the on-device model: ${Math.round(p * 100)}%`;
      });
      $("deviceOfferText").textContent = "Ready. Replies are now written on this device.";
      $("deviceOfferGo").hidden = true;
      $("deviceOfferNo").textContent = "Close";
      warmUpDeviceModel(lang);
    } catch (err) {
      $("deviceOfferText").textContent = friendly(err);
      $("deviceOfferGo").disabled = false;
    }
  };
}

// Keyboard: Space starts and stops listening, 1 to 4 say a reply.
// Buttons are still pressed with Enter.
document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  if (document.querySelector("dialog[open]")) return;
  if (e.target.closest("input, textarea, select, [contenteditable]")) return;
  if (e.key === " ") {
    e.preventDefault();
    toggleListen();
  } else if (/^[1-4]$/.test(e.key)) {
    $("replies").children[Number(e.key) - 1]?.click?.();
  }
});

configureVoice({ note: voiceNote, kokoroChanged: updatePreviewButton });

$("setup").hidden = isConfigured;
document.documentElement.lang = profile.locale.slice(0, 2);
renderQuick();
// Load Firebase and App Check now, so the first reply does not wait for them.
if (isConfigured) initAi();
// Get the local model ready in the background so the first reply is fast, even
// if the user only switches to an on-device mode later. This never downloads
// anything: it only runs when the model is already on the device.
const modelReady = warmUpDeviceModel(profile.locale.slice(0, 2));
offerDeviceModel();
// The on-device voice was chosen earlier: start it now (the model is cached after the first download).
if (profile.voice.startsWith("kokoro:")) modelReady.finally(prepareKokoro); // one heavy start-up at a time
if (!load("sayforme.welcomed", {}).done && !profile.name && !profile.about) $("welcome").showModal();
