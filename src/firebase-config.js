// Firebase project configuration is read from environment variables so that
// no keys live in the repository. Copy .env.example to .env.local and fill it in.
// (Vite inlines these values at build time; they are identifiers, not secrets,
// and access to the Gemini API is protected by App Check.)
const env = import.meta.env;

export const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY || "",
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || "",
  projectId: env.VITE_FIREBASE_PROJECT_ID || "",
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || "",
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || "",
  appId: env.VITE_FIREBASE_APP_ID || "",
};

// reCAPTCHA Enterprise site key registered in Firebase console -> App Check.
export const recaptchaEnterpriseSiteKey = env.VITE_RECAPTCHA_SITE_KEY || "";
