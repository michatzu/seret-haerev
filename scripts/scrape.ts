import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { usualVenues } from "@/lib/status";
import type { Snapshot } from "@/lib/types";
import { SOURCES as tasks, labelOf } from "@/scraper/sources";
import { saveGeocodeCache } from "@/scraper/geocode";
import { savePageCache } from "@/scraper/pages";
import { classifyAudience, mergeByTmdbId, mergeLabelledScreenings } from "@/scraper/normalize";
import { assemble } from "@/scraper/assemble";
import { rememberRetired } from "@/scraper/retired";
import { enrichFilms } from "@/scraper/tmdb";
import { fillPosters } from "@/scraper/posters";
import { addSummaries } from "@/scraper/summaries";
import { checkHealth } from "@/scraper/health";
import { keepFilms, refuse, type Outcome } from "@/scraper/gate";
import { audit } from "@/scraper/audit";
import { auditDue, loadHistory, quietVenues, remember, saveHistory } from "@/scraper/history";

async function main() {
  const only = process.argv.slice(2);
  // A run that takes something off the list on purpose looks exactly like one that lost it.
  const accept = process.env.ACCEPT_CHANGES === "1" || process.env.ACCEPT_CHANGES === "true";
  const onGitHub = process.env.GITHUB_ACTIONS === "true";
  const selected = only.length ? tasks.filter((t) => only.includes(t.chain) || (t.label && only.includes(t.label))) : tasks;
  const outcomes = await Promise.all(
    selected.map(async (t): Promise<Outcome> => {
      const label = labelOf(t);
      const t0 = Date.now();
      try {
        const r = await t.run();
        return { label, r, report: { chain: label, ok: true, films: r.films.length, screenings: r.screenings.length, ms: Date.now() - t0 } };
      } catch (e) {
        return { label, report: { chain: label, ok: false, films: 0, screenings: 0, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) } };
      }
    }),
  );
  // the pop-up sources look up addresses they do not know; the answers are written once, here
  await saveGeocodeCache();
  await savePageCache();

  const previous = await readFile(path.join(process.cwd(), "data", "snapshot.json"), "utf8")
    .then((t) => JSON.parse(t) as Snapshot)
    .catch(() => null);
  const { snapshot, held, read, reports, warnings, log } = assemble(outcomes, previous, { accept });
  for (const line of log) console.log(line);
  const t1 = Date.now();
  const enriched = await enrichFilms(snapshot.films);
  const mergedByTmdb = mergeByTmdbId(snapshot) + mergeLabelledScreenings(snapshot);
  classifyAudience(snapshot);
  const keptFilms = accept ? [] : keepFilms(snapshot, previous, read);
  const no = accept || only.length ? undefined : refuse(snapshot, previous);
  if (no) {
    console.log(`::error title=Not published::${no}`);
    throw new Error(`not published: ${no}. If that is intended, run again with ACCEPT_CHANGES=1`);
  }
  console.log(enriched.skipped ? "enrich: skipped (no TMDB_API_KEY)" : `enrich: tmdb=${enriched.matched}/${snapshot.films.length} imdb=${enriched.rated} merged=${mergedByTmdb} ${Date.now() - t1}ms`);
  const t2 = Date.now();
  const retired = rememberRetired(snapshot, previous);
  const posters = await fillPosters(snapshot.films);
  console.log(`pages: posters=${posters.posters} synopses=${posters.synopses}, ${snapshot.films.filter((f) => !f.posterUrl && !f.isEvent).length} still missing ${Date.now() - t2}ms`);
  const t3 = Date.now();
  const sum = await addSummaries(snapshot.films);
  console.log(sum.skipped ? "summaries: skipped (no ANTHROPIC_API_KEY)" : `summaries: asked=${sum.asked} repaired=${sum.repaired} dropped=${sum.dropped} ${Date.now() - t3}ms`);
  // what is on the site now, not what is about to be: that is what people are reading
  let history = await loadHistory();
  const audited = previous && !only.length && auditDue(history) ? await audit(previous).catch((e) => void console.warn("audit failed:", e)) : undefined;
  if (audited) console.log(`audit: ${audited.ok} right, ${audited.wrong.length} wrong, ${audited.unchecked} could not be looked up${audited.wrong.map((w) => `\n  wrong: ${w}`).join("")}`);
  if (!only.length) {
    history = remember(history, snapshot, onGitHub ? "github" : "mac", audited);
    await saveHistory(history);
  }
  snapshot.usual = usualVenues(history);
  // Only the run on GitHub can tell anybody (its failure sends an email), so only it marks a problem
  // as raised; a run from the home machine writes its problems to its log.
  snapshot.health = checkHealth({
    fresh: snapshot, previous, reports, warnings, held: held.venues, keptFilms, audited: history.audits.at(-1),
    quiet: quietVenues(history),
    labels: tasks.map(labelOf),
    canAlert: onGitHub,
  });
  const out = path.join(process.cwd(), "data", "snapshot.json");
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(snapshot));
  for (const r of reports) console.log(`${r.ok ? "ok " : "ERR"} ${r.chain.padEnd(22)} films=${String(r.films).padStart(4)} screenings=${String(r.screenings).padStart(5)} ${r.ms}ms ${r.error ?? ""}`);
  for (const p of snapshot.health.problems) console.log(`health: ${p}`);
  console.log(`snapshot: ${snapshot.films.length} films, ${snapshot.screenings.length} screenings, ${snapshot.venues.length} venues, ${retired} names kept for films that left -> ${path.relative(process.cwd(), out)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
