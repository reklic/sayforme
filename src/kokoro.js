// On-device neural voice: Kokoro (82M parameters, Apache 2.0) running in the
// browser through Transformers.js. It is loaded only when the user picks a
// Kokoro voice, so the rest of the app stays small. Speech is generated on the
// device: nothing is sent anywhere and there is no usage limit.

const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";

let tts = null;
let loading = null;
// The model handles one sentence at a time. Sentences wait here in order of
// priority: 0 = the user wants to hear it now, 1 = a reply on screen prepared
// ahead of the tap, 2 = a quick phrase prepared ahead.
const waiting = [];
const jobs = new Map(); // key -> { promise, ... } for sentences waiting or running
let busy = false;
const listeners = new Set();

export const kokoroReady = () => !!tts;

/** Call fn(fraction 0..1) while the model downloads. Returns an unsubscribe function. */
export function onKokoroProgress(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

async function hasWebGpu() {
  try {
    return !!(navigator.gpu && (await navigator.gpu.requestAdapter()));
  } catch {
    return false;
  }
}

/** Download (first time) and start the model. Safe to call repeatedly. */
export function loadKokoro() {
  loading ||= (async () => {
    const { KokoroTTS } = await import("kokoro-js");
    const gpu = await hasWebGpu();
    tts = await KokoroTTS.from_pretrained(MODEL_ID, {
      // Full precision on the GPU; a smaller quantised model on the CPU.
      dtype: gpu ? "fp32" : "q8",
      device: gpu ? "webgpu" : "wasm",
      progress_callback: (p) => {
        if (p.status === "progress" && /\.onnx$/.test(p.file || "")) {
          for (const fn of listeners) fn(Math.min(1, (p.progress || 0) / 100));
        }
      },
    });
    for (const fn of listeners) fn(1);
    return tts;
  })().catch((err) => {
    loading = null; // allow another try
    throw err;
  });
  return loading;
}

function enqueue(job) {
  let at = waiting.findIndex((other) => other.priority > job.priority);
  if (at === -1) at = waiting.length;
  waiting.splice(at, 0, job);
}

async function pump() {
  if (busy) return;
  busy = true;
  while (waiting.length) {
    const job = waiting.shift();
    try {
      // Audio prepared ahead of time for replies that are no longer on screen is skipped.
      if (job.priority > 0 && job.isStale?.()) throw new Error("no longer needed");
      const model = await loadKokoro();
      const audio = await model.generate(job.text, { voice: job.voice, speed: job.speed });
      job.resolve({ samples: audio.audio, sampleRate: audio.sampling_rate });
    } catch (err) {
      job.reject(err);
    } finally {
      jobs.delete(job.key);
    }
  }
  busy = false;
}

/**
 * Generate speech. Returns a promise of { samples: Float32Array, sampleRate }.
 * `priority` 0 is for a sentence the user wants to hear now: it goes to the
 * front even if it was already waiting as a prepared-ahead sentence.
 * `isStale()` lets prepared-ahead sentences be dropped when they stop mattering.
 */
export function kokoroSpeak(text, voice, speed = 1, { priority = 1, isStale } = {}) {
  const key = `${voice}|${speed}|${text}`;
  const existing = jobs.get(key);
  if (existing) {
    if (priority < existing.priority) {
      existing.priority = priority;
      const at = waiting.indexOf(existing);
      if (at !== -1) {
        waiting.splice(at, 1);
        enqueue(existing);
      }
    }
    return existing.promise;
  }
  const job = { key, text, voice, speed, priority, isStale };
  job.promise = new Promise((resolve, reject) => {
    job.resolve = resolve;
    job.reject = reject;
  });
  jobs.set(key, job);
  enqueue(job);
  pump();
  return job.promise;
}

/**
 * How long this device takes to speak a short sentence, in milliseconds.
 * The first run is a warm-up (it compiles the model) and is not counted.
 * Phones can need several seconds per sentence, which is too slow for a
 * conversation; the caller then keeps using the standard device voice.
 */
export async function kokoroSpeed(voice) {
  const model = await loadKokoro();
  await model.generate("Hello.", { voice });
  const started = performance.now();
  await model.generate("Hello there, nice to meet you.", { voice });
  return Math.round(performance.now() - started);
}
