// Speech in (browser speech recognition, or raw audio capture as a fallback)
// and speech out (browser speech synthesis, which runs locally and is free).

const Recognition = self.SpeechRecognition || self.webkitSpeechRecognition;

export const canRecognise = !!Recognition;
export const canRecord = !!(navigator.mediaDevices && self.MediaRecorder);
export const canSpeak = "speechSynthesis" in self;

/**
 * Live transcription. Stops by itself after a pause in speech.
 * Returns { stop(), abort() }: stop keeps what was heard, abort discards it.
 * onEnd(finalText) is always called exactly once. onError(message, code)
 * receives the browser's error code so the caller can switch to recording.
 */
export function listen(lang, { onInterim, onEnd, onError }) {
  const rec = new Recognition();
  rec.lang = lang;
  rec.interimResults = true;
  rec.continuous = false;
  let finalText = "";
  let latest = "";
  let failed = false;

  rec.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const chunk = e.results[i][0].transcript;
      if (e.results[i].isFinal) finalText += chunk;
      else interim += chunk;
    }
    latest = (finalText + interim).trim();
    onInterim(latest);
  };
  rec.onerror = (e) => {
    if (e.error === "no-speech" || e.error === "aborted") return;
    failed = true;
    onError(
      e.error === "not-allowed"
        ? "Microphone access was blocked. Allow it in the browser settings."
        : "Speech recognition is not available right now.",
      e.error
    );
  };
  rec.onend = () => onEnd(failed ? "" : latest);
  rec.start();
  return {
    stop: () => rec.stop(),
    abort: () => {
      failed = true; // discard what was heard
      rec.abort();
    },
  };
}

/**
 * Raw audio capture for browsers without speech recognition.
 * Returns { stop() }; onEnd({ base64, mimeType }) is called after stop().
 */
export async function record({ onEnd, onError, maxMs = 20000 }) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    onError("Microphone access was blocked. Allow it in the browser settings.");
    return null;
  }
  const rec = new MediaRecorder(stream);
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    clearTimeout(timer);
    const blob = new Blob(chunks, { type: rec.mimeType });
    if (!blob.size) return onEnd(null);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    onEnd({ base64: btoa(binary), mimeType: rec.mimeType.split(";")[0] });
  };
  rec.start();
  const timer = setTimeout(() => rec.state === "recording" && rec.stop(), maxMs);
  return { stop: () => rec.state === "recording" && rec.stop() };
}

// Voices that ship with operating systems as jokes, effects, or robotic
// screen-reader voices. They are never offered.
const UNNATURAL = /^(albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|deranged|hysterical|pipe organ|fred|junior|kathy|ralph|eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley)\b/i;
const HIGH_QUALITY = /premium|enhanced|natural|neural|siri/i;
const isGoogle = (v) => /^google/i.test(v.name);

function voiceScore(v, lang) {
  let score = 0;
  if (isGoogle(v)) score += 40;
  if (HIGH_QUALITY.test(v.name)) score += 30;
  if (v.lang.replace("_", "-") === lang) score += 10; // same region, not just same language
  if (v.default) score += 5;
  return score;
}

/**
 * Voices offered for a language, most natural first.
 * Where the browser has Google voices (Chrome), only those are offered: they
 * sound the most natural. They need a connection, so offline we fall back to
 * the voices stored on the device. Other browsers (Safari on iPhone) have no
 * Google voices, so the best system voices are offered there.
 */
export function voicesFor(lang) {
  if (!canSpeak) return [];
  const base = lang.slice(0, 2);
  let list = speechSynthesis
    .getVoices()
    .filter((v) => v.lang.slice(0, 2) === base && !UNNATURAL.test(v.name));
  if (!navigator.onLine) {
    const local = list.filter((v) => v.localService);
    if (local.length) list = local;
  }
  const google = list.filter(isGoogle);
  if (google.length) list = google;
  else {
    const better = list.filter((v) => HIGH_QUALITY.test(v.name));
    if (better.length) list = better;
  }
  return list.sort((a, b) => voiceScore(b, lang) - voiceScore(a, lang));
}

/** Call back whenever the browser's voice list (which loads late) changes. */
export function onVoicesChanged(fn) {
  if (canSpeak) speechSynthesis.addEventListener("voiceschanged", fn);
}

let primed = false;

/**
 * iPhones only allow speech that starts directly inside a tap. Call this at the
 * start of a tap handler when the real sentence may be spoken a moment later
 * (after waiting for a generated voice that then turns out to be unavailable):
 * a silent utterance now keeps speech allowed for the rest of the visit.
 */
export function primeSpeech() {
  if (!canSpeak || primed) return;
  primed = true;
  const u = new SpeechSynthesisUtterance(" ");
  u.volume = 0;
  speechSynthesis.speak(u);
}

/**
 * Say text out loud. `voiceURI` is the voice the user chose; without it the most
 * natural voice for the language is used. onStart/onEnd let the interface show
 * that the device is speaking. onEnd always fires once, even on browsers that
 * drop the end event.
 */
export function speak(text, lang, rate = 1, { voiceURI, onStart, onEnd } = {}) {
  if (!canSpeak || !text) return onEnd?.();
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  u.rate = rate;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(guard);
    onEnd?.();
  };
  // Rough upper bound on speaking time, in case the end event never arrives.
  const guard = setTimeout(finish, 2500 + (text.length * 110) / rate);
  primed = true; // a real utterance unlocks speech just as well
  u.onstart = () => onStart?.();
  u.onend = finish;
  u.onerror = finish;
  const voices = voicesFor(lang);
  const voice = voices.find((v) => v.voiceURI === voiceURI) || voices[0];
  if (voice) u.voice = voice;
  speechSynthesis.speak(u);
}

// Some browsers load voices lazily; touching the list early warms it up.
if (canSpeak) speechSynthesis.getVoices();

// ---------- playback of generated audio (Gemini voices) ----------

let audioCtx = null;
let playing = null;

/**
 * Create or resume the audio context. Call this directly inside a tap handler,
 * before any await: phones only allow audio that starts from a user gesture.
 */
export function unlockAudio() {
  const Ctx = self.AudioContext || self.webkitAudioContext;
  if (!Ctx) return null;
  audioCtx ||= new Ctx();
  // "suspended" before the first tap; "interrupted" on iPhones after the
  // microphone or another app has used audio. Both need a resume from a tap.
  if (audioCtx.state !== "running") audioCtx.resume().catch(() => {});
  return audioCtx;
}

export function stopAudio() {
  try {
    playing?.stop();
  } catch {
    /* already stopped */
  }
  playing = null;
}

/**
 * Plays raw PCM audio (16-bit little-endian, mono) as it streams in.
 * push(bytes) schedules each chunk right after the previous one; end() says no
 * more is coming; onEnd fires when the last chunk has finished playing.
 */
export function createPcmPlayer({ sampleRate = 24000, onEnd } = {}) {
  const ctx = unlockAudio();
  if (!ctx) throw new Error("This browser cannot play generated audio.");
  stopAudio();
  const sources = new Set();
  let nextTime = 0;
  let leftover = null; // a chunk can end in the middle of a 2-byte sample
  let ended = false;
  let stopped = false;
  let finished = false;

  const finish = () => {
    if (finished) return;
    finished = true;
    if (playing === player) playing = null;
    onEnd?.();
  };
  const maybeFinish = () => ended && !sources.size && finish();

  const player = {
    push(bytes) {
      if (stopped) return;
      if (leftover) {
        const joined = new Uint8Array(leftover.length + bytes.length);
        joined.set(leftover);
        joined.set(bytes, leftover.length);
        bytes = joined;
        leftover = null;
      }
      if (bytes.length % 2) {
        leftover = bytes.slice(-1);
        bytes = bytes.slice(0, -1);
      }
      if (!bytes.length) return;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const samples = new Float32Array(bytes.length / 2);
      for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
      const buffer = ctx.createBuffer(1, samples.length, sampleRate);
      buffer.copyToChannel(samples, 0);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.onended = () => {
        sources.delete(source);
        maybeFinish();
      };
      nextTime = Math.max(nextTime, ctx.currentTime + 0.03);
      source.start(nextTime);
      nextTime += buffer.duration;
      sources.add(source);
    },
    end() {
      ended = true;
      maybeFinish();
    },
    stop() {
      stopped = true;
      for (const source of sources) {
        source.onended = null;
        try {
          source.stop();
        } catch {
          /* already stopped */
        }
      }
      sources.clear();
      finish();
    },
  };
  playing = player;
  return player;
}

/** Play a complete WAV file. onEnd fires when playback finishes or is stopped. */
export async function playWav(wav, { onEnd } = {}) {
  const ctx = unlockAudio();
  if (!ctx) throw new Error("This browser cannot play generated audio.");
  const buffer = await ctx.decodeAudioData(wav.slice(0)); // decode a copy so the original can be cached
  stopAudio();
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  const handle = {
    stop() {
      source.onended = null;
      try {
        source.stop();
      } catch {
        /* already stopped */
      }
      if (playing === handle) playing = null;
      onEnd?.();
    },
  };
  source.onended = () => {
    if (playing === handle) playing = null;
    onEnd?.();
  };
  playing = handle;
  source.start();
}

/**
 * Play audio bytes from the voice model, whichever form they arrive in:
 * a WAV file (starts with "RIFF") or headerless 16-bit PCM.
 */
export async function playGenerated(bytes, { onEnd } = {}) {
  const isWav = bytes.length > 12 && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF";
  if (isWav) return playWav(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), { onEnd });
  const player = createPcmPlayer({ onEnd });
  player.push(bytes);
  player.end();
}

/** Play raw float samples (what the on-device voice model produces). */
export async function playSamples(samples, sampleRate, { onEnd } = {}) {
  const ctx = unlockAudio();
  if (!ctx) throw new Error("This browser cannot play generated audio.");
  if (ctx.state !== "running") await ctx.resume().catch(() => {});
  if (ctx.state !== "running") throw new Error(`the browser is blocking audio playback (${ctx.state})`);
  stopAudio();
  const buffer = ctx.createBuffer(1, samples.length, sampleRate);
  buffer.copyToChannel(samples, 0);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  const handle = {
    stop() {
      source.onended = null;
      try {
        source.stop();
      } catch {
        /* already stopped */
      }
      if (playing === handle) playing = null;
      onEnd?.();
    },
  };
  source.onended = () => {
    if (playing === handle) playing = null;
    onEnd?.();
  };
  playing = handle;
  source.start();
}
