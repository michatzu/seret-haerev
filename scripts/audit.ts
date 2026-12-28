/**
 * Looks up published screenings where their tickets are sold, and prints what does not match.
 * The refresh does this once a day by itself; by hand:
 *   npm run audit            two from every source
 *   npm run audit -- 10      ten from every source
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { audit } from "@/scraper/audit";
import type { Snapshot } from "@/lib/types";

const PUBLISHED = "https://raw.githubusercontent.com/michatzu/seret-haerev/data/snapshot.json";

async function main() {
  const [perSource, file] = [Number(process.argv[2]) || undefined, process.argv[3]];
  const snapshot = (file ? JSON.parse(await readFile(path.resolve(file), "utf8")) : await (await fetch(PUBLISHED)).json()) as Snapshot;
  const note = await audit(snapshot, { perSource });
  for (const [source, [ok, wrong, unchecked]] of Object.entries(note.sources).sort()) console.log(`${source.padEnd(24)} right=${ok} wrong=${wrong} unchecked=${unchecked}`);
  for (const w of note.wrong) console.log(`wrong: ${w}`);
  console.log(`${note.ok} right, ${note.wrong.length} wrong, ${note.unchecked} could not be looked up (schedule of ${snapshot.generatedAt})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
