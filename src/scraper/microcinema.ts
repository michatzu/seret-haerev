/**
 * Microcinema (מיקרוסינמה - סרט לשם שינוי): a charity that brings a film, and a conversation after
 * it, to neighbourhoods and towns that have no cinema. It has no hall of its own; its programme is
 * one page naming every night since 2014, and each night's page gives the film, the facts about it
 * and the street address.
 *
 * The pages are written by hand from one template, so what is read here is the template: the film in
 * quotes after the word "הסרט", a "2024 | עברית | ישראל | 95 דקות" line, then the date and, under it,
 * the place.
 */
import type { AdapterResult, RawFilm, RawScreening, Venue } from "@/lib/types";
import { getText } from "./http";
import { zonedToIso } from "@/lib/tz";
import { shortHash } from "@/lib/text";
import { geocode } from "./geocode";
import { knownVenue } from "./popup";
import { LANGUAGES } from "./jaffacinema";

const CHAIN = "other" as const;
const PROGRAMME = "https://www.microcinema.co.il/he/events";
const HALF_YEAR = 182 * 864e5;

/** Its halls outside Tel Aviv; those in the city are in the pop-up table, shared with the municipality. */
const VENUES: (Omit<Venue, "chain" | "kind"> & { match: RegExp })[] = [
  // the charity calls it a cinematheque; it is the small hall of the city's performing arts centre
  { id: "mc-netivot", name: "סינמטק נתיבות", city: "נתיבות", address: "הגפן 1", lat: 31.41296, lng: 34.58211, match: /סינמטק נתיבות/ },
  { id: "mc-ofakim", name: "קולנוע אופקים", city: "אופקים", address: "גולומב 9", lat: 31.31242, lng: 34.61704, match: /קולנוע אופקים/ },
  // the map has the houses up to 135, and this is the next one along
  { id: "mc-beithakerem", name: "מרכז קהילתי בית הכרם", city: "ירושלים", address: "שדרות הרצל 137", lat: 31.7777, lng: 35.1861, match: /קהילתי בית הכרם/ },
  { id: "mc-shlomi", name: "מכללת ארז", city: "שלומי", address: "התנופה 1", lat: 33.07732, lng: 35.14492, match: /מכללת ארז/ },
  { id: "mc-sdeboker", name: "מדרשת בן גוריון", city: "מדרשת בן גוריון", address: "מבנה הקהילה", lat: 30.85159, lng: 34.78258, match: /מדרשת בן גוריון/ },
];

export function decode(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/&[nm]dash;/g, "–").replace(/&hellip;/g, "…")
    .replace(/&[lr]squo;|&#39;/g, "'").replace(/&[lr]dquo;/g, '"')
    .replace(/&amp;/g, "&");
}
const text = (html: string) => decode(html.replace(/<[^>]*>/g, "")).replace(/[\s\u200e\u200f\u2068\u2069]+/g, " ").trim();
const lines = (html: string) => html.split(/<br\s*\/?>|<\/p>|<hr[^>]*>/i).map(text).filter(Boolean);

interface Night { id: number; at: number; startsAt: string; heading: string }

/**
 * Every night on the programme page. A new year's first dates are sometimes typed with the old one:
 * "12.01.2026" was put up in December 2026, after nights dated that December. The pages are numbered
 * in the order they were made, so a night dated half a year before one made earlier is next year's.
 */
function readNights(html: string): Night[] {
  const items = html.split(/<div role="listitem"/).slice(1).flatMap((item) => {
    const id = Number(/\/he\/events\/(\d+)/.exec(item)?.[1]);
    const d = /(\d{1,2})\.(\d{1,2})\.(\d{4})\s*\|\s*(\d{1,2}):(\d{2})/.exec(text(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(item)?.[1] ?? ""));
    const heading = text(/<h2[^>]*>([\s\S]*?)<\/h2>/.exec(item)?.[1] ?? "");
    return id && d ? [{ id, d: d.slice(1).map(Number), heading }] : [];
  });
  items.sort((a, b) => a.id - b.id);

  let latest = -Infinity;
  return items.map(({ id, d: [day, month, year, hh, mm], heading }) => {
    let startsAt = zonedToIso(year, month, day, hh, mm);
    if (Date.parse(startsAt) < latest - HALF_YEAR) {
      const next = zonedToIso(year + 1, month, day, hh, mm);
      if (Date.parse(next) > latest) startsAt = next;
    }
    const at = Date.parse(startsAt);
    latest = Math.max(latest, at);
    return { id, at, startsAt, heading };
  });
}

/** 'הקרנת הסרט ״נדל"ן סיפור אהבה״.' A quote mark inside a word does not close the title. */
const QUOTED_FILM = /הסרט\s*["״“”]\s*(.+?)\s*["״“”](?=[\s.,:!+]|$)/;
const SEPARATOR = /\s*\|\s*|\s+[-–—]\s+/;

/** The film's name, or null for a night of shorts that goes by the evening's own name. */
function filmTitle(body: string[], heading: string): string | null {
  for (const line of body) {
    const m = QUOTED_FILM.exec(line);
    if (m) return m[1];
  }
  const parts = heading.split(SEPARATOR);
  return parts.length > 1 ? parts[0].replace(/^["״“”]+|["״“”]+$/g, "").trim() || null : null;
}

/**
 * "בר יין נעימה, ההגנה 50, תל אביב": a hall in the tables, or else a street address the map knows to
 * the house. Anything looser is a guess (asked for a house on Herzl in Jerusalem, it answered with a
 * bus stop in Ashdod called "Jerusalem"), and a night in the wrong town is worse than none.
 */
async function findPlace(address: string, heading: string): Promise<Venue | null> {
  const where = `${address} ${heading}`;
  const own = VENUES.find((v) => v.match.test(where));
  if (own) {
    const { id, name, city, address: street, lat, lng } = own;
    return { id, chain: CHAIN, name, city, address: street, lat, lng, kind: "boutique" };
  }
  const known = knownVenue(where);
  if (known) return known;

  const parts = address.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length < 3) return null;
  const name = parts[0];
  const city = /^(?:ת["״]א|תל[\s־-]?אביב.*|יפו)$/.test(parts[parts.length - 1]) ? "תל אביב" : parts[parts.length - 1];
  const street = /^(?:רחוב\s+|רח['׳]\s*)?(.+?)\s+(\d+)$/.exec(parts[parts.length - 2]);
  if (!street) return null;
  const hit = await geocode(`${street[1]} ${street[2]}`, city);
  const label = (hit?.label ?? "").replace(/[־–]/g, " ").split(",").map((s) => s.trim());
  const exact = label[0] === street[2] && street[1].split(/\s+/).every((w) => label[1]?.includes(w)) && label.slice(2).some((p) => p === city || p.startsWith(`${city} `));
  if (!hit || !exact) return null;
  return { id: `mc-${shortHash(`${name}|${city}`)}`, chain: CHAIN, name, city, address: `${street[1]} ${street[2]}`, lat: hit.lat, lng: hit.lng, kind: "boutique" };
}

export async function scrapeMicrocinema(): Promise<AdapterResult> {
  const nights = readNights(await getText(PROGRAMME));
  if (!nights.length) throw new Error("microcinema: no nights on the programme page");

  const venues = new Map<string, Venue>();
  const films = new Map<string, RawFilm>();
  const screenings: RawScreening[] = [];

  // A handful at a time are ahead, so they are read one by one. One that fails fails the source,
  // which keeps the whole programme as it was last read.
  for (const night of nights.filter((n) => n.at > Date.now() - 3600_000)) {
    const url = `${PROGRAMME}/${night.id}`;
    const html = await getText(url);
    const body = lines(/<div class="text free_text[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "");
    const dated = body.findLastIndex((l) => /^\d{1,2}\.\d{1,2}\.\d{4}/.test(l));
    const address = (dated >= 0 ? body[dated + 1] : body.find((l) => /יתקיים ב/.test(l))?.replace(/^.*?יתקיים ב/, "")) ?? "";
    const venue = await findPlace(address, night.heading);
    if (!venue) {
      console.warn(`  microcinema: skipped ${url}, no such place on the map: ${address || night.heading}`);
      continue;
    }

    const title = filmTitle(body, night.heading);
    const fields = (body.find((l) => l.includes("|") && /\d+\s*דקות/.test(l)) ?? "").split("|").map((s) => s.trim());
    const facts = fields.flatMap((f) => f.split(",").map((s) => s.trim()));
    const year = Number(facts.find((f) => /^(?:19|20)\d{2}$/.test(f)));
    const runtime = Number(/^(\d+)\s*דקות/.exec(facts.find((f) => /^\d+\s*דקות/.test(f)) ?? "")?.[1]);
    const trailer = /youtube\.com\/embed\/([\w-]{11})/.exec(html)?.[1];
    // the paragraph about the film is the longest thing above the date, bar the invitation itself
    const about = body.slice(0, dated >= 0 ? dated : undefined).filter((l) => !/מזמינים|להזמין אתכם/.test(l)).sort((a, b) => b.length - a.length)[0] ?? "";
    // "התכנסות 19:30 | הקרנה 20:00": the page is headed with when the doors open
    const film = /הקרנה\s+(\d{1,2}):(\d{2})/.exec(body[dated] ?? "");
    const startsAt = film ? night.startsAt.replace(/T\d{2}:\d{2}/, `T${film[1].padStart(2, "0")}:${film[2]}`) : night.startsAt;

    const filmId = `mc-${shortHash(title ?? night.heading)}`;
    venues.set(venue.id, venue);
    films.set(filmId, {
      chain: CHAIN,
      sourceId: filmId,
      title: title ?? night.heading,
      year: year || undefined,
      runtime: runtime > 30 ? runtime : undefined,
      // "דזוונגקה, אנגלית" is not a film in English: only the language named first counts
      language: fields.map((f) => LANGUAGES[f.split(",")[0].trim()]).find(Boolean),
      isIsraeli: facts.includes("ישראל") || undefined,
      synopsis: about.length > 80 ? about.slice(0, 900) : undefined,
      trailerUrl: trailer ? `https://www.youtube.com/watch?v=${trailer}` : undefined,
      isEvent: !title,
    });
    screenings.push({ chain: CHAIN, sourceId: `mc-${night.id}`, sourceFilmId: filmId, venueId: venue.id, startsAt, attrs: [], bookingUrl: url });
  }
  return { chain: CHAIN, venues: [...venues.values()], films: [...films.values()], screenings };
}
