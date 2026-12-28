/**
 * The recordings the tests run on (tests/fixtures).
 *   npm run fixtures -- lev "tel aviv cinematheque"    record these sources again, from the web
 *   npm run fixtures -- --all                          record every source again
 *   npm run fixtures -- --accept lev                   keep the recording, accept what the code now makes of it
 * Both print what changed. Read it: a line here is a line on the site.
 */
import { describe, has, load, record, replay, save, trim, type Tape } from "../tests/web";
import "../tests/setup";
import { labelOf, SOURCES } from "@/scraper/sources";

const diff = (a: string[], b: string[]) => {
  const [A, B] = [new Set(a), new Set(b)];
  return [...a.filter((x) => !B.has(x)).map((x) => `- ${x}`), ...b.filter((x) => !A.has(x)).map((x) => `+ ${x}`)];
};

async function main() {
  const args = process.argv.slice(2);
  const accept = args.includes("--accept");
  const names = args.filter((a) => !a.startsWith("--"));
  const chosen = SOURCES.filter((s) => args.includes("--all") || names.includes(labelOf(s)));
  if (!chosen.length) throw new Error(`which source? ${SOURCES.map(labelOf).join(", ")}`);
  for (const s of chosen) {
    const label = labelOf(s);
    const old = has(label) ? load(label) : undefined;
    let tape: Tape;
    if (accept) {
      if (!old) throw new Error(`${label}: nothing recorded yet`);
      tape = old;
    } else {
      const live = await record(s.run);
      tape = live.tape;
      for (const a of Object.values(tape.answers)) a.body = trim(a.body);
    }
    // what is kept is what the recording says, not what the web said: they can differ by what was trimmed
    tape.expected = describe(await replay(tape, s.run));
    save(label, tape);
    const changed = old ? diff(old.expected, tape.expected) : [];
    console.log(`${label}: ${tape.expected.length} lines from ${Object.keys(tape.answers).length} answers${old ? `, ${changed.length} changed` : ""}`);
    if (accept) for (const c of changed.slice(0, 60)) console.log(`  ${c}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
