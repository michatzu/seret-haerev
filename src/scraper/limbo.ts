/**
 * Limbo (קולנוע לימבו): cult, trash and hard-to-find films, Sundays and Mondays at HaMeretz 2, an
 * independent culture house in Kiryat HaMelacha.
 *
 * Its page lists every coming screening by name, day and hour. One whose tickets are on sale links
 * to a page of its own, which carries a schema.org Event; the rest are announced and nothing more.
 */
import type { AdapterResult, RawFilm, RawScreening } from "@/lib/types";
import { getText } from "./http";
import { zonedToIso } from "@/lib/tz";
import { shortHash } from "@/lib/text";
import { knownVenue } from "./popup";
import { decode } from "./microcinema";

const CHAIN = "other" as const;
const PROGRAMME = "https://hameretz2.org/limbo/";

interface LdEvent { "@type"?: string; startDate?: string; eventStatus?: string; description?: string; offers?: { availability?: string } }

function eventOf(html: string): LdEvent | null {
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
    try {
      const d = JSON.parse(m[1]) as LdEvent;
      if (d["@type"] === "Event" && d.startDate) return d;
    } catch { /* another block on the page */ }
  }
  return null;
}

/**
 * "הקוסם מארץ עוץ (1939)", "הכוכב הכחול + גור בנטביץ׳": the film, then its year or the guest who talks
 * after it. "ג׳וקר 1 + ג׳וקר 2" is a double bill: at the hour announced it is the first film that starts.
 */
function filmOf(raw: string): { title: string; year?: number; programme: boolean } {
  const parts = raw.split(/\s+\+\s+/).map((s) => s.trim()).filter(Boolean);
  const series = (s: string) => s.replace(/\s*\d+$/, "");
  const double = parts.length > 1 && parts.every((p) => /\d$/.test(p) && series(p) === series(parts[0]));
  if (double && / 1$/.test(parts[0])) return { title: series(parts[0]), programme: false };
  if (double || /פסטיבל|מרתון/.test(raw)) return { title: raw, programme: true };
  const year = /\s*\(((?:19|20)\d{2})\)\s*$/.exec(parts[0]);
  return { title: year ? parts[0].slice(0, year.index) : parts[0], year: year ? Number(year[1]) : undefined, programme: false };
}

export async function scrapeLimbo(): Promise<AdapterResult> {
  const venue = knownVenue("המרץ 2");
  const html = await getText(PROGRAMME);
  const list = /<ul class="hm2-sv-evs">([\s\S]*?)<\/ul>/.exec(html)?.[1];
  if (!venue || list === undefined) throw new Error("limbo: no list of screenings on its page");

  const films = new Map<string, RawFilm>();
  const screenings: RawScreening[] = [];
  const now = Date.now();
  for (const [, item] of list.matchAll(/<li>([\s\S]*?)<\/li>/g)) {
    const name = decode((/<b>([\s\S]*?)<\/b>/.exec(item)?.[1] ?? "").replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
    const d = /(\d{1,2})\.(\d{1,2})\s*·\s*(\d{1,2}):(\d{2})/.exec(item);
    if (!name || !d) continue;
    const page = /href="(https:\/\/hameretz2\.org\/e\/[^"]+)"/.exec(item)?.[1];
    const event = page ? eventOf(await getText(page)) : null;
    if (/Cancelled|Postponed/.test(event?.eventStatus ?? "")) continue;

    // the list gives no year: a day long gone is next year's
    const year = new Date(now).getFullYear();
    const listed = [year, year + 1].map((y) => zonedToIso(y, +d[2], +d[1], +d[3], +d[4])).find((iso) => Date.parse(iso) > now - 30 * 864e5);
    const startsAt = event?.startDate ?? listed;
    if (!startsAt || !(Date.parse(startsAt) > now - 3600_000)) continue;

    const { title: typed, year: named, programme } = filmOf(name);
    // "the big sleep", typed without capitals
    const title = /[א-תA-Z]/.test(typed) ? typed : typed.replace(/(^|\s)[a-z]/g, (c) => c.toUpperCase());
    const mentioned = [...(event?.description ?? "").matchAll(/\(((?:19|20)\d{2})\)/g)];
    const filmId = `limbo-${shortHash(title)}`;
    films.set(filmId, {
      chain: CHAIN,
      sourceId: filmId,
      title,
      year: programme ? undefined : named ?? (mentioned.length === 1 ? Number(mentioned[0][1]) : undefined),
      isEvent: programme,
    });
    screenings.push({
      chain: CHAIN,
      sourceId: `limbo-${startsAt.slice(0, 16)}`,
      sourceFilmId: filmId,
      venueId: venue.id,
      startsAt,
      attrs: [],
      bookingUrl: page ?? PROGRAMME,
      soldOut: /SoldOut/.test(event?.offers?.availability ?? "") || undefined,
    });
  }
  return { chain: CHAIN, venues: screenings.length ? [venue] : [], films: [...films.values()], screenings };
}
