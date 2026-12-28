/** Whether the site is in order, worked out from the history of its runs. Used by the scraper, /status and /api/health. */
import type { AuditNote, History, RunNote, Snapshot } from "./types";

const HOUR = 3600_000;
/** A cinema with this much ahead has a schedule worth following. A hall with a film now and then does not. */
const REGULAR = 5;
/** With this much, an empty schedule is a fault. With less, a small hall may simply be between two programmes. */
const SOLID = 15;
const USUAL_DAYS = 14;
const USUAL_SHARE = 0.75;
/** GitHub starts the hourly run when it can; the longest gap in two months was just over a day. */
export const MAX_DATA_HOURS = 24;

const ahead = (r: RunNote, id: string) => r.venues[id]?.[0] ?? 0;

/** Cinemas that had a full schedule through most of the last two weeks. */
export function usualVenues(h: History, now = Date.now()): string[] {
  const runs = h.runs.filter((r) => now - Date.parse(r.at) < USUAL_DAYS * 24 * HOUR);
  const ids = new Set(runs.flatMap((r) => Object.keys(r.venues)));
  return [...ids].filter((id) => runs.filter((r) => ahead(r, id) >= SOLID).length >= runs.length * USUAL_SHARE);
}

/** What is wrong right now, as short codes. Empty when all is well. */
export function faults(snapshot: Snapshot, now = Date.now()): string[] {
  const out: string[] = [];
  const hours = (now - Date.parse(snapshot.generatedAt)) / HOUR;
  if (!(hours <= MAX_DATA_HOURS)) out.push(`schedule is ${Math.round(hours)} hours old`);
  const events = new Set(snapshot.films.filter((f) => f.isEvent).map((f) => f.id));
  const showing = new Set(snapshot.screenings.filter((s) => Date.parse(s.startsAt) > now && !events.has(s.filmId)).map((s) => s.venueId));
  if (!showing.size) out.push("no screenings");
  const gone = (snapshot.usual ?? []).filter((id) => !showing.has(id));
  if (gone.length) out.push(`missing: ${gone.join(", ")}`);
  return out;
}

export type DayState = "ok" | "carried" | "gone";
export interface Presence {
  id: string;
  /** Of the time since it was first seen with a schedule, the part in which it was on the site (0 to 1). */
  share: number;
  /** The longest it was gone, in hours. */
  longest: number;
  goneNow: boolean;
  /** The worst of each day, by date; a day with no run has the state it was left in. */
  days: Record<string, DayState>;
}
const WORSE: Record<DayState, number> = { ok: 0, carried: 1, gone: 2 };

/**
 * How much of the time each cinema was on the site. A run holds until the next one, so an hour counts
 * as an hour however many runs there were in it. Counted from the first run that had it with a
 * schedule: one added last week was not missing the week before.
 */
export function presence(h: History, dayOf: (t: number) => string, now = Date.now(), days = 30): Presence[] {
  const runs = [...h.runs].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const from = now - days * 24 * HOUR;
  const ids = new Set(runs.flatMap((r) => Object.keys(r.venues)));
  const out: Presence[] = [];
  for (const id of ids) {
    const first = runs.findIndex((r) => ahead(r, id) >= REGULAR);
    if (first < 0) continue;
    const p: Presence = { id, share: 1, longest: 0, goneNow: false, days: {} };
    let total = 0, gone = 0, streak = 0;
    for (let i = first; i < runs.length; i++) {
      const start = Math.max(from, Date.parse(runs[i].at)), end = i + 1 < runs.length ? Date.parse(runs[i + 1].at) : now;
      if (end <= start) continue;
      const state: DayState = !ahead(runs[i], id) ? "gone" : runs[i].carried?.includes(id) ? "carried" : "ok";
      total += end - start;
      streak = state === "gone" ? streak + end - start : 0;
      if (state === "gone") gone += end - start;
      p.longest = Math.max(p.longest, streak / HOUR);
      p.goneNow = state === "gone";
      for (let t = start; ; t = Math.min(t + 6 * HOUR, end)) {
        const day = dayOf(t);
        if (!p.days[day] || WORSE[state] > WORSE[p.days[day]]) p.days[day] = state;
        if (t >= end) break;
      }
    }
    if (total) out.push({ ...p, share: 1 - gone / total });
  }
  return out.sort((a, b) => a.share - b.share || Object.values(b.days).filter((d) => d !== "ok").length - Object.values(a.days).filter((d) => d !== "ok").length);
}

/** Hours since a cinema with a schedule was last missing, or since counting began. */
export function hoursWhole(h: History, now = Date.now()): number {
  const runs = [...h.runs].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (!runs.length) return 0;
  const known = new Set<string>();
  let since = Date.parse(runs[0].at);
  runs.forEach((r, i) => {
    if ([...known].some((id) => !ahead(r, id))) since = i + 1 < runs.length ? Date.parse(runs[i + 1].at) : now;
    for (const id of Object.keys(r.venues)) if (ahead(r, id) >= SOLID) known.add(id);
  });
  return (now - since) / HOUR;
}

/** The daily lookups of the last `days` taken together. */
export function sampled(audits: AuditNote[], now = Date.now(), days = 14): { ok: number; wrong: number; unchecked: number } {
  const sum = { ok: 0, wrong: 0, unchecked: 0 };
  for (const a of audits) {
    if (now - Date.parse(a.at) > days * 24 * HOUR) continue;
    sum.ok += a.ok;
    sum.wrong += a.wrong.length;
    sum.unchecked += a.unchecked;
  }
  return sum;
}
