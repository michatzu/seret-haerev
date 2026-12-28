/**
 * Whether two credits name the same person, when one is in Hebrew and the other may not be:
 * "רובן אוסטלונד" and "Ruben Östlund". Only consonants survive transliteration, and only by the
 * family of sound: ק/כ/c/k/g, פ/ב/p/f/v, ס/ש/צ/s/z.
 */
import { lev1 } from "./normalize";

const HEBREW: Record<string, string> = {
  ב: "P", פ: "P", ף: "P", ג: "K", ק: "K", כ: "K", ך: "K", ד: "T", ט: "T", ת: "T", ז: "S", ס: "S", ש: "S", צ: "S", ץ: "S",
  ל: "L", מ: "M", ם: "M", נ: "N", ן: "N", ר: "R",
};
const LATIN: Record<string, string> = {
  b: "P", p: "P", f: "P", v: "P", c: "K", g: "K", j: "K", k: "K", q: "K", d: "T", t: "T", s: "S", z: "S", l: "L", m: "M", n: "N", r: "R",
};

function skeleton(word: string): string {
  const w = word.replace(/[צץז]'/g, "ג").replace(/^ו(?!ו)/, "ב"); // צ'פלין, ז'אנג; וילנב
  const out = /[\u05d0-\u05ea]/.test(w)
    ? [...w].map((c) => HEBREW[c] ?? "")
    : [...w.replace(/ł/g, "l").replace(/s?ch|zh/g, (m) => (m === "sch" ? "s" : "k")).replace(/ph/g, "f").replace(/t[sz]/g, "s").replace(/(?<=[aeiou])[sxtz]$/, "").replace(/x/g, "ks").replace(/c(?=[eiy])/g, "s")].map((c) => LATIN[c] ?? "");
  return out.join("").replace(/(.)\1+/g, "$1");
}
const wordsOf = (person: string) =>
  person.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f\u0591-\u05bd\u05bf-\u05c7]/g, "").replace(/[‘’׳`´]/g, "'")
    .split(/[^\p{L}']+/u).map(skeleton).filter(Boolean);
const sameWord = (a: string, b: string) => a === b || (Math.max(a.length, b.length) >= 4 && lev1(a, b));

function samePerson(a: string[], b: string[]): boolean {
  const last = a[a.length - 1], other = b[b.length - 1];
  if (last.length >= 3 && sameWord(last, other)) return true;
  // "אלן רנה" and "Alain Resnais": a silent letter in either name, so long as both names nearly agree
  if (a.length > 1 && b.length > 1 && lev1(last, other) && lev1(a[0], b[0]) && a[0].length + last.length > 2) return true;
  // a short surname ("צ'ו") or one written first ("נא הונג ג'ין") needs the rest of the name behind it
  const shared = a.filter((w) => b.some((x) => sameWord(w, x))).length;
  return shared >= Math.min(2, a.length, b.length);
}

/** `undefined` when either side names nobody. One name in common is enough: films have co-directors. */
export function samePeople(a: string | undefined, b: string | undefined): boolean | undefined {
  const split = (s: string | undefined) => (s ?? "").split(/\s*[,;&/]\s*|\s+ו(?=[א-ת]+\s)/).map(wordsOf).filter((w) => w.length);
  const A = split(a), B = split(b);
  if (!A.length || !B.length) return undefined;
  return A.some((x) => B.some((y) => samePerson(x, y)));
}
