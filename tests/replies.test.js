import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanReplies,
  completedReplies,
  fixKinds,
  isOpenQuestion,
  isQuotaError,
  parseJson,
} from "../src/replies.js";

test("completedReplies returns only the objects that are finished", () => {
  const partial = '{"replies": [{"kind":"yes","text":"Sure"}, {"kind":"no","text":"No tha';
  assert.deepEqual(completedReplies(partial), [{ kind: "yes", text: "Sure" }]);
});

test("completedReplies copes with braces, brackets and escaped quotes inside text", () => {
  const partial = '{"replies": [{"kind":"say","text":"He said \\"hi\\" {ok} [x]"}, {"text":"B","kind":"ask"}, {"ki';
  assert.deepEqual(completedReplies(partial), [
    { kind: "say", text: 'He said "hi" {ok} [x]' },
    { text: "B", kind: "ask" },
  ]);
});

test("completedReplies returns nothing before the array starts", () => {
  assert.deepEqual(completedReplies('{"repl'), []);
});

test("cleanReplies trims, drops empties and duplicates, and caps at four", () => {
  const out = cleanReplies([
    { kind: "yes", text: "  Yes  " },
    { kind: "yes", text: "yes" },
    { kind: "no", text: "" },
    "A plain string",
    { kind: "nonsense", text: "Odd kind" },
    { kind: "ask", text: "Why?" },
    { kind: "me", text: "Fifth" },
  ]);
  assert.deepEqual(out, [
    { kind: "yes", text: "Yes" },
    { kind: "say", text: "A plain string" },
    { kind: "say", text: "Odd kind" },
    { kind: "ask", text: "Why?" },
  ]);
});

test("cleanReplies survives output that is not a list", () => {
  assert.deepEqual(cleanReplies(undefined), []);
  assert.deepEqual(cleanReplies("oops"), []);
});

test("parseJson tolerates code fences and surrounding text", () => {
  assert.deepEqual(parseJson('```json\n{"replies": []}\n```'), { replies: [] });
  assert.deepEqual(parseJson('Here you go: {"a": 1} hope it helps'), { a: 1 });
  assert.throws(() => parseJson("no json here"));
});

test("isOpenQuestion recognises open questions in several languages", () => {
  for (const q of [
    "What is your name?", "hi what's your name", "hey, how are you", "How old are you",
    "Сколько тебе лет?", "¿Cómo estás?", "Wie heißt du?", "Comment tu t'appelles ?",
  ])
    assert.equal(isOpenQuestion(q), true, q);
  for (const q of ["Do you want a coffee?", "Is it cold outside?", "However you like", "Nice weather today"])
    assert.equal(isOpenQuestion(q), false, q);
});

test("isOpenQuestion treats offers phrased as questions as offers", () => {
  for (const q of ["How about a coffee?", "What about lunch tomorrow?", "Why don't we sit outside?"])
    assert.equal(isOpenQuestion(q), false, q);
});

test("fixKinds removes yes/no labels from answers to open questions", () => {
  const replies = [{ kind: "yes", text: "Yes, I'm Alex." }, { kind: "me", text: "I'm Alex." }];
  assert.deepEqual(fixKinds("What is your name?", replies), [
    { kind: "say", text: "Yes, I'm Alex." },
    { kind: "me", text: "I'm Alex." },
  ]);
  assert.deepEqual(fixKinds("Do you want tea?", replies), replies);
});

test("fixKinds removes the profile label when there is no profile", () => {
  const replies = [{ kind: "me", text: "I like tea." }];
  assert.deepEqual(fixKinds("Do you want tea?", replies, { hasProfile: false }), [{ kind: "say", text: "I like tea." }]);
});

test("isQuotaError spots usage-limit failures", () => {
  assert.equal(isQuotaError(new Error("[429 ] You exceeded your current quota")), true);
  assert.equal(isQuotaError(new Error("RESOURCE_EXHAUSTED")), true);
  assert.equal(isQuotaError(new Error("Failed to fetch")), false);
  // The word alone is not enough: an on-device error may mention a storage quota.
  assert.equal(isQuotaError(new Error("QuotaExceededError: the device is out of storage quota")), false);
});
