/**
 * Cinema by Sam Spiegel (קולנוע סם שפיגל): two halls inside the film school on the Jerusalem Arts
 * Campus, run by its students three evenings a week, with a month and more announced ahead.
 *
 * The site is WordPress, and each screening is a "movie" record in its public API: both names in
 * the title, date and hour in fields of their own, and a first line of
 * "director | country | year | length | subtitles". A film shown twice is two records.
 * The summer rooftop series is a separate record type with its own place, and is not read here.
 */
import type { AdapterResult, RawFilm, RawScreening, Venue } from "@/lib/types";
import { getJson } from "./http";
import { zonedToIso } from "@/lib/tz";
import { LANGUAGES } from "./jaffacinema";
import { decode } from "./microcinema";

const CHAIN = "other" as const;
const HOST = "https://cinema.jsfs.co.il";
const API = `${HOST}/wp-json/wp/v2/movie?per_page=100&orderby=modified&_fields=id,link,title,content,acf`;

export const CINEMA_SPIEGEL: Venue = {
  id: "cinema-spiegel",
  chain: CHAIN,
  name: "קולנוע סם שפיגל",
  city: "ירושלים",
  address: "מנורה 3",
  lat: 31.77982,
  lng: 35.21297,
  kind: "boutique",
  url: HOST,
};

interface SpiegelMovie {
  id: number;
  link: string;
  title: { rendered: string };
  content: { rendered: string };
  acf?: { date?: string; hour?: string; eventer_url?: string };
}

const text = (html: string) => decode(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

/** "Rio Bravo | ריו בראבו", "לאן لوين | Where to": the two names come in either order, some with Arabic. */
function names(raw: string): { title: string; original?: string } {
  const parts = raw.replace(/[\u0600-\u06ff]+/g, " ").split("|").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  const hebrew = parts.find((p) => /[א-ת]/.test(p));
  const latin = parts.find((p) => /[A-Za-z]/.test(p) && !/[א-ת]/.test(p));
  return { title: hebrew ?? latin ?? "", original: hebrew ? latin : undefined };
}

export async function scrapeSpiegel(): Promise<AdapterResult> {
  const movies = await getJson<SpiegelMovie[]>(API);
  if (!Array.isArray(movies) || !movies.length) throw new Error("cinema spiegel: no films in the programme");

  const films = new Map<string, RawFilm>();
  const screenings: RawScreening[] = [];
  for (const m of movies) {
    const d = /^(\d{4})(\d{2})(\d{2})$/.exec(m.acf?.date ?? "");
    const hm = /^(\d{1,2}):(\d{2})/.exec(m.acf?.hour ?? "");
    const { title, original } = names(text(m.title.rendered));
    if (!d || !hm || !title) continue;
    const startsAt = zonedToIso(+d[1], +d[2], +d[3], +hm[1], +hm[2]);
    if (Date.parse(startsAt) < Date.now() - 3600_000) continue;

    const [first = "", ...rest] = m.content.rendered.split(/<\/p>|<br\s*\/?>/i).map(text).filter(Boolean);
    const fields = first.split("|").map((s) => s.trim());
    const year = Number(fields.find((f) => /^(?:18|19|20)\d{2}$/.test(f)));
    const runtime = Number(/^(\d+)\s*דק/.exec(fields.find((f) => /^\d+\s*דק/.test(f)) ?? "")?.[1]);
    // without a year it is not the line of facts but the name of the series the evening belongs to
    const about = (year ? rest : [first, ...rest]).join(" ");

    const key = `${title}|${original ?? ""}`.toLowerCase();
    let film = films.get(key);
    if (!film) {
      films.set(key, film = {
        chain: CHAIN,
        sourceId: `spiegel-${m.id}`, // its page, where posters.ts finds the still
        title,
        originalTitle: original,
        year: year || undefined,
        runtime: runtime > 30 ? runtime : undefined,
        director: year && fields.length > 2 ? fields[0] : undefined,
        language: fields.map((f) => LANGUAGES[f.split(",")[0].trim()]).find(Boolean),
        isIsraeli: fields.some((f) => /^ישראל(?:\s*[/,]|$)/.test(f)) || undefined,
        synopsis: about.length > 80 ? about.slice(0, 900) : undefined,
        isEvent: false,
      });
    }
    screenings.push({
      chain: CHAIN,
      sourceId: `spiegel-${m.id}`,
      sourceFilmId: film.sourceId,
      venueId: CINEMA_SPIEGEL.id,
      startsAt,
      attrs: fields.some((f) => /כתוביות בעברית/.test(f)) ? ["subbed"] : [],
      // a date announced before its tickets go on sale has only its own page
      bookingUrl: m.acf?.eventer_url || m.link,
    });
  }
  return { chain: CHAIN, venues: screenings.length ? [CINEMA_SPIEGEL] : [], films: [...films.values()], screenings };
}
