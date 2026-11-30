// On-device neural voice: Kokoro (82M parameters, Apache 2.0) running in the
// browser through Transformers.js. It is loaded only when the user picks a
// Kokoro voice, so the rest of the app stays small. Speech is generated on the
// device: nothing is sent anywhere and there is no usage limit.

const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";

let tts = null;
let loading = null;
const listeners = new Set();

// The model speaks one sentence at a time, and only when asked. If another
// sentence is asked for while one is being generated, it waits in a single
// "wanted next" slot; anything that was waiting there is dropped.
let running = false;
let wanted = null;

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

async function pump() {
  if (running) return;
  running = true;
  while (wanted) {
    const job = wanted;
    wanted = null;
    try {
      const model = await loadKokoro();
      const audio = await model.generate(job.text, { voice: job.voice, speed: job.speed });
      job.resolve({ samples: audio.audio, sampleRate: audio.sampling_rate });
    } catch (err) {
      job.reject(err);
    }
  }
  running = false;
}

/**
 * Generate speech for the sentence the user wants to hear now.
 * Returns a promise of { samples: Float32Array, sampleRate }. It rejects if a
 * newer sentence was asked for before this one got its turn.
 */
export function kokoroSpeak(text, voice, speed = 1) {
  return new Promise((resolve, reject) => {
    wanted?.reject(new Error("replaced by a newer sentence"));
    wanted = { text, voice, speed, resolve, reject };
    pump();
  });
}

/**
 * How long this device takes to speak a short sentence, in milliseconds.
 * The first run is a warm-up (it compiles the model) and is not counted.
 * Phones can need many seconds per sentence, or never finish; the caller then
 * uses the standard device voice so the user is not left waiting in silence.
 */
export async function kokoroSpeed(voice) {
  const model = await loadKokoro();
  await model.generate("Hello.", { voice });
  const started = performance.now();
  await model.generate("Hello there, nice to meet you.", { voice });
  return Math.round(performance.now() - started);
}
