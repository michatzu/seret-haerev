/** Every source, read from a recording of the real thing (tests/web.ts, npm run fixtures). */
import "./setup";
import assert from "node:assert/strict";
import { describe as group, test } from "node:test";
import { describe, load, replay, type Answer } from "./web";
import { VENUE_BY_ID } from "@/data/venues";
import { buildSnapshot } from "@/scraper/normalize";
import { labelOf, SOURCES } from "@/scraper/sources";
import type { AdapterResult } from "@/lib/types";

const LABELS = SOURCES.map(labelOf);
const source = (label: string) => SOURCES.find((s) => labelOf(s) === label)!;
const page = (title: string): Answer => ({ status: 200, type: "text/html", body: `<!DOCTYPE html><html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>` });

group("a source is read as it was when somebody last checked it", () => {
  for (const label of LABELS) {
    test(label, async () => {
      const tape = load(label);
      const now = describe(await replay(tape, source(label).run));
      const [was, is] = [new Set(tape.expected), new Set(now)];
      const changed = [...tape.expected.filter((l) => !is.has(l)).map((l) => `- ${l}`), ...now.filter((l) => !was.has(l)).map((l) => `+ ${l}`)];
      assert.equal(changed.length, 0, `${changed.length} lines changed:\n${changed.slice(0, 12).join("\n")}\nIf that is right: npm run fixtures -- --accept "${label}"`);
      assert.equal(now.length, tape.expected.length);
    });
  }
});

/**
 * How Lev and two cinematheques went off the site fourteen times: a robot check answers "200 OK" with
 * a page of its own, and a parser that finds no films in it reports a cinema with nothing on.
 */
group("a source that answers nonsense fails, and does not report an empty cinema", () => {
  const NONSENSE: Record<string, (a: Answer | undefined) => Answer | undefined> = {
    "a robot check": () => page("רק רגע, בבקשה..."),
    "an error page": () => ({ ...page("שגיאה"), status: 503 }),
    "nothing at all": () => ({ status: 200, type: "text/html", body: "" }),
    "a refusal": () => ({ status: 403, type: "text/plain", body: "Forbidden" }),
  };
  for (const label of LABELS) {
    if (!load(label).expected.length) continue; // out of season: nothing on is the truth
    for (const [name, answer] of Object.entries(NONSENSE)) {
      test(`${label}: ${name}`, async () => {
        await assert.rejects(replay(load(label), source(label).run, answer));
      });
    }
  }
});

test("everything together makes a snapshot with nothing impossible in it", async () => {
  const results: AdapterResult[] = [];
  for (const label of LABELS) results.push(await replay(load(label), source(label).run));
  const snapshot = buildSnapshot(results, []);
  assert.ok(snapshot.films.length > 400 && snapshot.screenings.length > 5000, `${snapshot.films.length} films, ${snapshot.screenings.length} screenings`);

  const wrong: string[] = [];
  const venues = new Set(snapshot.venues.map((v) => v.id));
  for (const s of snapshot.screenings) {
    // Sderot's came as UTC, which is how its evenings ended up two hours late
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:00\+0[23]:00$/.test(s.startsAt)) wrong.push(`${s.id}: ${s.startsAt} is not an hour in Israel`);
    const hour = Number(s.startsAt.slice(11, 13));
    if (hour >= 3 && hour < 8) wrong.push(`${s.id}: a film at ${s.startsAt}`);
    if (!/^https?:\/\/[^/]+\.[^/]+/.test(s.bookingUrl)) wrong.push(`${s.id}: leads to "${s.bookingUrl}"`);
    if (!venues.has(s.venueId)) wrong.push(`${s.id}: at an unknown cinema ${s.venueId}`);
  }
  for (const v of snapshot.venues) {
    if (!(v.lat > 29.4 && v.lat < 33.4 && v.lng > 34.2 && v.lng < 35.9)) wrong.push(`${v.name} is not in Israel`);
    if (!v.name || !v.city) wrong.push(`${v.id} has no name or no city`);
  }
  for (const f of snapshot.films) if (!f.title.trim()) wrong.push(`${f.id} has no name`);
  assert.deepEqual(wrong.slice(0, 20), []);
  assert.ok([...VENUE_BY_ID.keys()].filter((id) => !venues.has(id)).length === 0, "a cinema in the table that no source fills");
});
