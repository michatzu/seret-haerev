/**
 * From what the sources answered to one schedule, before anybody is asked about the films in it: what a
 * source lost is held back, two sources listing one night are made one, and whatever was not read keeps
 * its place from the snapshot before.
 */
import { carryForward, fillGaps } from "./carry";
import { holdBack, type Held, type Outcome } from "./gate";
import { buildSnapshot } from "./normalize";
import { labelOf, SOURCES } from "./sources";
import type { AdapterResult, RawScreening, Snapshot, SourceReport } from "@/lib/types";

export interface Assembled {
  snapshot: Snapshot;
  held: Held;
  /** Labels of the sources whose answer is in the snapshot. */
  read: Set<string>;
  reports: SourceReport[];
  warnings: Record<string, string[]>;
  log: string[];
}

export function assemble(outcomes: Outcome[], previous: Snapshot | null, { accept = false, now = Date.now() } = {}): Assembled {
  const log: string[] = [];
  const held: Held = accept ? { venues: new Map() } : holdBack(outcomes, previous, now);
  const reports = outcomes.map((o) => o.report);

  // In the order of SOURCES, so that of two sources listing one night, the earlier keeps it.
  const results: AdapterResult[] = [];
  const venueSource: Record<string, string> = {};
  const warnings: Record<string, string[]> = {};
  const partial = new Map<string, string>();
  const slot = (s: RawScreening) => `${s.venueId}|${s.startsAt}`;
  const taken = new Set<string>();
  for (const { label, r } of outcomes) {
    if (!r) continue;
    const screenings = r.screenings.filter((s) => !taken.has(slot(s)));
    for (const s of screenings) taken.add(slot(s));
    results.push({ ...r, screenings });
    // a venue is the source's that lists screenings there, not merely the place
    for (const v of r.venues) venueSource[v.id] ??= label;
    for (const s of screenings) venueSource[s.venueId] = label;
    if (r.warnings?.length) warnings[label] = r.warnings;
    if (r.missed) partial.set(label, r.missed);
  }
  const snapshot = buildSnapshot(results, reports.sort((a, b) => a.chain.localeCompare(b.chain)));
  snapshot.generatedAt = new Date(now).toISOString();
  snapshot.venueSource = venueSource;

  // only a source that was not read this run is carried: it failed, was held, or a partial run left it out
  const read = new Set<string>(reports.filter((r) => r.ok).map((r) => r.chain));
  const unread = SOURCES.filter((t) => !read.has(labelOf(t)));
  const carried = carryForward(snapshot, previous, { labels: new Set(unread.map(labelOf)), chains: new Set(unread.map((t) => t.chain)), venues: new Set(held.venues.keys()) }, now);
  if (carried.screenings) log.push(`carried: ${carried.screenings} screenings at ${carried.venues} venues whose source failed, from ${carried.from}`);
  for (const why of held.venues.values()) log.push(`held: ${why}`);

  const filled = accept ? 0 : fillGaps(snapshot, previous, partial.keys(), now);
  for (const [label, missed] of partial) log.push(`partial: ${label}: ${missed}`);
  if (filled) log.push(`partial: ${filled} screenings those sources did not repeat were kept`);
  return { snapshot, held, read, reports, warnings, log };
}
