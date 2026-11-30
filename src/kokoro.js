// On-device neural voice: Kokoro (82M parameters, Apache 2.0) running in the
// browser through Transformers.js. It is loaded only when the user picks a
// Kokoro voice, so the rest of the app stays small. Speech is generated on the
// device: nothing is sent anywhere and there is no usage limit.

const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";

let tts = null;
let loading = null;
let queue = Promise.resolve(); // the model handles one sentence at a time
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

/** Generate speech. Returns { samples: Float32Array, sampleRate }. */
export function kokoroSpeak(text, voice, speed = 1) {
  const job = queue.then(async () => {
    const model = await loadKokoro();
    const audio = await model.generate(text, { voice, speed });
    return { samples: audio.audio, sampleRate: audio.sampling_rate };
  });
  queue = job.catch(() => {});
  return job;
}
