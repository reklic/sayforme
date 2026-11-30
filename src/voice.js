// Speaking a sentence out loud.
//
// One rule above all: once the user asks for a sentence, they hear it. So every
// sentence goes through the same steps:
//
//   1. The newest sentence replaces whatever was being spoken.
//   2. A device voice starts at once. A generated voice (the on-device neural
//      voice, or Gemini) gets one deadline to produce its first sound.
//   3. Until that first sound, any error or the deadline hands the sentence to
//      a device voice. After it, a stall ends the sentence cleanly instead.
//   4. onEnd fires exactly once per sentence, however it ended.

import { isConfigured, streamSpeech, synthesizeSpeech } from "./ai.js";
import { isQuotaError } from "./replies.js";
import {
  canSpeak, speak, primeSpeech,
  unlockAudio, audioRunning, createPlayer, pcm16Decoder, readWav,
} from "./speech.js";

// On-device neural voices (Kokoro). English only. The model itself is loaded
// from src/kokoro.js the first time one of these is used.
export const KOKORO_VOICES = [
  ["af_heart", "Heart"],
  ["af_bella", "Bella"],
  ["af_nicole", "Nicole"],
  ["am_michael", "Michael"],
  ["am_fenrir", "Fenrir"],
  ["am_puck", "Puck"],
  ["bf_emma", "Emma (British)"],
  ["bm_george", "George (British)"],
];

const GEMINI_FIRST_SOUND_MS = 6000;
const GEMINI_PAUSE_AFTER_QUOTA_MS = 5 * 60 * 1000;
const STALL_MS = 5000; // a stream that goes quiet this long after it started is over
const KOKORO_TOO_SLOW_MS = 2000; // one short sentence, measured once after loading
const KOKORO_CHECK_LIMIT_MS = 20000;
const KOKORO_VERDICT_KEY = "sayforme.kokoro";
const PACE = { 0.8: "slow, clear pace", 1: "natural pace", 1.2: "brisk pace" };

const after = (ms, value) => new Promise((resolve) => setTimeout(resolve, ms, value));
const kokoroModule = () => import("./kokoro.js");

let hooks = { note() {}, kokoroChanged() {} };
/** note(text) shows a short message to the user; kokoroChanged() is called when the neural voice changes state. */
export function configureVoice(next) {
  hooks = { ...hooks, ...next };
}

// ---------- the sentence being spoken ----------

let current = null;

/** Stop whatever is being spoken. Its onEnd fires. */
export function stopSpeaking() {
  current?.finish();
}

// ---------- generated audio kept for repeats ----------

const heard = new Map(); // key -> { samples: Float32Array, sampleRate }

function remember(key, chunks) {
  const length = chunks.reduce((sum, c) => sum + c.samples.length, 0);
  const samples = new Float32Array(length);
  let at = 0;
  for (const c of chunks) {
    samples.set(c.samples, at);
    at += c.samples.length;
  }
  if (heard.size >= 60) heard.delete(heard.keys().next().value); // drop the oldest
  heard.set(key, { samples, sampleRate: chunks[0].sampleRate });
}

// ---------- the on-device neural voice ----------

function storedVerdict() {
  try {
    return JSON.parse(localStorage.getItem(KOKORO_VERDICT_KEY) || "{}");
  } catch {
    return {};
  }
}
function storeVerdict(value) {
  try {
    if (value) localStorage.setItem(KOKORO_VERDICT_KEY, JSON.stringify(value));
    else localStorage.removeItem(KOKORO_VERDICT_KEY);
  } catch {
    /* storage unavailable: the check simply runs again next visit */
  }
}

// "idle" | "loading" | "ready" | "slow" | "failed". A device found too slow is
// remembered, so the model is not loaded and measured again on every visit.
let kokoroState = storedVerdict().slow ? "slow" : "idle";
let kokoroRetryAt = 0;
let kokoroLate = 0; // sentences in a row that missed their deadline

export const getKokoroState = () => kokoroState;

function setKokoro(state, note) {
  kokoroState = state;
  if (note) hooks.note(note);
  hooks.kokoroChanged();
}

function kokoroTooSlow(detail) {
  console.warn(`[SayForMe] On-device voice is too slow here (${detail}); using the device voice.`);
  storeVerdict({ slow: true });
  setKokoro("slow", "The natural voice is too slow on this device for a live conversation, so the standard voice is used here.");
}

/**
 * Download (first use) and start the neural voice, then measure it once.
 * `force` is for an explicit request: it retries after a failure and repeats
 * the speed check on a device that was found too slow before.
 */
export async function prepareKokoro({ force = false } = {}) {
  if (force) {
    kokoroRetryAt = 0;
    if (kokoroState === "slow") {
      storeVerdict(null);
      kokoroState = "idle";
    }
  }
  if (["loading", "ready", "slow"].includes(kokoroState) || Date.now() < kokoroRetryAt) return;
  setKokoro("loading", "Getting the natural voice ready on this device (one-time download)…");
  let stopProgress = () => {};
  try {
    const mod = await kokoroModule();
    stopProgress = mod.onKokoroProgress((p) =>
      hooks.note(`Downloading the natural voice to this device: ${Math.round(p * 100)}%`)
    );
    await mod.loadKokoro();
    hooks.note("Checking how fast the natural voice runs on this device…");
    const ms = await Promise.race([mod.kokoroSpeed(KOKORO_VOICES[0][0]), after(KOKORO_CHECK_LIMIT_MS, Infinity)]);
    if (ms > KOKORO_TOO_SLOW_MS) return kokoroTooSlow(ms === Infinity ? "no result in time" : `${ms} ms per sentence`);
    kokoroLate = 0;
    setKokoro("ready", "The natural voice is ready. It runs on this device, with no usage limit.");
  } catch (err) {
    console.warn("[SayForMe] The on-device voice could not be loaded.", err);
    kokoroRetryAt = Date.now() + 60000;
    setKokoro("failed", "The natural voice could not be loaded here, so a device voice is used.");
  } finally {
    stopProgress();
  }
}

async function* kokoroAudio(text, voiceId, rate) {
  const mod = await kokoroModule();
  yield await mod.kokoroSpeak(text, voiceId, rate);
}

// ---------- the Gemini voice ----------

let geminiPausedUntil = 0;

/** Streamed if possible; if the stream gives nothing, one ordinary call. */
async function* geminiAudio(text, request) {
  let streamed = false;
  try {
    const decode = pcm16Decoder();
    for await (const bytes of streamSpeech(text, request)) {
      streamed = true;
      yield { samples: decode(bytes), sampleRate: 24000 };
    }
  } catch (err) {
    // After some audio, or on a quota error, a second call would not help.
    if (streamed || isQuotaError(err)) throw err;
    console.warn("[SayForMe] Streaming voice failed, trying the non-streaming call.", err);
  }
  if (streamed) return;
  const { pcm, sampleRate } = readWav(await synthesizeSpeech(text, request));
  yield { samples: pcm16Decoder()(pcm), sampleRate };
}

// ---------- say a sentence ----------

/**
 * Say `text` with the chosen voice: "" (best device voice), a device voice URI,
 * "kokoro:<id>" or "gemini:<name>". onEnd fires exactly once.
 */
export function sayText(text, { voice = "", locale, rate = 1, style = "", onEnd } = {}) {
  stopSpeaking();

  let over = false;
  let player = null;
  let deadline = 0;
  let stall = 0;
  let handedOver = false; // a device voice has taken this sentence over
  let audible = false; // generated audio has started to play

  const me = {
    finish() {
      if (over) return;
      over = true;
      clearTimeout(deadline);
      clearTimeout(stall);
      player?.stop();
      if (canSpeak) speechSynthesis.cancel();
      if (current === me) current = null;
      onEnd?.();
    },
  };
  current = me;
  const live = () => !over;

  const deviceVoice = (voiceURI = "") => {
    if (!live()) return;
    speak(text, locale, rate, {
      voiceURI,
      onEnd: () => me.finish(),
      onFail: () => live() && hooks.note("This browser could not speak the sentence. Use Show large to show it instead."),
    });
  };

  // Which voice, and how long it may take to make its first sound.
  const kokoroId = voice.startsWith("kokoro:") ? voice.slice(7) : "";
  const geminiName = voice.startsWith("gemini:") ? voice.slice(7) : "";
  let key = "";
  let source = null;
  let limitMs = 0;
  if (kokoroId) {
    if (kokoroState === "ready") {
      key = `kokoro|${kokoroId}|${rate}|${text}`;
      source = () => kokoroAudio(text, kokoroId, rate);
      // A whole sentence is generated before any of it can play, so longer sentences get longer.
      limitMs = 5000 + 500 * text.trim().split(/\s+/).length;
    } else {
      prepareKokoro(); // first use starts the download; a device voice speaks meanwhile
    }
  } else if (geminiName && isConfigured && navigator.onLine && Date.now() >= geminiPausedUntil) {
    const tone = [style || "warm and conversational", PACE[rate] || PACE[1]].join(", ");
    key = `gemini|${geminiName}|${locale}|${tone}|${text}`;
    source = () => geminiAudio(text, { voiceName: geminiName, locale, style: tone });
    limitMs = GEMINI_FIRST_SOUND_MS;
  }
  if (!source) return deviceVoice(kokoroId || geminiName ? "" : voice);

  // A generated voice. Both calls below must happen inside the tap, before any await.
  unlockAudio();
  primeSpeech(); // keeps the device voice available on iPhones if we hand over later

  const handOver = (why) => {
    if (handedOver || audible || !live()) return;
    handedOver = true;
    clearTimeout(deadline);
    player?.stop();
    console.warn("[SayForMe] Generated voice gave no sound, using a device voice.", why);
    if (kokoroId) {
      if (why === "deadline" && ++kokoroLate >= 2) kokoroTooSlow("two sentences in a row missed the deadline");
      else hooks.note("The natural voice was not ready in time, so the device voice spoke.");
    } else if (isQuotaError(why)) {
      geminiPausedUntil = Date.now() + GEMINI_PAUSE_AFTER_QUOTA_MS;
      hooks.note("The Gemini voice has reached its usage limit for now, so a voice on this device is speaking instead.");
    } else {
      hooks.note("The Gemini voice was not available, so a voice on this device spoke instead.");
    }
    deviceVoice("");
  };
  deadline = setTimeout(() => handOver("deadline"), limitMs);

  (async () => {
    try {
      const saved = heard.get(key);
      const chunks = saved ? [saved] : source();
      await audioRunning(); // throws if the browser will not let audio play
      if (!live() || handedOver) return;
      player = createPlayer({ onEnd: () => !handedOver && me.finish() });
      const kept = [];
      for await (const chunk of chunks) {
        if (!live() || handedOver) return;
        player.push(chunk.samples, chunk.sampleRate); // throws if audio stopped being allowed
        if (!audible) {
          audible = true;
          clearTimeout(deadline);
          if (kokoroId) kokoroLate = 0;
        }
        kept.push(chunk);
        // If a stream starts and then goes quiet, end the sentence instead of hanging.
        clearTimeout(stall);
        stall = setTimeout(() => live() && player.end(), STALL_MS);
      }
      clearTimeout(stall);
      if (!audible) throw new Error("no audio came back");
      player.end();
      if (!saved) remember(key, kept);
    } catch (err) {
      if (!live()) return; // replaced by a newer sentence
      clearTimeout(stall);
      if (audible) player.end(); // part was spoken: end cleanly, do not say it twice
      else handOver(err);
    }
  })();
}
