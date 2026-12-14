/**
 * Korean particles after a name: "Zeta이(가)" → "Zeta가", "Alpha을(를)" →
 * "Alpha를". Whether the word ends in a final consonant decides; for Latin
 * letters and digits, by how they are usually read. Text the rule cannot
 * read (a quote or bracket before the particle) keeps both forms.
 * The webviews have the same rule (media/ui/kit.js).
 */
const PAIRS: Record<string, [string, string]> = {
  "이(가)": ["이", "가"],
  "을(를)": ["을", "를"],
  "은(는)": ["은", "는"],
  "과(와)": ["과", "와"],
  "와(과)": ["과", "와"],
  "으로(로)": ["으로", "로"],
  "이에요(예요)": ["이에요", "예요"],
};

export function josa(text: string): string {
  return text.replace(/(.)(이\(가\)|을\(를\)|은\(는\)|과\(와\)|와\(과\)|으로\(로\)|이에요\(예요\))/g, (m, ch: string, p: string) => {
    const fin = finalOf(ch);
    if (fin === undefined) return m;
    const [withFinal, without] = PAIRS[p]!;
    if (p === "으로(로)") return ch + (fin && fin !== "l" ? withFinal : without); // ㄹ takes 로
    return ch + (fin ? withFinal : without);
  });
}

/** "" (no final consonant), "l" (ㄹ), "y" (another one), or undefined (can't tell). */
export function finalOf(ch: string): "" | "l" | "y" | undefined {
  const c = ch.charCodeAt(0);
  if (c >= 0xac00 && c <= 0xd7a3) {
    const jong = (c - 0xac00) % 28;
    return jong === 0 ? "" : jong === 8 ? "l" : "y";
  }
  if (/[0-9]/.test(ch)) return (["y", "l", "", "y", "", "", "y", "l", "l", ""] as const)[Number(ch)];
  if (/[a-z]/i.test(ch)) return /l/i.test(ch) ? "l" : /[mn]/i.test(ch) ? "y" : "";
  return undefined;
}
