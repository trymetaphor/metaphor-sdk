// Whether a prompt is small talk: "ok", "thanks", "go ahead". Recall doesn't ask about one, since
// it carries no request a memory could bear on, and asking costs the person a server call and the
// deadline's wait. Capture doesn't keep one, since it holds no fact (capture.ts). It decides only
// whether to ask or keep, never what the server returns.

/** The most words a prompt of acknowledgements alone may have. */
const MAX_WORDS = 4;

/** A prompt shorter than this, once trimmed, holds no question. */
const MIN_CHARS = 3;

/** Words that, alone or together, only acknowledge, agree or greet. */
const ACKNOWLEDGEMENTS: ReadonlySet<string> = new Set([
  "ack",
  "agreed",
  "ahead",
  "alright",
  "awesome",
  "carry",
  "cheers",
  "continue",
  "cool",
  "correct",
  "do",
  "done",
  "fine",
  "go",
  "going",
  "good",
  "got",
  "great",
  "hello",
  "hey",
  "hi",
  "it",
  "k",
  "keep",
  "kk",
  "lgtm",
  "looks",
  "makes",
  "next",
  "nice",
  "no",
  "nope",
  "ok",
  "okay",
  "on",
  "perfect",
  "please",
  "pls",
  "proceed",
  "right",
  "sense",
  "sounds",
  "sure",
  "thank",
  "thanks",
  "thx",
  "ty",
  "y",
  "yeah",
  "yep",
  "yes",
  "you",
  "yup",
]);

/** Whether `question`, a prompt cleaned for sending, is small talk. */
export function isSmallTalk(question: string): boolean {
  const words = question
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
  if (words.join("").length < MIN_CHARS) return true;
  return words.length <= MAX_WORDS && words.every((word) => ACKNOWLEDGEMENTS.has(word));
}
