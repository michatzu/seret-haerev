/**
 * Is every source still being read, and still saying as much as it used to?
 *
 * The failures that cost the most here were quiet ones. Cinema City's feed moved and the chain was
 * carried forward for days before anyone noticed; seven SmarTicket halls and three cinematheques
 * answered "ok" with a fraction of their schedule. So each run writes down when every source was
 * last read, and collects what was held back before publishing (gate.ts), what an adapter skipped
 * because it did not recognise it (a new branch, typically), the cinemas whose schedule is running
 * out (history.ts) and what the daily lookup found wrong (audit.ts).
 *
 * An email is for something a person has to do. A source that failed or was held back is still on the
 * site by its last schedule, and nine times in ten the next run reads it, so it becomes a problem
 * only after half a day.
 *
 * A problem is raised once, then again a day later if it is still there — an hourly job that
 * failed every hour would teach its reader to ignore it. Only a run that can tell somebody (the one
 * on GitHub, whose failure sends an email) marks a problem as raised; a run from the home machine
 * reports to its log and leaves the raising to GitHub.
 */
import type { AuditNote, Health, Snapshot, SourceReport } from "@/lib/types";

/**
 * Hours without a successful read before a source is a problem.
 *
 * The workflow asks to run hourly, but GitHub starts it when it can: over December the runs were
 * seven hours apart at the median and twenty-one at the longest, so at three hours a single miss was
 * always a problem, and always an email. One miss is what carrying the last schedule is for. Half a
 * day is late enough for the source to have failed twice, and leaves two and a half more to mend it
 * while its cinemas are still on the site (MAX_AGE_HOURS in carry.ts).
 */
const STALE_HOURS = 12;
/** Read only from the home machine, once a day when it is on (scripts/refresh-local.sh). */
const HOME_ONLY_STALE_HOURS: Record<string, number> = { movieland: 48, "jaffa cinema": 48 };
/** One screening that does not match its ticket page can be the shop's own slip; two are ours. */
const AUDIT_WRONG = 2;
const REPEAT_HOURS = 24;
const FORGET_DAYS = 7;

export interface HealthInput {
  fresh: Snapshot;
  previous: Snapshot | null;
  /** every source the scraper knows, by label, whether or not this run included it */
  labels: string[];
  reports: SourceReport[];
  /** what each adapter skipped and wants a person to look at, by label */
  warnings: Record<string, string[]>;
  /** cinemas held on their last schedule though their source was read, and films put back (gate.ts) */
  held?: Map<string, string>;
  keptFilms?: string[];
  /** cinemas with nothing on in the coming days that always have something (history.ts) */
  quiet?: string[];
  /** the last lookup, whichever machine made it */
  audited?: AuditNote;
  /** whether this run can tell anybody (and so may mark problems as raised) */
  canAlert: boolean;
  now?: number;
}

export function checkHealth({ fresh, previous, labels, reports, warnings, held, keptFilms = [], quiet = [], audited, canAlert, now = Date.now() }: HealthInput): Health {
  const iso = new Date(now).toISOString();
  const hoursSince = (t: string) => (now - Date.parse(t)) / 3_600_000;
  const report = new Map(reports.map((r) => [r.chain, r]));
  const problems: { key: string; text: string }[] = [];

  // when each source was last read; a snapshot from before this existed is read from its reports
  const lastOk: Record<string, string> = { ...previous?.health?.lastOk };
  if (!previous?.health) for (const r of previous?.sources ?? []) if (r.ok && previous?.generatedAt) lastOk[r.chain] = previous.generatedAt;
  for (const r of reports) if (r.ok) lastOk[r.chain] = iso;

  for (const label of labels) {
    const r = report.get(label);
    if (r?.ok) continue;
    const limit = HOME_ONLY_STALE_HOURS[label] ?? STALE_HOURS;
    const last = lastOk[label];
    if (last && hoursSince(last) <= limit) continue;
    if (!last && !r) continue; // never run, and not run now: a partial run, nothing to say
    const since = last ? `not read for ${Math.round(hoursSince(last))}h (last ${last.slice(0, 16)}Z)` : "has never been read";
    problems.push({ key: `stale:${label}`, text: `${label} ${since}${r?.error ? `: ${r.error.slice(0, 160)}` : ""}` });
  }

  for (const [id, why] of held ?? []) {
    const since = fresh.carried?.[id];
    if (since && hoursSince(since) > STALE_HOURS) problems.push({ key: `held:${id}`, text: `${why}; its schedule of ${since.slice(0, 16)}Z is still shown` });
  }
  for (const [label, since] of Object.entries(fresh.partial ?? {})) {
    if (hoursSince(since) > STALE_HOURS) problems.push({ key: `partial:${label}`, text: `${label} has been read only in part since ${since.slice(0, 16)}Z` });
  }
  for (const text of keptFilms) problems.push({ key: `film:${text.slice(0, 40)}`, text });

  const names = new Map(fresh.venues.map((v) => [v.id, v.name]));
  for (const id of quiet) problems.push({ key: `quiet:${id}`, text: `${names.get(id) ?? id} (${id}) has nothing on in the next three days, which practically never happens` });

  // the home machine can make the lookup but not send an email, so its result stands for a day
  const looked = audited && hoursSince(audited.at) < REPEAT_HOURS ? audited : undefined;
  for (const [source, [ok, wrong]] of Object.entries(looked?.sources ?? {})) {
    if (wrong >= AUDIT_WRONG) problems.push({ key: `audit:${source}`, text: `${source}: ${wrong} of ${ok + wrong} screenings looked up do not match their ticket page` });
  }
  if (problems.some((p) => p.key.startsWith("audit:"))) for (const w of looked!.wrong.slice(0, 5)) problems.push({ key: `audit-case:${w}`, text: `  ${w}` });

  for (const [label, list] of Object.entries(warnings)) {
    for (const w of list) problems.push({ key: `warn:${label}:${w}`, text: `${label}: ${w}` });
  }

  // raise each problem once, and again after a day if it is still there
  const alerted: Record<string, string> = {};
  for (const [k, t] of Object.entries(previous?.health?.alerted ?? {})) if (hoursSince(t) < FORGET_DAYS * 24) alerted[k] = t;
  const alerts: string[] = [];
  for (const p of problems) {
    const last = alerted[p.key];
    if (last && hoursSince(last) < REPEAT_HOURS) continue;
    alerts.push(p.text);
    if (canAlert) alerted[p.key] = iso;
  }

  return { lastOk, alerted, problems: problems.map((p) => p.text), alerts: canAlert ? alerts : [] };
}
