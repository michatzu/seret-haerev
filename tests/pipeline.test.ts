/**
 * What reaches the site when something goes wrong: the assembly, the check before publishing, the
 * carrying and the alerts, run as scripts/scrape.ts runs them. Most of these happened.
 */
import "./setup";
import assert from "node:assert/strict";
import { describe as group, test } from "node:test";
import { load, replay, type Answer } from "./web";
import { assemble } from "@/scraper/assemble";
import { keepFilms, refuse, type Outcome } from "@/scraper/gate";
import { checkHealth } from "@/scraper/health";
import { quietVenues, remember } from "@/scraper/history";
import { labelOf, SOURCES } from "@/scraper/sources";
import { VENUES } from "@/data/venues";
import type { AdapterResult, Film, Health, History, Snapshot } from "@/lib/types";

const HOUR = 3600_000;
const LABELS = SOURCES.map(labelOf);
const START = Date.parse("2026-12-28T18:00:00Z");
const iso = (t: number) => new Date(t).toISOString();

const ok = (label: string, r: AdapterResult): Outcome => ({ label, r, report: { chain: label, ok: true, films: r.films.length, screenings: r.screenings.length, ms: 1 } });
const failed = (label: string, error = "HTTP 503"): Outcome => ({ label, report: { chain: label, ok: false, films: 0, screenings: 0, ms: 1, error } });

/** A Lev with `n` screenings at each of two branches, one every five hours from `from`. */
function lev(n: number, from = START + 3 * HOUR, venues = ["lev-tlv", "lev-raanana"]): AdapterResult {
  return {
    chain: "lev",
    venues: VENUES.filter((v) => v.chain === "lev"),
    films: [{ chain: "lev", sourceId: "rocky", title: "אני רוקי" }],
    screenings: venues.flatMap((venueId) => Array.from({ length: n }, (_, i) => ({
      chain: "lev" as const, sourceId: `${venueId}-${(from + i * 5 * HOUR) / HOUR}`, sourceFilmId: "rocky", venueId, startsAt: iso(from + i * 5 * HOUR), attrs: [], bookingUrl: "https://www.lev.co.il/order/?pcode=1",
    }))),
  };
}

/** One run after another, each with the last as its past, the way the site lives. */
function run(outcomes: Outcome[], previous: Snapshot | null, now: number, canAlert = true) {
  const a = assemble(outcomes, previous, { now });
  const health: Health = checkHealth({ fresh: a.snapshot, previous, labels: LABELS, reports: a.reports, warnings: a.warnings, held: a.held.venues, canAlert, now });
  a.snapshot.health = health;
  return { ...a, health };
}
const at = (s: Snapshot, venueId: string) => s.screenings.filter((x) => x.venueId === venueId).length;

group("a source that fails", () => {
  test("keeps its cinemas on the site, and nobody is written to over one miss", () => {
    const a = run([ok("lev", lev(30))], null, START);
    const b = run([failed("lev")], a.snapshot, START + 7 * HOUR);
    assert.ok(at(b.snapshot, "lev-tlv") >= 28);
    assert.equal(b.snapshot.carried?.["lev-tlv"], a.snapshot.generatedAt);
    assert.deepEqual(b.health.alerts, []);
  });
  test("is reported after half a day, once, and again a day later", () => {
    const a = run([ok("lev", lev(60))], null, START);
    const b = run([failed("lev")], a.snapshot, START + 13 * HOUR);
    assert.equal(b.health.alerts.length, 1);
    const c = run([failed("lev")], b.snapshot, START + 20 * HOUR);
    assert.deepEqual([c.health.problems.length, c.health.alerts.length], [1, 0]);
    const d = run([failed("lev")], c.snapshot, START + 38 * HOUR);
    assert.equal(d.health.alerts.length, 1);
  });
  test("is kept for three days from when it was last read, and no longer", () => {
    let s = run([ok("lev", lev(60))], null, START).snapshot;
    for (let h = 7; h <= 70; h += 7) {
      s = run([failed("lev")], s, START + h * HOUR).snapshot;
      assert.ok(at(s, "lev-tlv") > 0, `gone after ${h} hours`);
    }
    s = run([failed("lev")], s, START + 77 * HOUR).snapshot;
    assert.equal(at(s, "lev-tlv"), 0);
  });
});

group("a source that answers with less than it had", () => {
  test("nothing at all: the last schedule stays", () => {
    const a = run([ok("lev", lev(30))], null, START);
    const b = run([ok("lev", lev(0))], a.snapshot, START + 7 * HOUR);
    assert.ok(at(b.snapshot, "lev-tlv") >= 28 && at(b.snapshot, "lev-raanana") >= 28);
    assert.equal(b.reports.find((r) => r.chain === "lev")?.ok, false);
  });
  test("one branch missing: that branch stays, the other is read", () => {
    const a = run([ok("lev", lev(30))], null, START);
    const b = run([ok("lev", lev(40, START + 13 * HOUR, ["lev-raanana"]))], a.snapshot, START + 7 * HOUR);
    assert.ok(at(b.snapshot, "lev-tlv") >= 28);
    assert.equal(at(b.snapshot, "lev-raanana"), 40);
    assert.ok(b.snapshot.carried?.["lev-tlv"] && !b.snapshot.carried["lev-raanana"]);
  });
  test("every hour moved, as a clock mistake would: the last schedule stays", () => {
    const a = run([ok("lev", lev(30))], null, START);
    const b = run([ok("lev", lev(30, START + 5 * HOUR))], a.snapshot, START + HOUR);
    assert.ok(b.snapshot.screenings.every((s) => a.snapshot.screenings.some((x) => x.id === s.id)));
  });
  test("a cinema that really closed is believed after three days", () => {
    let s = run([ok("lev", lev(60))], null, START).snapshot;
    for (let h = 7; h <= 77; h += 7) s = run([ok("lev", lev(60, START + 3 * HOUR, ["lev-raanana"]))], s, START + h * HOUR).snapshot;
    assert.equal(at(s, "lev-tlv"), 0);
    assert.ok(at(s, "lev-raanana") > 0);
  });
  test("an ordinary week, with some screenings gone and some new, passes as it is", () => {
    const a = run([ok("lev", lev(30))], null, START);
    const next = lev(45);
    next.screenings = next.screenings.filter((_, i) => i % 5 !== 0);
    const b = run([ok("lev", next)], a.snapshot, START + HOUR);
    assert.equal(b.snapshot.screenings.length, next.screenings.length);
    assert.equal(b.held.venues.size, 0);
  });
  test("a change made on purpose goes through when told to", () => {
    const a = run([ok("lev", lev(30))], null, START);
    const b = assemble([ok("lev", lev(3))], a.snapshot, { accept: true, now: START + HOUR });
    assert.equal(b.snapshot.screenings.length, 6);
  });
});

/** The real sources, with every third request refused: what was known before is still there after. */
group("a source read only in part loses nothing", () => {
  for (const label of ["planet", "lev", "jerusalem cinematheque", "tel aviv cinematheque", "smarticket"]) {
    test(label, async () => {
      const tape = load(label), source = SOURCES.find((s) => labelOf(s) === label)!, now = Date.parse(tape.at);
      const whole = assemble([ok(label, await replay(tape, source.run))], null, { now }).snapshot;
      const refused: Answer = { status: 403, type: "text/plain", body: "" };
      const part = await replay(tape, source.run, (a, _url, n) => (n > 0 && n % 3 === 0 ? refused : a));
      assert.ok(part.missed && part.screenings.length < whole.screenings.length, "the test itself missed nothing");
      const after = assemble([ok(label, part)], whole, { now: now + HOUR }).snapshot;
      const have = new Set(after.screenings.map((s) => s.id));
      const lost = whole.screenings.filter((s) => Date.parse(s.startsAt) > now + 3 * HOUR && !have.has(s.id));
      assert.deepEqual(lost.map((s) => s.id).slice(0, 5), []);
      assert.equal(new Set(after.screenings.map((s) => s.id)).size, after.screenings.length, "a screening appears twice");
    });
  }
});

group("between the reading and the list", () => {
  const film = (id: string, over: Partial<Film> = {}): Film => ({ id, title: id, genres: [], genreKeys: [], isKids: false, isIsraeli: false, isEvent: false, sources: [{ chain: "lev", id, title: id }], tmdbId: id.charCodeAt(0), ...over });
  const snapshot = (films: Film[], per: number, hour = 0): Snapshot => ({
    generatedAt: iso(START), films, sources: [], venues: VENUES.filter((v) => v.id === "lev-tlv"), venueSource: { "lev-tlv": "lev" },
    screenings: films.flatMap((f) => Array.from({ length: per }, (_, i) => ({ id: `${f.id}-${i}`, filmId: f.id, venueId: "lev-tlv", startsAt: iso(START + (5 + hour + i * 7) * HOUR + f.id.charCodeAt(0) * 60_000), attrs: [], bookingUrl: "https://x.co" }))),
  });
  const read = new Set(["lev"]);
  test("a film taken for an event is put back", () => {
    const now = snapshot([film("a", { isEvent: true }), film("b")], 12);
    assert.equal(keepFilms(now, snapshot([film("a"), film("b")], 12), read, START).length, 1);
    assert.equal(now.films.find((f) => f.id === "a")?.isEvent, false);
  });
  test("a film that fell out is put back, with its screenings", () => {
    const now = snapshot([film("b")], 12);
    keepFilms(now, snapshot([film("a"), film("b")], 12), read, START);
    assert.equal(now.screenings.filter((s) => s.filmId === "a").length, 12);
  });
  test("a film that was only renamed is left alone", () => {
    const before = snapshot([film("a", { title: "הבריחה הגדולה" })], 12);
    const now = snapshot([film("z", { title: "ג'ומנג'י" })], 12);
    now.screenings = before.screenings.map((x) => ({ ...x, id: `z-${x.id}`, filmId: "z" }));
    assert.deepEqual(keepFilms(now, before, read, START), []);
  });
  test("a run that lost most of the site is not published", () => {
    const before = snapshot(["a", "b", "c", "d"].map((x) => film(x)), 20);
    assert.ok(refuse(snapshot([film("a")], 20), before, START));
    assert.equal(refuse(snapshot(["a", "b", "c", "d"].map((x) => film(x)), 19), before, START), undefined);
  });
});

test("a small hall that is gone is written down as gone, and a festival's is not followed", () => {
  const film: Film = { id: "f", title: "f", genres: [], genreKeys: [], isKids: false, isIsraeli: false, isEvent: false, sources: [] };
  const day = (t: number, ids: string[]): Snapshot => ({
    generatedAt: iso(t), films: [film], sources: [], venues: ids.map((id) => ({ ...VENUES[0], id })),
    screenings: ids.map((venueId) => ({ id: venueId, filmId: "f", venueId, startsAt: iso(t + 20 * HOUR), attrs: [], bookingUrl: "" })),
  });
  let h = remember({ runs: [], audits: [] }, day(START, ["bg-beit-gabriel", "fest-haifa-35", "pop-bar"]), "mac", undefined, START);
  h = remember(h, day(START + HOUR, []), "github", undefined, START + HOUR);
  assert.deepEqual(h.runs.map((r) => r.venues["bg-beit-gabriel"]), [[1, 1], [0, 0]]);
  assert.ok(!("fest-haifa-35" in h.runs[0].venues) && !("pop-bar" in h.runs[0].venues));
});

test("a cinema whose next week never comes is noticed", () => {
  let h: History = { runs: [], audits: [] };
  const film: Film = { id: "f", title: "f", genres: [], genreKeys: [], isKids: false, isIsraeli: false, isEvent: false, sources: [] };
  const day = (t: number, venues: string[]): Snapshot => ({
    generatedAt: iso(t), venues: [], films: [film], sources: [],
    screenings: venues.map((venueId) => ({ id: venueId, filmId: "f", venueId, startsAt: iso(t + 20 * HOUR), attrs: [], bookingUrl: "" })),
  });
  for (let i = 0; i < 30; i++) h = remember(h, day(START + i * 8 * HOUR, ["lev-tlv", "lev-smadar"]), "github", undefined, START + i * 8 * HOUR);
  assert.deepEqual(quietVenues(h, START + 29 * 8 * HOUR), []);
  h = remember(h, day(START + 240 * HOUR, ["lev-tlv"]), "github", undefined, START + 240 * HOUR);
  assert.deepEqual(quietVenues(h, START + 240 * HOUR), ["lev-smadar"]);
});
