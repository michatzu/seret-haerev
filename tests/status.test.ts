/** What the status page and the monitor say. */
import "./setup";
import assert from "node:assert/strict";
import { describe as group, test } from "node:test";
import { faults, hoursWhole, presence, sampled, usualVenues } from "@/lib/status";
import { ymdInIsrael } from "@/lib/tz";
import type { History, RunNote, Snapshot } from "@/lib/types";

const HOUR = 3600_000, NOW = Date.parse("2026-12-28T18:00:00Z");
const iso = (t: number) => new Date(t).toISOString();
const dayOf = (t: number) => ymdInIsrael(new Date(t));
/** A run every six hours for `n` runs, ending at NOW; `f` says how many screenings each cinema had at run i. */
const history = (n: number, f: (i: number) => Record<string, number>, carried?: (i: number) => string[]): History => ({
  audits: [],
  runs: Array.from({ length: n }, (_, i): RunNote => ({ at: iso(NOW - (n - 1 - i) * 6 * HOUR), by: "github", venues: Object.fromEntries(Object.entries(f(i)).map(([k, v]) => [k, [v, v]])), carried: carried?.(i) })),
});

group("presence", () => {
  test("a cinema gone for a day out of ten", () => {
    const h = history(41, (i) => ({ a: 30, b: i >= 20 && i < 24 ? 0 : 30 }));
    const [b, a] = presence(h, dayOf, NOW);
    assert.deepEqual([a.share, b.id, Math.round(b.share * 100), b.longest, b.goneNow], [1, "b", 90, 24, false]);
    assert.equal(Object.values(b.days).filter((d) => d === "gone").length, 2);
  });
  test("a last schedule is not an absence", () => {
    const [a] = presence(history(9, () => ({ a: 30 }), (i) => (i === 8 ? ["a"] : [])), dayOf, NOW + HOUR);
    assert.equal(a.share, 1);
    assert.equal(a.days["2026-12-28"], "carried");
  });
  test("a cinema added yesterday was not missing the week before, and a hall with a film now and then is not measured", () => {
    const rows = presence(history(40, (i) => ({ a: i < 36 ? 0 : 20, hall: i % 3 ? 0 : 1 })), dayOf, NOW);
    assert.deepEqual(rows.map((r) => [r.id, r.share]), [["a", 1]]);
  });
  test("the time since anything was missing", () => {
    assert.equal(hoursWhole(history(41, (i) => ({ a: 30, b: i === 30 ? 0 : 30 })), NOW), 54);
    assert.equal(hoursWhole(history(41, () => ({ a: 30 })), NOW), 240);
    assert.equal(hoursWhole(history(41, (i) => ({ a: 30, b: i === 40 ? 0 : 30 })), NOW), 0);
  });
});

group("the monitor", () => {
  const film = { id: "f", title: "f", genres: [], genreKeys: [], isKids: false, isIsraeli: false, isEvent: false, sources: [] };
  const snapshot = (venues: string[], age = 1): Snapshot => ({
    generatedAt: iso(NOW - age * HOUR), usual: ["a", "b"], films: [film], venues: [], sources: [],
    screenings: venues.map((v) => ({ id: v, filmId: "f", venueId: v, startsAt: iso(NOW + 5 * HOUR), attrs: [], bookingUrl: "" })),
  });
  test("is quiet when all is well", () => assert.deepEqual(faults(snapshot(["a", "b"]), NOW), []));
  test("names a cinema that is missing", () => assert.deepEqual(faults(snapshot(["a"]), NOW), ["missing: b"]));
  test("says when the schedule is over a day old, or has no date", () => {
    assert.equal(faults(snapshot(["a", "b"], 30), NOW).length, 1);
    assert.equal(faults({ ...snapshot(["a", "b"]), generatedAt: "" }, NOW).length, 1);
  });
  test("expects the cinemas that are practically always there", () => {
    assert.deepEqual(usualVenues(history(40, (i) => ({ a: 30, gone: i < 20 ? 30 : 0, hall: 2 })), NOW), ["a"]);
  });
});

test("the lookups of two weeks, together", () => {
  const audit = (days: number, ok: number, wrong: string[]) => ({ at: iso(NOW - days * 24 * HOUR), ok, wrong, unchecked: 1, sources: {} });
  assert.deepEqual(sampled([audit(20, 1, ["x"]), audit(3, 38, []), audit(1, 37, ["y"])], NOW), { ok: 75, wrong: 1, unchecked: 2 });
});
