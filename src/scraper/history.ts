/**
 * What the site looked like after every run of the last five weeks.
 *
 * The snapshot knows only the run before it, and some faults are only visible from further away: a
 * cinema whose next week never comes empties a day at a time, and no two runs differ by much. This is
 * also what the status page (/status) is drawn from. Kept in data/history.json beside the snapshot.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { VENUES } from "@/data/venues";
import type { AuditNote, History, RunNote, Snapshot } from "@/lib/types";

const FILE = path.join(process.cwd(), "data", "history.json");
const KEEP_DAYS = 35;
const HOUR = 3600_000;
const NEAR_HOURS = 72;
const AUDIT_EVERY_HOURS = 20;

export async function loadHistory(): Promise<History> {
  try {
    const h = JSON.parse(await readFile(FILE, "utf8")) as Partial<History>;
    return { runs: h.runs ?? [], audits: h.audits ?? [] };
  } catch {
    return { runs: [], audits: [] };
  }
}

export async function saveHistory(h: History): Promise<void> {
  await writeFile(FILE, JSON.stringify(h));
}

/** Writes this run down, and forgets what is older than five weeks. */
export function remember(h: History, snapshot: Snapshot, by: RunNote["by"], audited?: AuditNote, now = Date.now()): History {
  const films = new Set(snapshot.films.filter((f) => !f.isEvent).map((f) => f.id));
  const venues: RunNote["venues"] = Object.fromEntries(VENUES.map((v) => [v.id, [0, 0]]));
  for (const s of snapshot.screenings) {
    const row = venues[s.venueId], wait = Date.parse(s.startsAt) - now;
    if (!row || wait <= 0 || !films.has(s.filmId)) continue;
    row[0]++;
    if (wait <= NEAR_HOURS * HOUR) row[1]++;
  }
  const carried = Object.keys(snapshot.carried ?? {});
  const recent = (x: { at: string }) => now - Date.parse(x.at) < KEEP_DAYS * 24 * HOUR;
  return {
    runs: [...h.runs.filter(recent), { at: snapshot.generatedAt, by, venues, ...(carried.length ? { carried } : {}) }],
    audits: [...h.audits.filter(recent), ...(audited ? [audited] : [])],
  };
}

export function auditDue(h: History, now = Date.now()): boolean {
  const last = h.audits.at(-1);
  return !last || now - Date.parse(last.at) >= AUDIT_EVERY_HOURS * HOUR;
}

/** Two weeks of runs in which a cinema nearly always had something on in the coming days. */
const QUIET_DAYS = 14;
const QUIET_MIN_RUNS = 20;
const QUIET_USUAL = 0.9;

/**
 * Cinemas with nothing on in the next three days that practically always have something. Their
 * schedule was read, and is right as far as it goes; it is the rest of it that did not arrive.
 */
export function quietVenues(h: History, now = Date.now()): string[] {
  const last = h.runs.at(-1);
  const before = h.runs.slice(0, -1).filter((r) => now - Date.parse(r.at) < QUIET_DAYS * 24 * HOUR);
  if (!last || before.length < QUIET_MIN_RUNS) return [];
  return Object.keys(last.venues).filter((id) =>
    last.venues[id][1] === 0 && before.filter((r) => (r.venues[id]?.[1] ?? 0) > 0).length >= before.length * QUIET_USUAL);
}
