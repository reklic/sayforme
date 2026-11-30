# SayForMe

A voice for people who cannot speak.

Someone talks to you. You tap **Listen**. SayForMe shows what they said in large
text, writes four replies in *your* style using your profile, and says the one
you tap out loud. Built for the **#BuildHybridAI** hackathon with the
**Firebase AI Logic hybrid inference SDK**.

<img src="docs/screenshot.png" alt="SayForMe on a phone: what the other person said in large text, four labelled replies, and the Listen button" width="300">

**Live demo:** https://sayforme-40c56.web.app (works on phones; on Chrome desktop it can run on-device)

Who it is for: people living with aphasia after a stroke, ALS, cerebral palsy,
laryngectomy, or any condition that makes speech slow or impossible. Because
the other person's words are shown as large captions, it also helps people who
are hard of hearing.

## How it works

1. **Listen.** The browser transcribes the other person live (large captions).
2. **Suggest.** Firebase AI Logic writes four different replies (yes / no /
   question / personal) from your profile and the last few turns of the
   conversation.
3. **Speak.** Tap a reply and the browser's built-in speech synthesis says it.

Each reply is labelled Yes, No, Ask or About me, so the right one can be found
at a glance. Earlier turns stay on screen as a thread, and **Show large** fills
the screen with your reply for noisy places.

You can also type a few keywords and tap **Expand** to get a full sentence in
your style, or use the instant quick phrases, which need no AI and no network.

## How Firebase AI Logic hybrid inference is used

All AI calls are in [`src/ai.js`](src/ai.js). How a sentence gets spoken, and what
happens when a voice fails, is in [`src/voice.js`](src/voice.js): the rule there is
that once a sentence is asked for, the user hears it.

| Task | Inference mode | Why |
| --- | --- | --- |
| Reply suggestions, keyword expansion (English, Spanish, Japanese, German, French) | `PREFER_ON_DEVICE` | When the model is on the device, the conversation and the personal profile are not sent anywhere and there is no usage limit. On phones and browsers without a local model the SDK falls back to cloud Gemini automatically. |
| Reply suggestions in other languages | `PREFER_IN_CLOUD` | The on-device model does not support these languages, so the cloud goes first and the local model is the fallback. |
| Audio fallback (browsers without speech recognition) | `ONLY_IN_CLOUD` | On-device models do not accept audio. Cloud Gemini transcribes and suggests replies in one call. |
| Natural voice on the device (optional) | Not Firebase: [Kokoro](https://github.com/hexgrad/kokoro) via Transformers.js | An 82M-parameter open speech model runs in the browser (WebGPU, or WASM as a fallback), so the spoken reply is as private as the written one and has no usage limit. Speech is generated when a reply is tapped and kept in memory, so a repeated sentence plays at once. The model downloads once, on first use. |
| Cloud voice for the chosen reply (optional) | Cloud, Gemini TTS | The reply is spoken by a Gemini text-to-speech voice, styled by the "How you talk" profile field. Offline, or if the call fails, a voice on the device speaks instead. |
| User setting "This device only" | `ONLY_ON_DEVICE` | A privacy mode: nothing leaves the device. |

In Auto mode a failed request is retried once on the other side: a cloud quota
error goes to the on-device model, and an on-device error goes to the cloud.
Replies are streamed, so the first one can be tapped while the rest are written.

```mermaid
flowchart LR
  A[Other person speaks] --> B[Browser speech recognition]
  B --> C{Firebase AI Logic<br>hybrid inference}
  C -->|model on device| D[Gemini Nano in Chrome]
  C -->|otherwise| E[Cloud Gemini<br>behind App Check]
  D --> F[Four labelled replies]
  E --> F
  F -->|tap| G[Device voice or Gemini TTS]
```

The badge in the header shows where each answer came from (`On device` or
`Cloud`) and how long it took, read from `response.inferenceSource`.

Structured output is used on both paths: `responseSchema` in the cloud and
`responseConstraint` on device. App Check with limited-use tokens protects the
cloud calls.

## Run it locally

Requirements: Node 20+, a Firebase project.

```bash
npm install
npm run dev
```

### Firebase setup

1. Create a project in the [Firebase console](https://console.firebase.google.com)
   and add a **Web app**.
2. Open **AI Logic** and enable the **Gemini Developer API**.
3. Copy `.env.example` to `.env.local` and paste the web app config values into it.
   `.env.local` is git-ignored, so no keys are committed.
4. **App Check**
   - Local development: run `npm run dev`, open the browser console, copy the
     App Check debug token it prints, and add it under
     *App Check → Apps → Manage debug tokens*.
   - Hosted: create a reCAPTCHA Enterprise score-based site key for your
     domain, register it under *App Check → Apps*, and put the site key in
     `.env.local` as `VITE_RECAPTCHA_SITE_KEY`.
   - Then enforce App Check for Firebase AI Logic.

### On-device model (Chrome on desktop)

On-device inference needs Chrome 139+ on desktop. Enable
`chrome://flags/#prompt-api-for-gemini-nano-multimodal-input`, restart Chrome,
then open **Profile** in the app and tap **Download on-device model**.
On phones the same code runs through the cloud.

### Deploy

```bash
npm run build
npx firebase-tools deploy --only hosting
```

## Privacy

The profile is stored only in this browser (`localStorage`). There is no
account and no database, and conversation history is gone when the tab closes.

What leaves the device depends on where a reply is written:

- **On device** (desktop Chrome with the model downloaded, or the "This device
  only" setting): the profile and the conversation are not sent anywhere.
- **In the cloud** (phones, other browsers): the profile and the last few turns
  are sent to Gemini through Firebase AI Logic for that request.

The browser's own speech recognition may use the browser vendor's speech
service, and it needs a connection. The app does not work offline as a whole:
the page has to be loaded first.

## Keyboard

`Space` starts and stops listening. `1` to `4` say the matching reply.

## Tests

```bash
npm test
```

Unit tests cover the code that parses streamed model output, guards the
reply labels and recognises usage-limit errors (`src/replies.js`).

## Tech

Vanilla JavaScript, Vite, Firebase AI Logic (`firebase/ai`), Firebase App
Check, Web Speech API, and kokoro-js (Apache 2.0) for the optional on-device
voice. No backend.

## License

[MIT](LICENSE)
