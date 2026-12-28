/**
 * Is what the site says true?
 *
 * Every other check here compares one run with another, and a mistake that is made the same way each
 * time passes them all: Sderot's evenings stood two hours late for weeks, and every Herzliya link led
 * to a page that does not exist. So once a day a few of the published screenings are looked up where
 * their tickets are sold, one by one, the way a visitor who taps the hour would. Film, cinema and
 * minute all have to match.
 *
 * What cannot be looked up is counted apart and never guessed at: Hot and Movieland sell through a
 * system that asks for a session, so theirs are compared with a fresh copy of their own listing.
 */
import { getJson, getText, pool } from "./http";
import { ticketEvents, type TicketEvent } from "./smarticket";
import { localIsoToIso } from "@/lib/tz";
import { normalizeTitle } from "@/lib/text";
import type { AuditNote, Film, Screening, Snapshot, Venue } from "@/lib/types";

const PER_SOURCE = 2;
/** After a miss, this many more from the same source: one odd evening, or all of them? */
const FOLLOW_UP = 5;
const NEAR_DAYS = 10;

type Verdict = { ok: true } | { ok: false; why: string } | { ok: null; why: string };
interface Case { s: Screening; film: Film; venue: Venue; source: string }
const WRONG = (why: string): Verdict => ({ ok: false, why });
const UNKNOWN = (why: string): Verdict => ({ ok: null, why });

/** Do two names speak of one film? Loosely: shops add labels, languages and series names. */
function sameName(film: Film, sold: string[]): boolean {
  const ours = [film.title, film.originalTitle, ...(film.searchNames ?? []), ...film.sources.map((x) => x.title)].filter((t): t is string => !!t).map(normalizeTitle);
  const words = (t: string) => new Set(t.split(/\s+/).filter((w) => w.length > 1));
  return sold.map(normalizeTitle).filter(Boolean).some((b) => ours.some((a) => {
    if (a.includes(b) || b.includes(a)) return true;
    const A = words(a), B = words(b);
    return [...A].filter((w) => B.has(w)).length >= Math.min(A.size, B.size) / 2;
  }));
}

const clock = (iso: string) => iso.slice(0, 16).replace("T", " ");
function compare(c: Case, sold: { names: string[]; startsAt: string; venue?: boolean }): Verdict {
  if (Date.parse(sold.startsAt) !== Date.parse(c.s.startsAt)) return WRONG(`sold for ${clock(sold.startsAt)}`);
  if (sold.venue === false) return WRONG("sold for another cinema");
  if (!sameName(c.film, sold.names)) return WRONG(`sold as "${sold.names[0]}"`);
  return { ok: true };
}

/* ---- the ticket systems ---- */
interface Presentation { dateTime?: string; featureName?: string; featureAdditionalName?: string; locationId?: number; locationName?: string }

/** Lev's branches as its shop numbers them; it calls the one at Dizengoff Center "לב תל אביב". */
const LEV_SHOP: Record<string, number> = {
  "lev-tlv": 1150, "lev-even-yehuda": 1151, "lev-daniel": 1154, "lev-omer": 1155, "lev-smadar": 1158, "lev-raanana": 1161, "lev-ramat-hasharon": 1162,
};

/** Planet, Rav-Hen, Cinema City, Lev, Beit Gabriel and two cinematheques sell through one system. */
async function presentation(c: Case, origin: string, id: string): Promise<Verdict> {
  const { presentation: p } = await getJson<{ presentation?: Presentation | null }>(`${origin}/api/presentations/${id}`);
  if (!p?.dateTime) return WRONG("not on sale");
  const branch = LEV_SHOP[c.venue.id] ?? Number(/^(?:planet|ravhen|cc)-(\d+)$/.exec(c.venue.id)?.[1] ?? NaN);
  const venue = Number.isNaN(branch) || !p.locationId ? undefined : branch === p.locationId;
  return compare(c, { names: [p.featureName ?? "", p.featureAdditionalName ?? ""], startsAt: localIsoToIso(p.dateTime), venue });
}

/** One copy of each listing per audit, however many screenings are looked up in it. */
type Listings = Map<string, Promise<unknown>>;
const once = <T>(all: Listings, key: string, read: () => Promise<T>) => (all.get(key) ?? all.set(key, read()).get(key)!) as Promise<T>;

async function look(c: Case, all: Listings): Promise<Verdict> {
  const url = new URL(c.s.bookingUrl);
  if (c.venue.chain === "hot") {
    const rows = await once(all, "hot", () => getJson<{ MovieName: string; Dates: { EventId: string; TheaterId: number; Date: string }[] }[]>("https://hotcinema.co.il/tickets/theaterevents?theaterid=1"));
    const [event, theater] = [url.searchParams.get("eventId"), url.searchParams.get("theaterId")];
    for (const r of rows) for (const d of r.Dates) if (String(d.EventId) === event && String(d.TheaterId) === theater) return compare(c, { names: [r.MovieName], startsAt: localIsoToIso(d.Date) });
    return WRONG("not listed any more");
  }
  if (c.venue.chain === "movieland") {
    const rows = await once(all, "movieland", () => getJson<{ Name: string; Dates: { Date: string; BookingNativeUrl?: string }[] }[]>("https://movieland.co.il/api/Events"));
    for (const r of rows) for (const d of r.Dates) if (d.BookingNativeUrl === c.s.bookingUrl) return compare(c, { names: [r.Name], startsAt: localIsoToIso(d.Date) });
    return WRONG("not listed any more");
  }
  if (url.host === "www.lev.co.il" && url.searchParams.get("pcode")) return presentation(c, "https://ticket.lev.co.il", url.searchParams.get("pcode")!);
  const order = /^\/order\/(\d+)/.exec(url.pathname)?.[1];
  if (order) return presentation(c, url.origin, order);
  const jerusalem = /^\/he\/event\/(\d+)$/.exec(url.pathname) && url.host === "jer-cin.org.il";
  if (jerusalem) {
    const to = await finalUrl(c.s.bookingUrl);
    const id = /\/order\/(\d+)/.exec(to)?.[1];
    return id ? presentation(c, new URL(to).origin, id) : UNKNOWN("no ticket page yet");
  }
  const tenant = /^([a-z0-9-]+)\.smarticket\.co\.il$/.exec(url.host)?.[1];
  const event = /\/event\/(\d+)/.exec(url.pathname)?.[1] ?? url.searchParams.get("id");
  if (tenant && event) {
    const events = await once(all, tenant, () => ticketEvents(tenant)) as TicketEvent[];
    const e = events.find((x) => String(x.id) === event);
    return e ? compare(c, { names: [e.title], startsAt: e.startsAt }) : WRONG("not on sale");
  }
  return page(c);
}

async function finalUrl(url: string): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  await res.body?.cancel();
  return res.url;
}

/** A page written for people: enough that it is there and names both the film and the hour. */
async function page(c: Case): Promise<Verdict> {
  const text = (await getText(c.s.bookingUrl)).replace(/<(script|style)\b[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ");
  const [h, m] = c.s.startsAt.slice(11, 16).split(":");
  const hour = new RegExp(`(?<!\\d)0?${Number(h)}[:.]${m}(?!\\d)`).test(text);
  const flat = normalizeTitle(text);
  const named = [c.film.title, c.film.originalTitle, ...c.film.sources.map((x) => x.title)].some((t) => t && flat.includes(normalizeTitle(t)));
  if (hour && named) return { ok: true };
  return UNKNOWN(named ? "the page does not give the hour" : hour ? "the page does not name the film" : "the page says neither");
}

async function judge(c: Case, all: Listings): Promise<Verdict> {
  try {
    return await look(c, all);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return /HTTP (404|410)/.test(why) ? WRONG("the link leads nowhere") : UNKNOWN(why.slice(0, 80));
  }
}

/** Looks up a few screenings from every source and says how many were as published. */
export async function audit(snapshot: Snapshot, { perSource = PER_SOURCE, now = Date.now(), random = Math.random } = {}): Promise<AuditNote> {
  const films = new Map(snapshot.films.map((f) => [f.id, f]));
  const venues = new Map(snapshot.venues.map((v) => [v.id, v]));
  const pick = new Map<string, Case[]>();
  for (const s of snapshot.screenings) {
    const film = films.get(s.filmId), venue = venues.get(s.venueId);
    if (!film || !venue || film.isEvent || Date.parse(s.startsAt) < now + 3600_000) continue;
    const source = snapshot.venueSource?.[s.venueId] ?? venue.chain;
    (pick.get(source) ?? pick.set(source, []).get(source)!).push({ s, film, venue, source });
  }
  for (const [k, list] of pick) {
    // the coming days first, since those are the ones somebody is about to leave home for
    const soon = (c: Case) => (Date.parse(c.s.startsAt) < now + NEAR_DAYS * 864e5 ? 0 : 1);
    pick.set(k, list.map((c) => ({ c, r: random() })).sort((a, b) => soon(a.c) - soon(b.c) || a.r - b.r).map((x) => x.c));
  }

  const all: Listings = new Map();
  const note: AuditNote = { at: new Date(now).toISOString(), ok: 0, wrong: [], unchecked: 0, sources: {} };
  const run = async (cases: Case[]) => {
    const verdicts = await pool(cases, 6, (c) => judge(c, all));
    verdicts.forEach((v, i) => {
      if (v.status !== "fulfilled") return; // judge() does not throw
      const c = cases[i], row = (note.sources[c.source] ??= [0, 0, 0]);
      row[v.value.ok === true ? 0 : v.value.ok === false ? 1 : 2]++;
      if (v.value.ok === true) note.ok++;
      else if (v.value.ok === null) note.unchecked++;
      else note.wrong.push(`${c.venue.name}, ${c.film.title}, ${clock(c.s.startsAt)}: ${v.value.why}`);
    });
  };
  await run([...pick.values()].flatMap((l) => l.slice(0, perSource)));
  await run([...pick].filter(([k]) => note.sources[k]?.[1]).flatMap(([, l]) => l.slice(perSource, perSource + FOLLOW_UP)));
  return note;
}
