// Speech in (browser speech recognition, or raw audio capture as a fallback)
// and speech out (browser speech synthesis, which runs locally and is free).

const Recognition = self.SpeechRecognition || self.webkitSpeechRecognition;

export const canRecognise = !!Recognition;
export const canRecord = !!(navigator.mediaDevices && self.MediaRecorder);
export const canSpeak = "speechSynthesis" in self;

/**
 * Live transcription. Stops by itself after a pause in speech.
 * Returns { stop() }. onEnd(finalText) is always called exactly once.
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
      e.error === "not-allowed" || e.error === "service-not-allowed"
        ? "Microphone access was blocked. Allow it in the browser settings."
        : `Speech recognition failed (${e.error}).`
    );
  };
  rec.onend = () => onEnd(failed ? "" : latest);
  rec.start();
  return { stop: () => rec.stop() };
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

export function speak(text, lang, rate = 1) {
  if (!canSpeak || !text) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  u.rate = rate;
  const voices = speechSynthesis.getVoices();
  const voice =
    voices.find((v) => v.lang === lang && v.localService) ||
    voices.find((v) => v.lang === lang) ||
    voices.find((v) => v.lang.slice(0, 2) === lang.slice(0, 2));
  if (voice) u.voice = voice;
  speechSynthesis.speak(u);
}

// Some browsers load voices lazily; touching the list early warms it up.
if (canSpeak) speechSynthesis.getVoices();
