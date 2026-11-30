// Pure helpers for turning model output into replies. No Firebase or DOM here,
// so these are covered by unit tests (npm test).

// Every reply carries a kind so the interface can label it and the user can
// find "yes" or "no" at a glance without reading all four.
export const REPLY_KINDS = ["yes", "no", "ask", "me", "say"];

/** Did a cloud request fail because a usage limit was reached? */
export const isQuotaError = (err) =>
  /\b429\b|RESOURCE_EXHAUSTED|exceeded your current quota/i.test(String(err?.message || err));

/** Parse a JSON object out of model output, tolerating code fences and stray text. */
export function parseJson(text) {
  const cleaned = text.replace(/```(?:json)?/gi, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("The model returned an unexpected answer.");
  return JSON.parse(cleaned.slice(start, end + 1));
}

/** Normalise model output to at most four unique [{ kind, text }]. Accepts plain strings too. */
export function cleanReplies(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .map((r) => {
      const raw = typeof r === "string" ? r : r?.text;
      const text = String(raw ?? "").trim().replace(/^["“]|["”]$/g, "");
      const kind = REPLY_KINDS.includes(r?.kind) ? r.kind : "say";
      return { kind, text };
    })
    .filter((r) => r.text && !seen.has(r.text.toLowerCase()) && seen.add(r.text.toLowerCase()))
    .slice(0, 4);
}

/**
 * Pull the reply objects that are already complete out of JSON that is still
 * being streamed, so the first reply can be shown before the last is written.
 */
export function completedReplies(partialJson) {
  const start = partialJson.indexOf("[");
  if (start === -1) return [];
  const found = [];
  let depth = 0;
  let objectStart = -1;
  let inString = false;
  for (let i = start + 1; i < partialJson.length; i++) {
    const c = partialJson[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") {
      if (depth === 0) objectStart = i;
      depth++;
    } else if (c === "}") {
      depth--;
      if (depth === 0 && objectStart !== -1) {
        try {
          found.push(JSON.parse(partialJson.slice(objectStart, i + 1)));
        } catch {
          /* not valid yet */
        }
        objectStart = -1;
      }
    }
  }
  return found;
}

// Words that open a question which cannot be answered with yes or no.
const QUESTION_WORDS = [
  "what", "who", "whom", "whose", "where", "when", "why", "how", "which",
  "qué", "quién", "cómo", "cuándo", "dónde", "por qué", "cuál",
  "что", "кто", "где", "когда", "как", "почему", "сколько", "какой", "какая", "какие",
  "was", "wer", "wo", "wann", "warum", "wie", "welche", "welcher", "welches",
  "quoi", "qui", "où", "quand", "pourquoi", "comment", "quel", "quelle", "combien",
].join("|");
const OPEN_QUESTION = new RegExp(`^(?:${QUESTION_WORDS})(?=[\\s?,.!'’]|$)`, "i");
// Offers phrased as questions: these can be accepted or declined.
const OFFER = /^(?:how|what) about\b|^why don[’']t (?:we|you)\b/i;

export function isOpenQuestion(heard) {
  // Skip opening punctuation ("¿Cómo…") and greetings ("Hi, what's…").
  const text = heard.trim().replace(/^[¿¡"'“‘\s]+/, "").replace(/^(?:(?:hi|hello|hey|so|and|ok|okay|well)[\s,!.]+)+/i, "");
  return OPEN_QUESTION.test(text) && !OFFER.test(text);
}

/**
 * Guard the labels against two known mistakes of small models:
 * - a yes/no label on the answer to an open question ("what is your name") is
 *   always wrong;
 * - "me" means a fact from the profile, so it cannot apply when the profile is empty.
 */
export function fixKinds(heard, replies, { hasProfile = true } = {}) {
  const open = isOpenQuestion(heard);
  return replies.map((r) => {
    if (open && (r.kind === "yes" || r.kind === "no")) return { ...r, kind: "say" };
    if (!hasProfile && r.kind === "me") return { ...r, kind: "say" };
    return r;
  });
}
