/**
 * Text handling for translation, independent of VS Code and of the engine:
 * what needs translating, the parts a translation must keep, and pieces
 * (paragraphs translated one by one, so a long message reuses what was
 * translated before and a small model keeps its quality).
 */

/** A letter outside the Latin script: the text is (partly) in another language than English. */
const FOREIGN_LETTER = /(?![\p{Script=Latin}])\p{L}/u;

export function hasForeignLetters(text: string): boolean {
  return FOREIGN_LETTER.test(text);
}

/** A letter in the person's script (for Korean, Hangul): the text is already in their language. */
export function inLanguage(text: string, language: string): boolean {
  const script = SCRIPTS[language.split("-")[0]!.toLowerCase()];
  return script ? script.test(text) : false;
}

const SCRIPTS: Record<string, RegExp> = {
  ko: /\p{Script=Hangul}/u,
  ja: /[\p{Script=Hiragana}\p{Script=Katakana}]/u,
  zh: /\p{Script=Han}/u,
  ru: /\p{Script=Cyrillic}/u,
  uk: /\p{Script=Cyrillic}/u,
};

/** Languages Synapse can show agents' text in, by the editor's language code. */
export const LANGUAGE_NAMES: Record<string, string> = {
  ko: "Korean",
  ja: "Japanese",
  zh: "Chinese",
  ru: "Russian",
  uk: "Ukrainian",
};

export function languageName(code: string): string | undefined {
  return LANGUAGE_NAMES[code.split("-")[0]!.toLowerCase()];
}

/** Inline code, URLs and file paths: a translation must keep each of them exactly. */
const PROTECTED = /`[^`\n]+`|https?:\/\/\S+|(?:\.{0,2}\/)?(?:[\w@.-]+\/)+[\w@.-]+|\b[\w-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|py|go|rs|java|kt|rb|php|cs|cpp|c|h|css|html|yml|yaml|toml|sh)\b/g;

export function protectedParts(text: string): string[] {
  return [...text.matchAll(PROTECTED)].map((m) => m[0]);
}

/** A translation that kept every protected part. */
export function keptProtected(source: string, translated: string): boolean {
  return protectedParts(source).every((p) => translated.includes(p));
}

/**
 * The text cut into pieces that put back together give the text again:
 * paragraphs to translate, and what stays as it is (fenced code blocks, the
 * blank lines and spaces around paragraphs).
 */
export function pieces(text: string): { text: string; translate: boolean }[] {
  const out: { text: string; translate: boolean }[] = [];
  text.split(/(```[\s\S]*?(?:```|$)|\n[ \t]*\n+)/).forEach((token, i) => {
    if (!token) return;
    if (i % 2 === 1) return void out.push({ text: token, translate: false });
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(token)!;
    if (m[1]) out.push({ text: m[1], translate: false });
    if (m[2]) out.push({ text: m[2], translate: !nothingToTranslate(m[2]) });
    if (m[3]) out.push({ text: m[3], translate: false });
  });
  return out;
}

/** A paragraph with nothing to translate: only code, paths, numbers and punctuation. */
export function nothingToTranslate(paragraph: string): boolean {
  return !/\p{L}/u.test(paragraph.replace(PROTECTED, ""));
}

/** The instruction given to a translation model. */
export function instruction(from: string, to: string): string {
  return [
    `Translate the user's ${from} text into ${to}.`,
    "Keep code in backticks, file paths, URLs, identifiers and names exactly as they are.",
    "Keep Markdown, line breaks, numbers and names. Reply with the translation only, no notes.",
  ].join(" ");
}
