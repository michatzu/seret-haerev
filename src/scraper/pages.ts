/**
 * What a cinematheque says about a film on the film's own page.
 *
 * Their calendars give a Hebrew name and an hour. The name alone is not enough to find a film by
 * ("רצח!" is Hitchcock's Murder! and a dozen others), and a lecture evening looks just like a film.
 * The page behind it has the original name, the year, the director and a synopsis.
 *
 * A film's page does not change while it is showing, so each is read once and kept; a run reads
 * only what is new. Nothing here is needed for a screening to be listed: a house whose pages cannot
 * be read still has its schedule, with fewer details.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { getText, pool } from "./http";
import { LANGUAGES } from "./jaffacinema";

export interface PageFacts {
  title?: string;
  original?: string;
  /** A name to look the film up by, too rough to show: "forrest gump", "snowpiercer" */
  hint?: string;
  year?: number;
  country?: string;
  runtime?: number;
  director?: string;
  cast?: string[];
  /** ISO 639-1 */
  language?: string;
  synopsis?: string;
  /** A still, for a film no catalogue has a poster of. */
  still?: string;
  /** An opera or a play filmed on stage, which is not a film. */
  broadcast?: boolean;
}

/** `null` for a page that was read and names no film, `undefined` for one that is not such a page at all. */
export type PageParser = (html: string) => PageFacts | null | undefined;

const CACHE_FILE = path.join(process.cwd(), "data", "page-cache.json");
/** Bumped when a parser changes, so pages read under the old rules are read again. */
const PARSE_VERSION = 2;
interface Entry { v: number; at: string; facts: PageFacts | null }
const DAY = 86_400_000;
const KEEP_DAYS = 45;
/** A page with no film named on it yet is worth another look soon. */
const RETRY_DAYS = 3;
/** New pages read per house in one run; the nearest dates come first and the rest wait for the next. */
const BUDGET = Number(process.env.PAGE_BUDGET) || 80;
/** This many failures in a row is a wall, not bad luck. */
const GIVE_UP = 5;

type Cache = Record<string, Entry>;
let cache: Promise<Cache> | undefined;
const load = () => (cache ??= readFile(CACHE_FILE, "utf8").then((t) => JSON.parse(t) as Cache).catch((): Cache => ({})));

/** Facts for each address, soonest needed first. An address missing from the answer was not read. */
export async function readPages(urls: string[], parse: PageParser): Promise<Map<string, PageFacts | null>> {
  const known = await load();
  const age = (e: Entry) => Date.now() - Date.parse(e.at);
  const todo = [...new Set(urls)].filter((u) => {
    const e = known[u];
    return !e || e.v !== PARSE_VERSION || age(e) > (e.facts ? KEEP_DAYS : RETRY_DAYS) * DAY;
  }).slice(0, BUDGET);
  let failures = 0;
  await pool(todo, 4, async (url) => {
    if (failures >= GIVE_UP) return;
    const facts = await getText(url).then(parse).catch(() => undefined);
    if (facts === undefined) { failures++; return; }
    failures = 0;
    known[url] = { v: PARSE_VERSION, at: new Date().toISOString(), facts };
  });
  // an old answer is better than none when the page cannot be read today
  return new Map(urls.filter((u) => known[u]).map((u) => [u, known[u].facts]));
}

export async function savePageCache(): Promise<void> {
  if (!cache) return;
  const all = await cache;
  for (const [url, e] of Object.entries(all)) if (Date.now() - Date.parse(e.at) > 2 * KEEP_DAYS * DAY) delete all[url];
  await mkdir(path.dirname(CACHE_FILE), { recursive: true });
  await writeFile(CACHE_FILE, JSON.stringify(all));
}

/* ---------------- reading the pages ---------------- */

const LANGUAGE: Record<string, string> = {
  ...LANGUAGES, סינית: "zh", הודית: "hi", הינדי: "hi", גאורגית: "ka", רומנית: "ro", "צ'כית": "cs", הולנדית: "nl", פינית: "fi", איסלנדית: "is", מונגולית: "mn",
};
/** The first language named: "רוסית, תרגום לעברית", "אנגלית וגרמנית". */
const languageOf = (s: string | undefined) => LANGUAGE[(s ?? "").split(/[,;(]|\s+ו(?=[א-ת]{4})/)[0].trim()];

const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&[lr]squo;/g, "'").replace(/&amp;/g, "&")
    .replace(/[\u0591-\u05bd\u05bf-\u05c7]/g, "") // vowel points: "גַאס וָאן סַנְט"
    .replace(/\s+/g, " ")
    .trim();
/** The page as its reader sees it: one entry per line or paragraph. */
const lines = (html: string) => html.replace(/\s+/g, " ").split(/<br\s*\/?>|<\/?(?:p|div|h\d|ul|li)\b[^>]*>/i).map(text).filter(Boolean);

const yearIn = (s: string) => {
  const all = [...s.matchAll(/\b((?:18|19|20)\d{2})\b/g)].map((m) => Number(m[1]));
  return new Set(all).size === 1 ? all[0] : undefined; // "2018, 2020" is two short films
};
/** "ארה"ב/ גרמניה" -> "ארה״ב" */
const firstCountry = (s: string) => s.split(/[/,]/)[0].replace(/["”“]/g, "״").trim() || undefined;
const people = (s: string | undefined) => (s ?? "").split(/\s*,\s*/).map((p) => p.trim()).filter((p) => p.length > 2 && p.length < 40).slice(0, 6);
const after = (all: string[], label: RegExp) => all.map((l) => label.exec(l)?.[1]?.trim()).find(Boolean);
const minutes = (s: string | undefined) => (Number(s) > 20 && Number(s) < 600 ? Number(s) : undefined);

/** What a page says about the evening rather than about the film. */
const ABOUT_THE_EVENING = /(לאחר|לפני|בתום) ה(הקרנה|סרט)|הסרט מוקרן|יתקיי?ם|תתקיי?ם|מרצה\s*:|כרטיס|למנויים|^הקרנה|^יוקרן|בהנחיית|הנחה|^\d+ דק/;
function synopsisFrom(all: string[]): string | undefined {
  const t = all.filter((l) => l.length > 45 && !ABOUT_THE_EVENING.test(l)).join(" ");
  if (t.length < 60) return undefined;
  if (t.length <= 900) return t;
  const cut = t.slice(0, 900), stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return stop > 400 ? cut.slice(0, stop + 1) : `${cut.replace(/\s+\S*$/, "")}…`;
}

/** "קשה להיות אלוהים | HARD TO BE GOD" */
const NAMED = /^["״]?([^|]*[\u05d0-\u05ea][^|]*?)["״]?\s*\|\s*([^\u05d0-\u05ea|]*[A-Za-z\u00c0-\u024f][^\u05d0-\u05ea|]*)$/;

/**
 * Tel Aviv. A film's page opens with "רוסיה / 2013 / אורך: 170" and its two names. A course's page
 * has the lecture's title and, further down, "יוקרן הסרט: מאניבול | Moneyball": the film shown whole
 * after the talk. A lecture that says nothing of the kind is a lecture.
 */
export const telAvivPage: PageParser = (html) => {
  const start = html.indexOf('<div class="movie-section">');
  if (start < 0) return undefined;
  const end = html.indexOf("screenings-model", start);
  const part = html.slice(start, end < 0 ? start + 20_000 : end).replace(/<div[^>]*$/, "");
  const line = text(/<\/h3>\s*<p>([\s\S]*?)<\/p>/.exec(part)?.[1] ?? "");
  const all = lines(part.slice(part.indexOf("</ul>") + 1));
  const own = /\d{4}/.test(line); // the page is a film's own, not a course's

  let from = -1, title: string | undefined, original: string | undefined;
  if (!own) {
    // an hour of stories and then the short film of the book, named in English
    if (/שעת סיפור|מועדון אנגלית/.test(part)) {
      const shown = all.find((l) => /יוקרן הסרט|הסרט יוקרן|^יוקרן/.test(l));
      return shown ? { original: /[״"]([A-Za-z][^״"]*)[״"]/.exec(shown)?.[1] } : null;
    }
    from = all.findIndex((l) => /יוקרן הסרט/.test(l));
    if (from < 0) return null;
    let said = all[from].replace(/^.*?יוקרן הסרט(?:\s+הישראלי)?\s*:?\s*/, "");
    if (!said) said = all[++from] ?? "";
    [title = "", original] = said.replace(/[<>]+\s*$/, "").split("|").map((s) => s.trim());
    if (original && !/[A-Za-z]/.test(original)) original = undefined;
    if (!/[\u05d0-\u05ea]/.test(title)) original ||= title;
    title = title.replace(/^["״]|["״]$/g, "");
    if (!title || title.length > 90) return null;
  } else {
    from = all.findIndex((l) => l.length < 140 && NAMED.test(l));
    const named = from < 0 ? null : NAMED.exec(all[from]);
    title = named?.[1].replace(/^יוקרן הסרט\s*:?\s*/, "").trim();
    original = named?.[2].trim();
  }
  const rest = all.slice(from + 1);
  // a course's page may add "שרלטן (צ'כיה 2020)" under the name
  const dated = own ? undefined : /^[^()]{2,80}\(([^()\d]*?)\s*((?:19|20)\d{2})\)$/.exec(rest[0] ?? "");
  const image = /property="og:image" content="([^"]+)"/.exec(html)?.[1];
  return {
    title,
    original,
    year: own ? yearIn(line) : dated ? Number(dated[2]) : undefined,
    country: own ? firstCountry(line.replace(/\/?\s*(?:18|19|20)\d{2}.*$/, "")) : dated ? firstCountry(dated[1]) : undefined,
    runtime: own ? minutes(/אורך:\s*(\d+)/.exec(line)?.[1]) : undefined,
    director: after(all, /^בימוי:\s*(.+)$/),
    cast: people(after(all, /^(?:בהשתתפות|משחק):\s*(.+)$/)),
    language: languageOf(after(all, /^שפה:\s*(.+)$/)),
    synopsis: synopsisFrom(rest.filter((l) => !/^(בימוי|בהשתתפות|משחק|שפה):/.test(l))),
    still: own ? image : undefined, // a course's picture is the course's
  };
};

/**
 * Jerusalem. Whatever the evening is called ("קורס: הכלב בון בון", "קונצ'רטו: מריה"), its page links
 * to the film it shows, with "ארגנטינה, ספרד 2004 | 97 דקות| ספרדית" beneath. The original name appears
 * only as the name of the picture's file, which is good enough to search by and not to be shown.
 */
export const jerusalemPage: PageParser = (html) => {
  if (!html.includes("node_page")) return undefined;
  const film = /<a href="\/he\/movie\/\d+">([^<]+)<\/a>[\s\S]{0,300}?<span class="field-content">([^<]*(?:18|19|20)\d{2}\s*\|[^<]*)<\/span>/.exec(html);
  const series = text(/slide-eve-lobby[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "");
  if (!film) return /אופרה/.test(series) ? { broadcast: true } : null;
  const [made = "", ...fields] = text(film[2]).split("|").map((s) => s.trim());
  const picture = text(/class="element-invisible"><a href="\/he\/files\/[^"]*">([^<]*)</.exec(html)?.[1] ?? "")
    .replace(/\.(jpe?g|png|webp)$/i, "").replace(/[_-]+/g, " ").replace(/\s+(?:f|c|web|photo|still|poster|courtesy|copyright)(?:\s.*)?$/i, "").replace(/(\s+\d+)+$/, "").trim();
  return {
    title: text(film[1]),
    hint: /^[A-Za-z\u00c0-\u024f]/.test(picture) && !/\d{4,}/.test(picture) ? picture : undefined,
    year: yearIn(made),
    country: firstCountry(made.replace(/\s*(?:18|19|20)\d{2}.*$/, "")),
    runtime: minutes(/(\d+)\s*דקות/.exec(fields[0] ?? "")?.[1]),
    director: text(/class="crdt">\s*בימוי:\s*([^|<]+)/.exec(html)?.[1] ?? "") || undefined,
    language: languageOf(fields[1]),
    synopsis: synopsisFrom(lines(/field-cm-movie-body">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "")),
  };
};

/** Where the page speaks of the lecture as well, only what follows "על הסרט:" is about the film. */
function aboutTheFilm(all: string[]): string[] {
  const at = all.findIndex((l) => /^על הסרט\s*:?/.test(l));
  if (at >= 0) return [all[at].replace(/^על הסרט\s*:?\s*/, ""), ...all.slice(at + 1)];
  return all.some((l) => /^(?:על )?ההרצאה\s*:/.test(l)) ? [] : all;
}

/** Herzliya: the original name and "ארה״ב / 1989 / דרמה קומית" are headings of their own under the title. */
export const herzliyaPage: PageParser = (html) => {
  const start = html.indexOf("<h1");
  if (start < 0 || !html.includes("elementor")) return undefined;
  const part = html.slice(start, start + 30_000);
  const headings = [...part.matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>/g)].map((m) => text(m[1]));
  const at = headings.findIndex((h) => /^\D+\/\s*(?:18|19|20)\d{2}\b/.test(h)); // "צרפת/יפן / 2026 / דרמה"
  if (at < 0) return null;
  const [credits = "", body = ""] = [...part.matchAll(/jet-listing-dynamic-field__content"\s*>([\s\S]*?)<\/div>/g)].map((m) => m[1]).filter((s) => text(s));
  const all = lines(credits);
  const length = /\((\d+)\s*דק[׳']?\s*,\s*([^;)]+)/.exec(all.join(" "));
  const original = headings.slice(0, at).reverse().find((h) => /[A-Za-z\u00c0-\u024f]{2}/.test(h) && !/[\u05d0-\u05ea]/.test(h));
  return {
    original,
    year: yearIn(headings[at]),
    country: firstCountry(headings[at]),
    runtime: minutes(length?.[1]),
    director: after(all, /^(?:במאי|במאית|במאים|במאיות|בימוי)\s*:\s*(.+)$/),
    cast: people(after(all, /^(?:שחקנים|שחקניות|משחק|בהשתתפות)\s*:\s*(.+)$/)),
    language: languageOf(length?.[2]),
    synopsis: synopsisFrom(aboutTheFilm(lines(body))),
    still: /property="og:image" content="([^"]+)"/.exec(html)?.[1],
  };
};
