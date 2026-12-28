/**
 * What stands between a run and the site.
 *
 * A source can answer and still be wrong: a robot check that arrives as a page with no films, half a
 * week where the whole month used to be, a branch that was renamed. Lev went off the site fourteen
 * times in two months that way, with every source reported as read. So before a run is published it is
 * held against the one before it, by a question that has one right answer: of the screenings already
 * announced and still ahead, how many are still there? Cinemas add screenings all week and rarely
 * take them back, so when most of them are gone it is the reading that failed, far more often than
 * the cinema. The last good schedule is then kept, by the same rules that carry a source that did not
 * answer at all (carry.ts).
 *
 * Nothing is held for good. A cinema that did close, or a chain that did start its month over, says
 * the same thing on every run, and after three days it is believed.
 */
import { MAX_AGE_HOURS } from "./carry";
import { normalizeTitle } from "@/lib/text";
import type { AdapterResult, Film, Screening, Snapshot, SourceReport } from "@/lib/types";

/** A screening about to start drops out of a feed on its own, so only later ones are compared. */
const MARGIN_MS = 2 * 3600_000;
/** A source is held below this share of its known screenings, a single cinema below the lower one. */
const SOURCE_KEEP = 0.5;
const SOURCE_MIN = 10;
const VENUE_KEEP = 0.2;
const VENUE_MIN = 4;
/** A film with this many screenings ahead does not leave every cinema at once. */
const FILM_MIN = 8;
/** Below this share of everything a visitor could see an hour ago, the run is not published at all. */
const SITE_KEEP = 0.6;

export interface Outcome { label: string; r?: AdapterResult; report: SourceReport }

export interface Held {
  /** Cinemas kept on their last schedule though their source was read, by id, and why. */
  venues: Map<string, string>;
}

type Slot = { venueId: string; startsAt: string };
const slot = (s: Slot) => `${s.venueId}|${Date.parse(s.startsAt)}`;
const ahead = <T extends { startsAt: string }>(list: T[], now: number) => list.filter((s) => Date.parse(s.startsAt) > now + MARGIN_MS);

/** How many of `known` are in `found`, two halls at the same minute counting as two. */
function kept(known: Slot[], found: Map<string, number>): number {
  const need = new Map<string, number>();
  for (const s of known) need.set(slot(s), (need.get(slot(s)) ?? 0) + 1);
  let n = 0;
  for (const [k, c] of need) n += Math.min(c, found.get(k) ?? 0);
  return n;
}
function count(list: Slot[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const s of list) m.set(slot(s), (m.get(slot(s)) ?? 0) + 1);
  return m;
}
function by<T>(list: T[], key: (x: T) => string | undefined): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of list) {
    const k = key(x);
    if (k !== undefined) (m.get(k) ?? m.set(k, []).get(k)!).push(x);
  }
  return m;
}

/**
 * Takes out of a run whatever lost most of what was already announced: a whole source, which is then
 * reported as not read, or one of its cinemas. Changes `outcomes`; what it took is carried afterwards.
 */
export function holdBack(outcomes: Outcome[], previous: Snapshot | null, now = Date.now()): Held {
  const held: Held = { venues: new Map() };
  if (!previous?.venueSource) return held;
  const tooOld = (at: string | undefined) => now - Date.parse(at ?? previous.generatedAt) > MAX_AGE_HOURS * 3600_000;
  const found = count(outcomes.flatMap((o) => o.r?.screenings ?? []));
  const known = by(ahead(previous.screenings, now), (s) => previous.venueSource![s.venueId]);
  const names = new Map(previous.venues.map((v) => [v.id, v.name]));

  for (const o of outcomes) {
    const mine = known.get(o.label);
    if (!o.r || !mine) continue;
    const n = kept(mine, found);
    if (mine.length >= SOURCE_MIN && n < mine.length * SOURCE_KEEP && !tooOld(previous.health?.lastOk[o.label])) {
      o.r = undefined;
      o.report = { ...o.report, ok: false, error: `held: only ${n} of the ${mine.length} screenings already announced came back` };
      continue;
    }
    if (o.r.missed) continue; // it says itself what it could not read, and fillGaps() puts that back
    for (const [id, list] of by(mine, (s) => s.venueId)) {
      const k = kept(list, found);
      if (list.length < VENUE_MIN || k >= list.length * VENUE_KEEP || tooOld(previous.carried?.[id])) continue;
      held.venues.set(id, `${names.get(id) ?? id}: ${o.label} was read, but only ${k} of the ${list.length} screenings already announced there came back`);
    }
  }
  for (const o of outcomes) if (o.r) o.r = { ...o.r, screenings: o.r.screenings.filter((s) => !held.venues.has(s.venueId)) };
  return held;
}

const visible = (snapshot: Snapshot) => {
  const shown = new Set(snapshot.films.filter((f) => !f.isEvent).map((f) => f.id));
  return snapshot.screenings.filter((s) => shown.has(s.filmId));
};

/** The same film under whatever id this run gave it. */
function finder(films: Film[]): (f: Film) => Film | undefined {
  const index = new Map<string, Film>();
  const keys = (f: Film) => [`id:${f.id}`, f.tmdbId && `tmdb:${f.tmdbId}`, f.imdbId && `imdb:${f.imdbId}`, ...f.sources.map((s) => `${s.chain}:${s.id}`), `title:${normalizeTitle(f.title)}`].filter((k): k is string => !!k);
  // a film on show answers before an event of the same name
  for (const f of [...films].sort((a, b) => Number(a.isEvent) - Number(b.isEvent))) for (const k of keys(f)) if (!index.has(k)) index.set(k, f);
  return (f) => keys(f).map((k) => index.get(k)).find((x) => x !== undefined);
}

/**
 * The other way to lose a film: its screenings were read, and somewhere between there and the list it
 * was taken for an event, or dropped. Puts back a film that was playing widely and is not shown at all
 * any more, and says so. Only the cinemas read this run count (`read`, by label): the others are the
 * carrying's business. A title no film database knows may well turn out to be an event, so only a film
 * that was identified is defended against that.
 */
export function keepFilms(snapshot: Snapshot, previous: Snapshot | null, read: Set<string>, now = Date.now()): string[] {
  if (!previous?.venueSource) return [];
  const notes: string[] = [];
  const find = finder(snapshot.films);
  const wasRead = (s: Screening) => read.has(previous.venueSource![s.venueId]) && !snapshot.carried?.[s.venueId];
  const byFilm = by(ahead(visible(previous), now).filter(wasRead), (s) => s.filmId);
  const taken = new Map(snapshot.screenings.map((s) => [s.id, s]));
  const shown = count(visible(snapshot));
  const heldFilms: Record<string, string> = {};
  for (const f of previous.films) {
    const list = byFilm.get(f.id);
    if (!list || list.length < FILM_MIN) continue;
    const same = find(f);
    if (same && (!same.isEvent || !f.tmdbId)) continue;
    const since = previous.heldFilms?.[f.id] ?? previous.generatedAt;
    if (now - Date.parse(since) > MAX_AGE_HOURS * 3600_000) continue;
    // the same hours at the same cinemas, now under another film: it was renamed, not lost
    if (kept(list, shown) >= list.length / 2) continue;
    heldFilms[f.id] = since;
    if (same) same.isEvent = false;
    else {
      snapshot.films.push(f);
      const back: Screening[] = list.filter((s) => !taken.has(s.id));
      snapshot.screenings.push(...back);
      for (const s of list) if (taken.has(s.id)) taken.get(s.id)!.filmId = f.id;
      const have = new Set(snapshot.venues.map((v) => v.id));
      const need = new Set(back.map((s) => s.venueId));
      snapshot.venues.push(...previous.venues.filter((v) => need.has(v.id) && !have.has(v.id)));
    }
    notes.push(`"${f.title}" had ${list.length} screenings ahead and this run ${same ? "took it for an event" : "does not have it"}; kept`);
  }
  if (Object.keys(heldFilms).length) {
    snapshot.heldFilms = heldFilms;
    snapshot.screenings.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  }
  return notes;
}

/** Why this run should not reach the site at all, or nothing. The last line, for a fault in our own code. */
export function refuse(snapshot: Snapshot, previous: Snapshot | null, now = Date.now()): string | undefined {
  if (!previous || now - Date.parse(previous.generatedAt) > MAX_AGE_HOURS * 3600_000) return;
  const known = ahead(visible(previous), now);
  const n = kept(known, count(visible(snapshot)));
  if (known.length >= SOURCE_MIN && n < known.length * SITE_KEEP) return `only ${n} of the ${known.length} screenings on the site are in this run`;
}
