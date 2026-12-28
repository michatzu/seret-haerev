/**
 * Which film a cinema means. A wrong poster is worse than none, and every case here was once a wrong
 * one on the site. The database below stands in for TMDB: it answers loosely, as TMDB does.
 */
import "./setup";
import assert from "node:assert/strict";
import { after, before, describe as group, test } from "node:test";
import { samePeople } from "@/scraper/names";
import { enrichFilms } from "@/scraper/tmdb";
import type { Film } from "@/lib/types";

interface Entry { id: number; he: string; en: string; year: number; runtime: number; director: string; votes: number; popularity: number }
const DB: Entry[] = [
  { id: 1, he: "צעקה", en: "Scream", year: 1996, runtime: 112, director: "ווס קרייבן", votes: 7000, popularity: 20 },
  { id: 2, he: "צעקה", en: "Scream", year: 2022, runtime: 114, director: "מאט בטינלי-אולפין", votes: 3000, popularity: 25 },
  { id: 3, he: "צעקה 7", en: "Scream 7", year: 2026, runtime: 114, director: "קווין ויליאמסון", votes: 500, popularity: 300 },
  { id: 4, he: "בושה", en: "Shame", year: 2011, runtime: 101, director: "Steve McQueen", votes: 5000, popularity: 30 },
  { id: 5, he: "בושה", en: "Skammen", year: 1968, runtime: 103, director: "Ingmar Bergman", votes: 300, popularity: 5 },
  { id: 6, he: "המשחק", en: "The Game", year: 1997, runtime: 129, director: "David Fincher", votes: 6000, popularity: 25 },
  { id: 7, he: "הנוקמים: סוף המשחק", en: "Avengers: Endgame", year: 2019, runtime: 181, director: "Anthony Russo", votes: 25000, popularity: 200 },
  { id: 8, he: "טרול 2", en: "Troll 2", year: 2025, runtime: 105, director: "Roar Uthaug", votes: 400, popularity: 90 },
  { id: 9, he: "טרול 2", en: "Troll 2", year: 1990, runtime: 95, director: "Claudio Fragasso", votes: 700, popularity: 8 },
  { id: 10, he: "מלהולנד דרייב", en: "Mulholland Drive", year: 2001, runtime: 147, director: "David Lynch", votes: 6000, popularity: 30 },
  { id: 11, he: "עלי", en: "Ali", year: 2001, runtime: 157, director: "Michael Mann", votes: 2000, popularity: 20 },
];

/** Any word in common will do for a search, the way TMDB's own answers. */
function answer(url: URL): unknown {
  const he = url.searchParams.get("language") === "he-IL";
  const row = (e: Entry) => ({ id: e.id, title: he ? e.he : e.en, original_title: e.en, release_date: `${e.year}-05-01`, vote_count: e.votes, popularity: e.popularity });
  if (url.pathname.endsWith("/search/movie")) {
    const words = url.searchParams.get("query")!.toLowerCase().split(/[\s:]+/);
    const year = Number(url.searchParams.get("primary_release_year")) || undefined;
    return { results: DB.filter((e) => (!year || e.year === year) && words.some((w) => `${e.he} ${e.en}`.toLowerCase().includes(w))).map(row) };
  }
  const id = Number(/\/movie\/(\d+)/.exec(url.pathname)?.[1]);
  if (url.pathname.endsWith("/alternative_titles")) return { titles: [] };
  const e = DB.find((x) => x.id === id)!;
  return { ...row(e), runtime: e.runtime, overview: "תקציר", poster_path: `/${id}.jpg`, original_language: "en", credits: { crew: [{ job: "Director", name: e.director }], cast: [] } };
}

let n = 0;
async function match(over: Partial<Film>, source = "planet-1"): Promise<number | undefined> {
  const film: Film = { id: `t${n++}`, title: "", genres: [], genreKeys: [], isKids: false, isIsraeli: false, isEvent: false, sources: [], ...over };
  film.sources = [{ chain: "planet", id: source, title: film.title }];
  await enrichFilms([film]);
  assert.equal(film.posterUrl?.match(/\/(\d+)\.jpg$/)?.[1], film.tmdbId?.toString(), "a poster of another film");
  return film.tmdbId;
}

group("the film a cinema means", () => {
  const real = globalThis.fetch, key = process.env.TMDB_API_KEY;
  before(() => {
    process.env.TMDB_API_KEY = "test";
    globalThis.fetch = async (input) => new Response(JSON.stringify(answer(new URL(String(input)))));
  });
  after(() => {
    globalThis.fetch = real;
    if (key === undefined) delete process.env.TMDB_API_KEY;
    else process.env.TMDB_API_KEY = key;
  });

  test("the Scream of 1996, and not the new one", async () => assert.equal(await match({ title: "צעקה", year: 1996 }), 1));
  test("Bergman's Shame, and not McQueen's", async () => assert.equal(await match({ title: "בושה", director: "אינגמר ברגמן" }), 5));
  test("McQueen's, when it is his", async () => assert.equal(await match({ title: "בושה", director: "סטיב מקווין" }), 4));
  test("another film named The Game, by its length", async () => assert.equal(await match({ title: "המשחק", runtime: 92 }), undefined));
  test("Fincher's own", async () => assert.equal(await match({ title: "המשחק", runtime: 128 }), 6));
  test("a cult night shows the Troll 2 of 1990", async () => assert.equal(await match({ title: "Troll 2", synopsis: "The cult classic, on the big screen" }, "stlv-1"), 9));
  test("a one-word name is not a part of a longer one", async () => assert.equal(await match({ title: "דרייב" }), undefined));
  test("a name without its subtitle is not another film", async () => assert.equal(await match({ title: "עלי: פחד אוכל את הנשמה" }), undefined));
  test("a film nobody knows stays without a poster", async () => assert.equal(await match({ title: "סרט גמר של בוגרי החוג" }), undefined));
});

group("one person, written in two languages", () => {
  const same: [string, string][] = [["אינגמר ברגמן", "Ingmar Bergman"], ["אלן רנה", "Alain Resnais"], ["סטיב מקווין", "Steve McQueen"], ["נדב לפיד", "Nadav Lapid"], ["דייויד לינץ'", "David Lynch"]];
  const other: [string, string][] = [["אינגמר ברגמן", "Steve McQueen"], ["דייויד לינץ'", "David Fincher"], ["מייקל מאן", "Rainer Werner Fassbinder"]];
  for (const [a, b] of same) test(`${b} is ${a}`, () => assert.equal(samePeople(a, b), true));
  for (const [a, b] of other) test(`${b} is not ${a}`, () => assert.equal(samePeople(a, b), false));
  test("nobody named is no answer", () => assert.equal(samePeople(undefined, "David Lynch"), undefined));
});
