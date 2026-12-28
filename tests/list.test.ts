/** From the snapshot to what a visitor sees: the hours, the days, the distance. */
import "./setup";
import assert from "node:assert/strict";
import { describe as group, test } from "node:test";
import { buildList, parseQuery, type Query } from "@/lib/query";
import { dmyToIso, localIsoToIso, ymdInIsrael, ymdPlusDays, zonedToIso } from "@/lib/tz";
import type { Film, Screening, Venue } from "@/lib/types";

group("an hour in Israel, wherever the server is", () => {
  test("winter and summer", () => {
    assert.equal(zonedToIso(2026, 12, 28, 20, 30), "2026-12-28T20:30:00+02:00");
    assert.equal(zonedToIso(2026, 7, 1, 20, 30), "2026-07-01T20:30:00+03:00");
  });
  test("the evenings before and after the clock moves", () => {
    assert.equal(localIsoToIso("2026-03-26T22:00:00"), "2026-03-26T22:00:00+02:00");
    assert.equal(localIsoToIso("2026-03-27T22:00:00"), "2026-03-27T22:00:00+03:00");
    assert.equal(dmyToIso("24/10/2026 23:30"), "2026-10-24T23:30:00+03:00");
    assert.equal(dmyToIso("25/10/2026 20:00"), "2026-10-25T20:00:00+02:00");
  });
  test("the date changes at midnight here, not at midnight in London", () => {
    assert.equal(ymdInIsrael(new Date("2026-12-28T22:30:00Z")), "2026-12-29");
    assert.equal(ymdPlusDays(1, new Date("2026-12-31T21:00:00Z")), "2027-01-01");
    assert.equal(ymdPlusDays(1, new Date("2026-03-26T21:30:00Z")), "2026-03-27");
  });
});

const venue = (id: string, lat: number, lng: number): Venue => ({ id, chain: "lev", name: id, city: "x", lat, lng, kind: "arthouse" as Venue["kind"] });
const venues = new Map([venue("near", 32.08, 34.78), venue("far", 32.8, 35)].map((v) => [v.id, v]));
const film = (id: string, over: Partial<Film> = {}): Film => ({ id, title: id, genres: [], genreKeys: [], isKids: false, isIsraeli: false, isEvent: false, sources: [], posterUrl: "p", ...over });
const at = (filmId: string, venueId: string, startsAt: string): Screening => ({ id: `${filmId}${venueId}${startsAt}`, filmId, venueId, startsAt, attrs: [], bookingUrl: "https://x.co" });
const HERE = { lat: 32.0753, lng: 34.7751 };
const NOW = new Date("2026-12-28T20:00:00+02:00");

group("the list", () => {
  const films = new Map([film("a"), film("b", { isKids: true }), film("c", { posterUrl: undefined }), film("d", { isEvent: true }), film("e")].map((f) => [f.id, f]));
  const list = (screenings: Screening[], q: Partial<Query> = {}) => buildList(films, venues, screenings, { ...parseQuery({}), day: "today", from: "now", radius: "15", ...q }, HERE, NOW);
  const tonight = "2026-12-28T21:00:00+02:00";

  test("each film in its own group, and an event in none", () => {
    const r = list(["a", "b", "c", "d"].map((f) => at(f, "near", tonight)));
    assert.deepEqual([r.main, r.kids, r.small].map((g) => g.map((x) => x.film.id)), [["a"], ["b"], ["c"]]);
  });
  test("a film that began is gone after a quarter of an hour", () => {
    const r = list([at("a", "near", "2026-12-28T19:50:00+02:00"), at("e", "near", "2026-12-28T19:40:00+02:00")]);
    assert.deepEqual(r.main.map((x) => x.film.id), ["a"]);
  });
  test("tomorrow is not today, and half past midnight is tomorrow", () => {
    const late = [at("a", "near", "2026-12-29T00:30:00+02:00")];
    assert.equal(list(late).main.length, 0);
    assert.equal(list(late, { day: "tomorrow", from: "all" }).main.length, 1);
  });
  test("the nearest cinema first, and what is out of range by itself", () => {
    const r = list([at("a", "far", tonight), at("a", "near", tonight), at("e", "far", tonight)]);
    assert.deepEqual([r.main.map((x) => x.film.id), r.farther.map((x) => x.film.id), r.widened], [["a"], ["e"], false]);
  });
  test("with nothing in range, the range gives way", () => {
    const r = list([at("e", "far", tonight)], { venues: ["far"] });
    assert.deepEqual([r.main.length, r.widened], [1, true]);
  });
});
