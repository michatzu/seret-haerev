/** Cinematheques publish plain HTML schedules; each one gets a small parser. */
import type { AdapterResult, RawFilm, RawScreening, Venue } from "@/lib/types";
import { VENUE_BY_ID } from "@/data/venues";
import { localIsoToIso, ymdInIsrael, ymdPlusDays, zonedToIso as zonedIso } from "@/lib/tz";
import { getFragment, getText, pool } from "./http";
import { normalizeTitle, shortHash } from "@/lib/text";
import { looksLikeEvent } from "./modulus";
import { ticketEvents, type TicketEvent } from "./smarticket";
import { herzliyaPage, jerusalemPage, readPages, telAvivPage, type PageFacts } from "./pages";

/**
 * How far ahead to keep what a cinematheque publishes.
 *
 * They print a month's programme at a time, and some list next season's courses and operas months
 * early. The site's longest view is a month, so anything short of everything they have published
 * leaves holes in it; a third of a year keeps all of that and still stops a listing that runs away.
 */
const HORIZON_DAYS = 120;

/** What an evening adds to the film: "מטריקס + הרצאה מפי שי בידרמן", "פורסט גאמפ + הקדמה". */
const EXTRAS = /\s*\+\s*(?:הרצאה|הקדמה|מבוא|שיחה|שיח|מפגש|פאנל|דיון|מוזיקה live).*$/i;
const TALK = /הרצאה/;

/** The film's own page, laid over what the calendar says. TMDB's word still comes first where it has one. */
const fromPage = (p: PageFacts | null | undefined): Partial<RawFilm> => p ? {
  originalTitle: p.original, nameHint: p.hint, year: p.year, country: p.country, runtime: p.runtime, director: p.director,
  cast: p.cast?.length ? p.cast : undefined, language: p.language, synopsis: p.synopsis, stillUrl: p.still,
  isIsraeli: p.country === "ישראל" || undefined,
} : {};

/* ---------------- Jerusalem (Drupal calendar view, one request per day) ---------------- */
const JLM_VENUE = "cinematheque-jlm";
/** It can only be asked a day at a time: two months is this month and all of the next one. */
const JLM_DAYS = 62;
/** The view the page's own day pager reloads; the same rows as the page, at a tenth of the size. */
const JLM_VIEW = "https://jer-cin.org.il/he/views/ajax?view_name=custom_calendar_floating_pane&view_display_id=block_1&view_args=";
const JLM_PAGE = "https://jer-cin.org.il/he/article/4285?date=";

/** One day's rows of the calendar view, from its ajax endpoint or, failing that, the page. */
async function jlmDay(date: string): Promise<string> {
  try {
    const cmds = JSON.parse(await getText(JLM_VIEW + date, { headers: { accept: "application/json, text/javascript, */*; q=0.01", "x-requested-with": "XMLHttpRequest" } })) as { data?: unknown }[];
    const html = cmds.map((c) => (typeof c.data === "string" ? c.data : "")).join("");
    if (html.includes("view-custom-calendar-floating-pane")) return html;
  } catch {
    /* fall back to the page itself */
  }
  const page = await getText(JLM_PAGE + date);
  // the page also carries today's full calendar and carousels; the day's rows sit between these two
  const start = page.indexOf("view-custom-calendar-floating-pane");
  const end = page.indexOf("link-main-calendar", start);
  // a day with nothing on still has the frame it would stand in
  if (start < 0) throw new Error("Jerusalem cinematheque: a page with no calendar in it");
  return page.slice(start, end < 0 ? undefined : end);
}

/**
 * The row's link names what is shown; the ticket button often names the occasion instead, the
 * lecture's title or the course's ("אגדות, פאשיזם והתנגדות..." for "המבוך של פאן + הרצאה").
 */
function jlmTitle(link: string): string {
  return link
    .replace(/^\s*\d{1,2}:\d{2}\s*[-–]\s*\d{1,2}:\d{2}\s+/, "") // "10:00-14:00 יריד אומנים..."
    .replace(/\s*\|\s*הקרנות קבועות\s*$/, "") // the regular run, not part of the name
    .replace(/\s+/g, " ")
    .trim();
}
/** A course or a concert-lecture is built around a film shown whole, which its page names. */
const JLM_SESSION = /^(קורס|קונצ'רטו|קונצרטו)\s*:\s*/;
/** The family-day fair, and club evenings that will not say what they are showing. */
const JLM_EVENT = /יריד|דיסקו|^מועדון טרום בכורה\s*:/;
const jlmEvent = (node: string) => `https://jer-cin.org.il/he/event/${node}`;

export async function scrapeJerusalemCinematheque(days = JLM_DAYS): Promise<AdapterResult> {
  const venue = VENUE_BY_ID.get(JLM_VENUE)!;
  const films = new Map<string, RawFilm>();
  const rows: { node: string; label: string; startsAt: string; order?: { id: string; url: string } }[] = [];
  const dates = Array.from({ length: days }, (_, i) => ymdPlusDays(i));
  const results = await pool(dates, 3, async (date) => {
    const html = await jlmDay(date);
    // one row per screening: its time, a ticket button when tickets are sold here, and a link to the event
    for (const row of html.split('<div class="item">').slice(1)) {
      const iso = /class="date-display-single"[^>]*content="([^"]+)"/.exec(row)?.[1];
      const nodeId = /<a href="\/he\/event\/(\d+)"/.exec(row)?.[1] ?? /calendar\.(\d+)\./.exec(row)?.[1];
      if (!iso || !nodeId || !iso.startsWith(date)) continue;
      const button = /<button class="toptix-purchase"\s+data-url="([^"]+)"\s+data-event-id="(\d+)"[^>]*?data-event-title="([^"]*)"/.exec(row);
      const link = /<a href="\/he\/event\/\d+">([^<]*)<\/a>/.exec(row)?.[1];
      const title = jlmTitle(decode(link ?? button?.[3] ?? ""));
      if (!title) continue;
      rows.push({ node: nodeId, label: title, startsAt: iso, order: button ? { id: button[2], url: decode(button[1]) } : undefined });
    }
  });
  const failed = results.filter((r) => r.status === "rejected").length;
  if (failed && failed === results.length) throw new Error(`all ${failed} Jerusalem requests failed`);

  rows.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const pages = await readPages(rows.map((r) => jlmEvent(r.node)), jerusalemPage);
  const titleToFilm = new Map<string, string>(); // the same film screens on several nodes
  const screenings: RawScreening[] = rows.map((r) => {
    const page = pages.get(jlmEvent(r.node));
    const session = JLM_SESSION.test(r.label);
    // a dubbed print says so in the calendar only
    const title = page?.title && !/מדובב|דיבוב/.test(r.label) ? page.title : r.label.replace(JLM_SESSION, "").replace(EXTRAS, "");
    // the node id is the film's own page, which is where its poster lives
    const key = title.toLowerCase();
    const id = titleToFilm.get(key) ?? `jlm-node-${r.node}`;
    if (!titleToFilm.has(key)) titleToFilm.set(key, id);
    if (!films.has(id)) {
      const isEvent = !page?.title && (session || page?.broadcast || JLM_EVENT.test(r.label) || looksLikeEvent(title));
      films.set(id, { chain: "cinematheque", sourceId: id, title, ...fromPage(page), isEvent });
    }
    return {
      chain: "cinematheque",
      sourceId: r.order ? `jlm-${r.order.id}` : `jlm-node-${r.node}-${r.startsAt.slice(0, 16)}`,
      sourceFilmId: id,
      venueId: JLM_VENUE,
      startsAt: r.startsAt,
      attrs: session || TALK.test(r.label) ? ["talk"] : [],
      bookingUrl: r.order?.url ?? jlmEvent(r.node),
    };
  });
  return { chain: "cinematheque", venues: [venue], films: [...films.values()], screenings, missed: failed ? `${failed} days failed` : undefined };
}

function decode(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}

export const CINEMATHEQUE_VENUES: Venue[] = [];

/* ---------------- Haifa (Ethos event listing, sixteen at a time) ---------------- */
const HAIFA_VENUE = "cinematheque-haifa";
/**
 * The monthly programme page loads its events sixteen at a time as you scroll, by asking for the
 * next batch with the ones already on screen listed; the first batch alone is a week.
 */
const HAIFA_EVENTS = "https://www.haifacin.co.il/includes/events.php";
const HAIFA_MAX_PAGES = 15;

export async function scrapeHaifaCinematheque(): Promise<AdapterResult> {
  const venue = VENUE_BY_ID.get(HAIFA_VENUE)!;
  const films = new Map<string, RawFilm>();
  const screenings: RawScreening[] = [];
  const [ty, tm, td] = ymdPlusDays(0).split("-");
  const horizon = Date.now() + HORIZON_DAYS * 864e5;
  const shown: string[] = [];
  for (let page = 0; page < HAIFA_MAX_PAGES; page++) {
    const url = `${HAIFA_EVENTS}?ajax=1&lang=heb&date=${td}.${tm}.${ty}&category=trom&start=${page}&limit=7&shownEvents=${shown.join(",")}`;
    const html = (await getFragment(url, { headers: { "x-requested-with": "XMLHttpRequest" } })).replace(/\s+/g, " ");
    let fresh = 0;
    for (const block of html.split(/<div class=['"]portfolio [^'"]*eventContX['"]/).slice(1)) {
      const id = /data-id=['"](\d+)['"]/.exec(block)?.[1];
      if (!id || shown.includes(id)) continue;
      shown.push(id);
      fresh++;
      const title = /class=['"]portfolio-title['"]>\s*([^<]+?)\s*</.exec(block)?.[1];
      // "6.11.26 17:15 , סרט ברפפורט": date, time and hall (Rappaport is next door, at HaNassi 140)
      const when = /class=['"]portfolio-details['"]>\s*(\d{1,2})\.(\d{1,2})\.(\d{2,4})\s+(\d{1,2}):(\d{2})\s*,?\s*([^<]*?)\s*</.exec(block);
      const img = /<img src=['"](https:\/\/www\.ethos\.co\.il\/prdPics\/[^'"]+)['"]/.exec(block)?.[1];
      if (!title || !when) continue;
      const [, d, mo, yy, hh, mm, hall] = when;
      const year = yy.length === 2 ? 2000 + Number(yy) : Number(yy);
      const startsAt = zonedIso(year, Number(mo), Number(d), Number(hh), Number(mm));
      if (new Date(startsAt).getTime() > horizon) continue;
      const cleanName = decode(title);
      const filmId = "haifa-" + shortHash(cleanName.toLowerCase());
      // "רוקולנוע" is the house's rock-history lecture with clips; the rest of the programme is films
      if (!films.has(filmId)) films.set(filmId, { chain: "cinematheque", sourceId: filmId, title: cleanName, posterUrl: img, isEvent: /רוקולנוע/.test(cleanName) });
      screenings.push({
        chain: "cinematheque",
        sourceId: `haifa-${id}-${d}${mo}${hh}${mm}`,
        sourceFilmId: filmId,
        venueId: HAIFA_VENUE,
        startsAt,
        attrs: [],
        hall: hall ? decode(hall) : undefined,
        bookingUrl: `https://www.haifacin.co.il/Event/${id}`,
      });
    }
    if (!fresh) break; // an empty batch is the end of the programme
  }
  if (!screenings.length) throw new Error("Haifa cinematheque: no screenings parsed");
  return { chain: "cinematheque", venues: [venue], films: [...films.values()], screenings };
}

/* ---------------- Tel Aviv (WordPress theme ajax: the dates, then each day's calendar) ---------------- */
const TA_VENUE = "cinematheque-ta";
const TA_AJAX = "https://www.cinema.co.il/wp-content/themes/cinematheque_new_theme/ajax_data.php";
const OPTION_RE = /<option value="([^"]+)"(?:[^>]*data-date="([^"]*)")?(?:[^>]*data-time="([^"]*)")?[^>]*>([^<]*)<\/option>/g;

function options(html: string): { value: string; date?: string; time?: string; label: string }[] {
  return [...html.matchAll(OPTION_RE)].map((m) => ({ value: m[1], date: m[2], time: m[3], label: decode(m[4]).trim() })).filter((o) => o.value && !/^בחר/.test(o.label));
}

/** What follows a "|" when it describes the screening rather than names anything. */
const TA_LABEL = /^(הקרנ|טרום בכורה|בכורה|מועדון|מפגש|פאנל|הרצאה|שיחה|דיון|\d+\s*שנה|מדובב|כתוביות|ללא תשלום|בליווי|vod)/i;

/**
 * "בלייד ראנר | הקרנה+פאנל | מועדון" is the film and what the screening adds, so the film is the
 * first part. But "אפטר בסינמטק | סנאץ'" and "אפטר בסינמטק | באטמן" are a series and its films,
 * and cutting at the "|" made them one film called "אפטר בסינמטק". A first part that comes with
 * several different second parts is a series, and keeps the second part beside it.
 */
function taTitles(labels: string[]): Map<string, string> {
  const split = (label: string) => {
    const [first = "", ...rest] = label.split("|").map((p) => p.trim()).filter(Boolean);
    return { first: first.replace(/\s+הקרנות קבועות$/, ""), second: rest.find((p) => !TA_LABEL.test(p)) };
  };
  const seconds = new Map<string, Set<string>>();
  for (const label of labels) {
    const { first, second } = split(label);
    if (second) seconds.set(first, (seconds.get(first) ?? new Set()).add(second));
  }
  const out = new Map<string, string>();
  for (const label of labels) {
    const { first, second } = split(label);
    out.set(label, (second && (seconds.get(first)?.size ?? 0) > 1 ? `${first} | ${second}` : first) || label);
  }
  return out;
}

/** A film the calendar gives no country for: a dubbed one, one with only its English name beside it, a shorts programme. */
const TA_UNMARKED_FILM = /מדובב|^הקרנת|שעת סיפור\s*\+\s*הקרנה|\|\s*[A-Za-z][A-Za-z\s'’:!?.-]+$/;
/** Evenings with a name of their own, and then the film's. */
const TA_SERIES = /^(?:איך לקרוא קולנוע|מועדון הסרט[^+|]*|אפטר בסינמטק|בכורה של ביכורים|המלבישה)\s*[+|:]\s*/;
/** "סטאלקר – מדובב", "החותם השביעי – 70 שנה", "לשחרר את ווילי 10+": the film without what is said about it. */
const taFilmName = (title: string) =>
  title.replace(TA_SERIES, "").replace(EXTRAS, "").replace(/\s+[–-]\s+(?:\d+ שנה|מועדון .*|נבחרי .*)$/, "").replace(/\s+\d+\+$/, "").trim() || title;
const definedOnly = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export async function scrapeTelAvivCinematheque(days = HORIZON_DAYS): Promise<AdapterResult> {
  const venue = VENUE_BY_ID.get(TA_VENUE)!;
  const last = ymdPlusDays(days);
  // every date that has a screening: a month of days, then the odd course meeting months ahead
  const dates = [...new Set(options(await getFragment(`${TA_AJAX}?action=get_dates_all&lang=he`)).map((d) => d.date ?? ""))].filter((d) => d && d >= ymdPlusDays(0) && d <= last);
  if (!dates.length) throw new Error("no dates in the Tel Aviv cinematheque's calendar");
  // the calendar answers for a whole day at once: titles, times and order links
  const rows: { date: string; label: string; made: string; page: string; time: string; order?: string }[] = [];
  const results = await pool(dates, 3, async (date) => {
    const html = (await getFragment(`${TA_AJAX}?action=get_cal_data1&ids=&date=${date}&lang=he`)).split("@")[0];
    for (const entry of html.split('<div class="calentry">').slice(1)) {
      const link = /<span class="s1"><a href=['"]([^'"]+)['"]>([^<]*)<\/a>/.exec(entry);
      const label = link ? decode(link[2]).replace(/\s+/g, " ").trim() : "";
      if (!link || !label) continue;
      const made = decode(/<span class="s2">([^<]*)/.exec(entry)?.[1] ?? "").replace(/\s+/g, " ").trim();
      for (const li of entry.match(/<li>[\s\S]*?<\/li>/g) ?? []) {
        const hm = />\s*(\d{1,2}):(\d{2})\s*</.exec(li);
        if (hm) rows.push({ date, label, made, page: decode(link[1]), time: `${hm[1]}:${hm[2]}`, order: /pres\.global\/order\/(\d+)/.exec(li)?.[1] });
      }
    }
  });
  const failed = results.filter((r) => r.status === "rejected").length;
  if (failed && failed === results.length) throw new Error(`all ${failed} Tel Aviv calendar requests failed`);

  rows.sort((a, b) => a.date.localeCompare(b.date));
  const pages = await readPages(rows.map((r) => r.page), telAvivPage);
  const titles = taTitles([...new Set(rows.map((r) => r.label))]);
  // "רוסיה 2013" stands beside every film and beside no lecture; without any, only the words are left
  const marked = rows.some((r) => /\d{4}/.test(r.made));
  const films = new Map<string, RawFilm>();
  const screenings: RawScreening[] = [];
  for (const r of rows) {
    const page = pages.get(r.page);
    const year = Number(/^[^\d]*((?:18|19|20)\d{2})$/.exec(r.made)?.[1]) || undefined;
    // a course's session is named after the lecture; the film it shows is on its page
    const session = !r.made && !!page?.title;
    const title = page?.title && !/מדובב/.test(r.label) ? page.title : taFilmName(titles.get(r.label)!);
    const isEvent = marked
      ? !r.made && !page && !TA_UNMARKED_FILM.test(r.label)
      : /פאנל|הרצאה|מפגש|אירוע|פסטיבל|טקס/.test(r.label) && !/הקרנה/.test(r.label);
    const filmId = `ta-${session ? "session-" : ""}${shortHash(title.toLowerCase())}`;
    if (!films.has(filmId)) films.set(filmId, { chain: "cinematheque", sourceId: filmId, title, year, ...definedOnly(fromPage(page)), isEvent });
    const [y, mo, dd] = r.date.split("-").map(Number);
    const [hh, mm] = r.time.split(":").map(Number);
    screenings.push({
      chain: "cinematheque",
      sourceId: r.order ? `ta-${r.order}` : `ta-${shortHash(`${title}${r.date}${r.time}`)}`,
      sourceFilmId: filmId,
      venueId: TA_VENUE,
      startsAt: zonedIso(y, mo, dd, hh, mm),
      attrs: session || TALK.test(r.label) ? ["talk"] : [],
      bookingUrl: r.order ? `https://cintlv.pres.global/order/${r.order}` : r.page,
    });
  }
  if (dates.length && !screenings.length) throw new Error("Tel Aviv cinematheque: no screenings parsed");
  return { chain: "cinematheque", venues: [venue], films: [...films.values()], screenings, missed: failed ? `${failed} days failed` : undefined };
}

/* ---------------- Holon (WordPress REST: one post per film, showtimes in ACF) ---------------- */
const HOLON_VENUE = "cinematheque-holon";
const HOLON_API = "https://www.cinemaholon.org.il/wp-json/wp/v2/mt_event";
/** Only what is read below: the full posts are 2.6MB a page, these are 70KB. */
const HOLON_FIELDS = "id,title,link,acf.event_display_dates,acf.LongMinutes,acf.MediumImageUrl,acf.TrailerUrl,acf.BriefText,acf.ages";
const HOLON_MAX_PAGES = 6;

interface HolonDate { ActualEventDate?: string; DirectLink?: string; EventId?: string; SoldOut?: string }
interface HolonPost {
  id: number;
  title?: { rendered?: string };
  link?: string;
  acf?: {
    event_display_dates?: HolonDate[];
    LongMinutes?: string | number;
    MediumImageUrl?: string;
    TrailerUrl?: string;
    BriefText?: string;
    ages?: string;
    cast?: string;
  };
}

export async function scrapeHolonCinematheque(days = HORIZON_DAYS): Promise<AdapterResult> {
  const venue = VENUE_BY_ID.get(HOLON_VENUE)!;
  const films = new Map<string, RawFilm>();
  const screenings: RawScreening[] = [];
  const seen = new Set<string>();
  const now = Date.now();
  const horizon = now + days * 864e5;
  let posts = 0;

  // There are hundreds of posts, one per film ever shown. A film that gets new dates gets edited,
  // so newest-edited first puts every one with dates ahead on the first page or two; the publish
  // date does not, and a film posted in the spring and brought back this month was missed.
  for (let page = 1; page <= HOLON_MAX_PAGES; page++) {
    let batch: HolonPost[];
    try {
      batch = JSON.parse(await getFragment(`${HOLON_API}?per_page=100&orderby=modified&order=desc&page=${page}&_fields=${HOLON_FIELDS}`)) as HolonPost[];
    } catch (e) {
      if (page === 1) throw e;
      break; // past the last page WordPress answers 400
    }
    posts += batch.length;
    const before = screenings.length;
    for (const post of batch) {
      const title = decode(post.title?.rendered ?? "").replace(/\s+/g, " ").trim();
      const dates = post.acf?.event_display_dates ?? [];
      if (!title || !dates.length) continue;
      const filmId = `holon-${post.id}`;
      for (const d of dates) {
        if (!d.ActualEventDate) continue;
        let startsAt: string;
        try { startsAt = localIsoToIso(d.ActualEventDate); } catch { continue; }
        const t = new Date(startsAt).getTime();
        if (!Number.isFinite(t) || t < now - 3600_000 || t > horizon) continue;
        const sourceId = `holon-${d.EventId ?? `${post.id}-${startsAt}`}`;
        if (seen.has(sourceId)) continue; // a post edited mid-walk can turn up on two pages
        seen.add(sourceId);
        if (!films.has(filmId)) {
          const runtime = Number(post.acf?.LongMinutes);
          films.set(filmId, {
            chain: "cinematheque",
            sourceId: filmId,
            title,
            runtime: Number.isFinite(runtime) && runtime > 0 ? runtime : undefined,
            posterUrl: post.acf?.MediumImageUrl || undefined,
            trailerUrl: post.acf?.TrailerUrl || undefined,
            synopsis: post.acf?.BriefText ? stripHtml(post.acf.BriefText) : undefined,
            ageRating: post.acf?.ages || undefined,
            isEvent: /הרצאה|פאנל|מפגש|טקס|מופע/.test(title) && !/הקרנ/.test(title),
          });
        }
        screenings.push({
          chain: "cinematheque",
          sourceId,
          sourceFilmId: filmId,
          venueId: HOLON_VENUE,
          startsAt,
          attrs: [],
          bookingUrl: d.DirectLink || post.link || "https://www.cinemaholon.org.il",
          soldOut: /true|1|כן/i.test(d.SoldOut ?? ""),
        });
      }
    }
    if (batch.length < 100 || screenings.length === before) break;
  }
  if (posts && !screenings.length) throw new Error("Holon: no upcoming screenings parsed");
  return { chain: "cinematheque", venues: [venue], films: [...films.values()], screenings };
}

const stripHtml = (s: string) => decode(s.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 600);

/* ---------------- Herzliya (WordPress REST for the screenings, the home page for their dates) ---------------- */
const HERZ_VENUE = "cinematheque-herzliya";
const HERZ_API = "https://www.hcinema.org.il/wp-json/wp/v2/screenings";
/** The films themselves, each with a page of its own; a screening carries its film's exact title. */
const HERZ_FILMS = "https://www.hcinema.org.il/wp-json/wp/v2/movies?per_page=100&orderby=modified&_fields=title,link&page=";
const HERZ_HOME = "https://www.hcinema.org.il/";
const HERZ_MAX_PAGES = 5;
/** "3.10 14:00 | כימים אחדים + הרצאה מפי ענת שרון בלייס" */
const HERZ_TITLE = /^\s*(\d{1,2})\.(\d{1,2})\s+(\d{1,2}):(\d{2})\s*\|\s*(.+)$/;

/** "פסטיבל אקי-נו לקולנוע יפני 2027: אירוע פתיחה – סינסין והעכבר" -> the film. */
const HERZ_SERIES = /^(?:(?:פסטיבל [^:]+|דייט סילבסטר|טרום בכורה(?: ישראלית)?|בכורה)\s*:\s*(?:אירוע פתיחה\s*[–-]\s*)?|(?:על הדימויים|[^:]+ מציג)\s*:.*\s[–-]\s)/;
/** An evening with a guest whose film is not named. */
const HERZ_EVENT = /ערב זיכרון|אורחת?\s*:/;
const herzFilmName = (label: string) =>
  label.replace(/\s*\((?:ללא תשלום|שלישי זהב)[^)]*\)/g, "").replace(EXTRAS, "").replace(/\s+בהשתתפות הרכב.*$/, "").replace(HERZ_SERIES, "").trim() || label;

/** Each film's page, by the title its screenings carry. */
async function herzliyaPages(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const batches = await Promise.allSettled([1, 2, 3].map(async (p) => JSON.parse(await getFragment(HERZ_FILMS + p)) as { title?: { rendered?: string }; link?: string }[]));
  for (const b of batches) {
    if (b.status !== "fulfilled") continue; // the schedule stands without them
    for (const m of b.value) {
      const t = decode(m.title?.rendered ?? "").replace(/\s+/g, " ").trim();
      if (t && m.link && !out.has(t)) out.set(t, m.link);
    }
  }
  // the same film on an ordinary night, for an occasion that has no page of its own
  for (const [t, link] of [...out]) if (!out.has(herzFilmName(t))) out.set(herzFilmName(t), link);
  return out;
}

interface HerzListed { at: [number, number, number, number, number]; link?: string }
/**
 * The date in a screening's title is typed by hand and can be wrong ("6.10 21:30" for a screening
 * on 6.11); the home page lists every screening by post id with the date from its own field, and
 * links it to its film's page. A screening's own address, which the API gives, is a page that does
 * not exist: every one of them answers 404.
 */
async function herzliyaListed(): Promise<Map<string, HerzListed>> {
  const out = new Map<string, HerzListed>();
  try {
    const html = await getText(HERZ_HOME);
    const items = html.split(/<div class="jet-listing-grid__item[^"]*" data-post-id="(\d+)"/);
    for (let i = 1; i + 1 < items.length; i += 2) {
      const m = /__content"\s*>\s*(\d{2})\/(\d{2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s*</.exec(items[i + 1]);
      const link = /href="(https:\/\/www\.hcinema\.org\.il\/movies\/[^"]+)"/.exec(items[i + 1])?.[1];
      if (m && !out.has(items[i])) out.set(items[i], { at: [+m[3], +m[2], +m[1], +m[4], +m[5]], link: link && decode(link) });
    }
  } catch {
    /* the titles' own dates will do */
  }
  return out;
}

export async function scrapeHerzliyaCinematheque(days = HORIZON_DAYS): Promise<AdapterResult> {
  const venue = VENUE_BY_ID.get(HERZ_VENUE)!;
  const listedById = herzliyaListed();
  const onSale = ticketEvents("hcinema").catch((): TicketEvent[] => []); // the film's page will do
  const pageByTitle = herzliyaPages();
  const posts: { id: number; title?: { rendered?: string } }[] = [];
  for (let page = 1; page <= HERZ_MAX_PAGES; page++) {
    let batch: typeof posts;
    try {
      batch = JSON.parse(await getFragment(`${HERZ_API}?per_page=100&orderby=date&order=desc&page=${page}&_fields=id,title`)) as typeof posts;
    } catch (e) {
      if (page === 1) throw e;
      break; // past the last page WordPress answers 400
    }
    posts.push(...batch);
    if (batch.length < 100) break;
  }
  const listed = await listedById;
  const linkOf = await pageByTitle;
  const films = new Map<string, RawFilm>();
  const rows: { id: number; raw: string; startsAt: string; link?: string }[] = [];
  const now = new Date();
  const horizon = now.getTime() + days * 864e5;

  for (const post of posts) {
    const full = decode(post.title?.rendered ?? "").replace(/\s+/g, " ").trim();
    const m = HERZ_TITLE.exec(full);
    const when = listed.get(String(post.id));
    let startsAt: string;
    try {
      if (when) startsAt = zonedIso(...when.at);
      else if (m) {
        const day = Number(m[1]), month = Number(m[2]);
        // the title carries no year: pick the one that puts the screening in the coming window
        startsAt = zonedIso(pickYear(month, day, now), month, day, Number(m[3]), Number(m[4]));
      } else continue;
    } catch { continue; }
    const t = new Date(startsAt).getTime();
    if (!Number.isFinite(t) || t < now.getTime() - 3600_000 || t > horizon) continue;
    const raw = (m ? m[5] : full).trim();
    if (raw) rows.push({ id: post.id, raw, startsAt, link: when?.link });
  }
  rows.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const pageOf = (raw: string) => linkOf.get(raw) ?? linkOf.get(herzFilmName(raw)) ?? "";
  const pages = await readPages(rows.map((r) => pageOf(r.raw)).filter(Boolean), herzliyaPage);
  const sold = await onSale;
  /** The page that sells this very screening: the same minute, and the same film by name. */
  const ticketOf = (title: string, startsAt: string) => {
    const name = normalizeTitle(title);
    return sold.find((e) => e.startsAt === startsAt && (normalizeTitle(e.title).includes(name) || name.includes(normalizeTitle(herzFilmName(e.title)))));
  };
  const screenings = rows.map((r): RawScreening => {
    const page = pages.get(pageOf(r.raw));
    const title = herzFilmName(r.raw);
    const filmId = `herz-${shortHash(title.toLowerCase())}`;
    if (!films.has(filmId)) films.set(filmId, { chain: "cinematheque", sourceId: filmId, title, ...fromPage(page), isEvent: HERZ_EVENT.test(r.raw) || (!page?.year && looksLikeEvent(title)) });
    const ticket = ticketOf(title, r.startsAt);
    return {
      chain: "cinematheque", sourceId: `herz-${r.id}`, sourceFilmId: filmId, venueId: HERZ_VENUE, startsAt: r.startsAt,
      attrs: TALK.test(r.raw) ? ["talk"] : [], soldOut: ticket?.soldOut || undefined,
      bookingUrl: ticket?.url || r.link || pageOf(r.raw) || HERZ_HOME,
    };
  });
  return { chain: "cinematheque", venues: [venue], films: [...films.values()], screenings };
}

/** A day/month with no year: choose the year that lands nearest ahead of today. */
function pickYear(month: number, day: number, now: Date): number {
  const y = now.getFullYear();
  const candidates = [y - 1, y, y + 1];
  let best = y, bestScore = Infinity;
  for (const c of candidates) {
    const diff = Date.UTC(c, month - 1, day, 12) - now.getTime();
    const score = diff < -2 * 864e5 ? Infinity : diff; // already well past: reject
    if (score < bestScore) { bestScore = score; best = c; }
  }
  return best;
}

/* ---------------- Sderot (Drupal listing, with its ticket shop for the hour) ---------------- */
const SDEROT_VENUE = "cinematheque-sderot";
/** <div class="title"><a href="/movie/1471">בחזרה מההימלאיה | Valle de sombras</a></div> */
const SDEROT_TITLE = /<div class="title">\s*<a[^>]*>([^<]{2,160})<\/a>/;
const SDEROT_TIME = /<time[^>]+datetime="(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)"[^>]*>\s*(\d{1,2}):(\d{2})\s*</;
const SDEROT_TICKETS = /<a[^>]+href="(https:\/\/sderot-cin\.smarticket[^"]+)"/;

/**
 * The attribute is not to be trusted: some rows carry true UTC (17:30Z, shown as 19:30) and some the
 * local hour with a Z on it (19:30Z, shown as 19:30). What a visitor reads is right in both, so the
 * hour comes from there and the attribute gives only the day.
 */
function sderotTime(stamp: string, hour: number, minute: number): string {
  const [y, m, d] = (Number(stamp.slice(11, 13)) === hour ? stamp.slice(0, 10) : ymdInIsrael(new Date(stamp))).split("-").map(Number);
  return zonedIso(y, m, d, hour, minute);
}

export async function scrapeSderotCinematheque(days = HORIZON_DAYS): Promise<AdapterResult> {
  const venue = VENUE_BY_ID.get(SDEROT_VENUE)!;
  const [html, sold] = await Promise.all([
    getText("https://www.sderot-cin.org.il/movies"),
    ticketEvents("sderot-cin").catch((): TicketEvent[] => []), // the listing stands without it
  ]);
  const soldById = new Map(sold.map((e) => [String(e.id), e]));
  const films = new Map<string, RawFilm>();
  const screenings: RawScreening[] = [];
  const now = Date.now();
  const horizon = now + days * 864e5;

  // one screening per .views-row
  if (!html.includes('<div class="views-row">')) throw new Error("Sderot cinematheque: a page with no schedule in it");
  for (const row of html.split(/<div class="views-row">/).slice(1)) {
    const time = SDEROT_TIME.exec(row);
    const titleM = SDEROT_TITLE.exec(row);
    if (!time || !titleM) continue;
    const tickets = decode(SDEROT_TICKETS.exec(row)?.[1] ?? "");
    const shown = sderotTime(time[1], +time[2], +time[3]);
    // a row can link to another night of its film, so the shop's hour counts only for the same day
    const linked = soldById.get(/[?&]id=(\d+)/.exec(tickets)?.[1] ?? "");
    const event = linked && sold.find((e) => e.title === linked.title && e.startsAt.slice(0, 10) === shown.slice(0, 10) && (e === linked || linked.startsAt.slice(0, 10) !== shown.slice(0, 10)));
    const startsAt = event?.startsAt ?? shown;
    const t = Date.parse(startsAt);
    if (!Number.isFinite(t) || t < now - 3600_000 || t > horizon) continue;
    const full = decode(titleM[1]).replace(/\s+/g, " ").trim();
    let title = full.split("|")[0].trim() || full; // "עברית | English" -> Hebrew
    title = title.replace(/\s+[-–—]\s+(לרגל|חוגגים|הקרנה חגיגית|במסגרת)[\sל].*$/u, "").trim();
    if (!title) continue;
    // the row links to the film's own page, which is the only place its still lives
    const movieId = /href="\/movie\/(\d+)"/.exec(row)?.[1];
    const filmId = movieId ? `sderot-movie-${movieId}` : `sderot-${shortHash(title.toLowerCase())}`;
    if (!films.has(filmId)) {
      const original = full.includes("|") ? full.split("|").slice(1).join("|").trim() : undefined;
      films.set(filmId, { chain: "cinematheque", sourceId: filmId, title, originalTitle: original && /[A-Za-z]/.test(original) ? original : undefined });
    }
    screenings.push({
      chain: "cinematheque",
      sourceId: `sderot-${shortHash(`${title}${time[1]}`)}`,
      sourceFilmId: filmId,
      venueId: SDEROT_VENUE,
      startsAt,
      attrs: [],
      bookingUrl: (event !== linked && event?.url) || tickets || "https://www.sderot-cin.org.il/movies",
      soldOut: event?.soldOut || undefined,
    });
  }
  return { chain: "cinematheque", venues: [venue], films: [...films.values()], screenings };
}
