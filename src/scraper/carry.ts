/**
 * A source that fails must not empty its cinemas off the site.
 *
 * Movieland and Jaffa Cinema answer a home connection and refuse any data centre, so the hourly
 * refresh on GitHub cannot reach them at all. That is a choice their operators made and this project
 * does not try to defeat it; what it does instead is refuse to publish a snapshot that quietly drops
 * those cinemas, by carrying their previous schedule forward.
 *
 * Any other source is carried for three days at most. It was one, until Hot changed its feed and was
 * off for fifty hours, and Lev's wall stood for thirty-nine: a day is not enough for a person to
 * notice and mend it, and a schedule nobody has re-read in a week is a broken promise. A cinema shown
 * by an old schedule says so on the site ("הלוח עודכן ב..."). The two that only a home machine can read
 * are kept for a week, because that machine is sometimes off. Their schedules are published a week at a time, and only screenings still ahead are carried,
 * so an old one fades rather than lingers.
 *
 * The time is counted from when the schedule was last actually read, which the snapshot keeps per
 * venue in `carried`. Counting from the previous snapshot instead let every hourly run restart the
 * clock, and a chain whose feed had moved was carried for weeks, shrinking to a few leftovers.
 */
import { normalizeTitle } from "@/lib/text";
import type { Film, Screening, Snapshot, Venue } from "@/lib/types";

export const MAX_AGE_HOURS = 72;
/** Sources read only from a home machine (see scripts/refresh-local.sh), by the scraper's label. */
const HOME_ONLY: Record<string, number> = { movieland: 7 * 24, "jaffa cinema": 7 * 24 };
const LONGEST = Math.max(MAX_AGE_HOURS, ...Object.values(HOME_ONLY));

export interface CarryResult { venues: number; screenings: number; from?: string }

/**
 * The sources that were not read this run (failed, held back, or left out of a partial run), by label
 * and by chain, and the single cinemas that were held back though their source was read (gate.ts).
 */
export interface Unread { labels: Set<string>; chains: Set<string>; venues?: Set<string> }

/** Puts screenings of an earlier snapshot into this one, with their films and cinemas. Returns how many cinemas it added. */
function bringBack(fresh: Snapshot, previous: Snapshot, keep: Screening[]): number {
  const haveFilm = new Map(fresh.films.map((f) => [f.id, f]));
  const needed = new Set(keep.map((s) => s.filmId));
  // An id is made from the name, and a name can pass to another film between two runs: "הבריחה הגדולה"
  // was the new Jumanji until a cinematheque said its own is The Great Escaper of 2023. The film
  // that is carried keeps to itself then, and TMDB joins it to its other cinemas further on.
  const renamed = new Map<string, string>();
  for (const f of previous.films) {
    if (!needed.has(f.id)) continue;
    const now = haveFilm.get(f.id);
    if (!now) fresh.films.push(f);
    else if (f.year && now.year && Math.abs(f.year - now.year) > 1) {
      const id = `${f.id}c`;
      renamed.set(f.id, id);
      const title = f.sources.find((s) => normalizeTitle(s.title) !== normalizeTitle(now.title))?.title ?? f.title;
      if (!haveFilm.has(id)) fresh.films.push({ ...f, id, title });
    }
  }
  const haveVenue = new Set(fresh.venues.map((v) => v.id));
  const at = new Set(keep.map((s) => s.venueId));
  const added = previous.venues.filter((v) => at.has(v.id) && !haveVenue.has(v.id));
  fresh.venues.push(...added);
  fresh.screenings.push(...keep.map((s) => (renamed.has(s.filmId) ? { ...s, filmId: renamed.get(s.filmId)! } : s)));
  fresh.screenings.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  return added.length;
}

export function carryForward(fresh: Snapshot, previous: Snapshot | null, unread: Unread, now = Date.now()): CarryResult {
  if (!previous?.generatedAt) return { venues: 0, screenings: 0 };
  const hoursSince = (iso: string) => (now - Date.parse(iso)) / 3_600_000;
  const ageHours = hoursSince(previous.generatedAt);
  if (!Number.isFinite(ageHours) || ageHours > LONGEST || ageHours < 0) return { venues: 0, screenings: 0 };

  /** When this venue's schedule was last read from its source, not merely republished. */
  const readAt = (id: string) => previous.carried?.[id] ?? previous.generatedAt;
  // A snapshot from before sources were recorded can only be judged by chain, which is coarse for
  // the several adapters that share "other"; it is a one-run fallback.
  const sourceUnread = (v: Venue) => {
    if (unread.venues?.has(v.id)) return true;
    const label = previous.venueSource?.[v.id];
    return label ? unread.labels.has(label) : unread.chains.has(v.chain);
  };
  const maxAge = (v: Venue) => HOME_ONLY[previous.venueSource?.[v.id] ?? v.chain] ?? MAX_AGE_HOURS;
  const liveVenues = new Set(fresh.screenings.map((s) => s.venueId));
  const missing = previous.venues.filter((v) => !liveVenues.has(v.id) && sourceUnread(v) && hoursSince(readAt(v.id)) <= maxAge(v));
  if (!missing.length) return { venues: 0, screenings: 0, from: previous.generatedAt };

  const missingIds = new Set(missing.map((v) => v.id));
  const keep = previous.screenings.filter((s) => missingIds.has(s.venueId) && Date.parse(s.startsAt) > now);
  if (!keep.length) return { venues: 0, screenings: 0, from: previous.generatedAt };

  const addedVenues = bringBack(fresh, previous, keep);
  const carried = { ...fresh.carried };
  const venueSource = { ...fresh.venueSource };
  for (const id of new Set(keep.map((s) => s.venueId))) {
    carried[id] = readAt(id);
    const label = previous.venueSource?.[id];
    if (label) venueSource[id] = label;
  }
  fresh.carried = carried;
  fresh.venueSource = venueSource;
  const oldest = Object.values(carried).sort()[0];

  return { venues: addedVenues || missing.length, screenings: keep.length, from: oldest ?? previous.generatedAt };
}

/**
 * The other half of the same promise: a source read only in part (`labels`) says nothing about the
 * part it missed. Every screening it announced before and did not repeat now stays, on the site and at
 * its hour, until the source is next read in full or for three days. Returns how many were kept.
 */
export function fillGaps(fresh: Snapshot, previous: Snapshot | null, labels: Iterable<string>, now = Date.now()): number {
  if (!previous?.venueSource) return 0;
  const since = Object.fromEntries([...labels].map((l) => [l, previous.partial?.[l] ?? previous.health?.lastOk[l] ?? previous.generatedAt]));
  if (!Object.keys(since).length) return 0;
  fresh.partial = since;
  const within = (l: string | undefined) => l !== undefined && l in since && now - Date.parse(since[l]) <= MAX_AGE_HOURS * 3600_000;
  const slot = (s: Screening) => `${s.venueId}|${Date.parse(s.startsAt)}`;
  const have = new Set(fresh.screenings.flatMap((s) => [s.id, slot(s)]));
  const keep = previous.screenings.filter((s) => within(previous.venueSource![s.venueId]) && Date.parse(s.startsAt) > now && !have.has(s.id) && !have.has(slot(s)));
  if (!keep.length) return 0;
  bringBack(fresh, previous, keep);
  for (const s of keep) (fresh.venueSource ??= {})[s.venueId] ??= previous.venueSource[s.venueId];
  return keep.length;
}

/** Types re-exported so the script can read a snapshot without importing three modules. */
export type { Film, Screening, Snapshot, Venue };
