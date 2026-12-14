import { hasForeignLetters, keptProtected, pieces } from "./text.js";

/** Something that translates one piece of text. */
export interface Engine {
  readonly id: string;
  translate(text: string, from: string, to: string): Promise<string>;
}

/** Translations already made, by target language and source text. */
export interface Cache {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

export const cacheKey = (to: string, text: string) => `${to}\u0000${text}`;

/**
 * Translates `text` paragraph by paragraph. Fenced code stays as it is. A
 * paragraph whose translation dropped inline code, a path or a URL, or did
 * not come out in the target language, stays as it was rather than come
 * out wrong.
 */
export async function translateText(text: string, lang: { from: string; to: string; toCode: string }, engine: Engine, cache: Cache): Promise<string> {
  const { from, to, toCode } = lang;
  const whole = cache.get(cacheKey(toCode, text));
  if (whole !== undefined) return whole;
  let out = "";
  for (const piece of pieces(text)) {
    if (!piece.translate) {
      out += piece.text;
      continue;
    }
    const key = cacheKey(toCode, piece.text);
    let done = cache.get(key);
    if (done === undefined) {
      const translated = (await engine.translate(piece.text, from, to)).trim();
      const inTarget = toCode === "en" ? !hasForeignLetters(translated) : hasForeignLetters(translated);
      done = translated && inTarget && keptProtected(piece.text, translated) ? translated : piece.text;
      if (done !== piece.text) cache.set(key, done);
    }
    out += done;
  }
  cache.set(cacheKey(toCode, text), out);
  return out;
}
