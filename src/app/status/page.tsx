import type { Metadata } from "next";
import { getData, readBeside } from "@/lib/data";
import { formatTime, inVenues, venuesCount } from "@/lib/format";
import { faults, hoursWhole, presence, sampled, type DayState, type Presence } from "@/lib/status";
import { ymdInIsrael, ymdPlusDays } from "@/lib/tz";
import type { History } from "@/lib/types";

export const dynamic = "force-dynamic";
/** For whoever looks after the site. Nothing links here, and it has no business in a search result. */
export const metadata: Metadata = { title: "מצב האתר", robots: { index: false, follow: false } };

const DAYS = 30;
const dayOf = (t: number) => ymdInIsrael(new Date(t));
const short = (ymd: string) => ymd.split("-").slice(1).reverse().map(Number).join(".");
const when = (iso: string) => `${short(ymdInIsrael(new Date(iso)))} בשעה ${formatTime(iso)}`;
/** Never rounded up to a whole: 99.96% is not a hundred. */
const percent = (x: number) => `${x >= 1 ? 100 : Math.min(99.9, Math.round(x * 1000) / 10)}%`;
const span = (h: number) => (h < 1.5 ? "שעה" : h < 48 ? `${Math.round(h)} שעות` : `${Math.floor(h / 24)} ימים`);

export default async function StatusPage() {
  const [data, stored] = await Promise.all([getData(), readBeside<History>("history.json")]);
  const { snapshot, venues, screening } = data;
  const history: History = { runs: stored?.runs ?? [], audits: stored?.audits ?? [] };
  const at = new Date();
  const now = at.getTime();
  const wrong = faults(snapshot, now);
  const rows = presence(history, dayOf, now, DAYS);
  const sample = sampled(history.audits, now);
  const checked = sample.ok + sample.wrong;
  const last = history.audits.at(-1);
  const first = history.runs[0]?.at;
  const dates = Array.from({ length: DAYS }, (_, i) => ymdPlusDays(i - DAYS + 1, at));
  const name = (id: string) => venues.get(id)?.name ?? id;
  const carried = Object.entries(snapshot.carried ?? {}).filter(([id]) => screening.has(id));
  const steady = rows.filter((r) => r.share === 1), shaky = rows.filter((r) => r.share < 1);

  return (
    <main className="mx-auto flex w-full max-w-[520px] flex-1 flex-col gap-6 px-4 py-8 text-[15px] leading-[1.6] text-ink">
      <div className="flex flex-col gap-1.5">
        <h1 className="font-serif text-[26px] font-bold leading-tight">מצב האתר</h1>
        <p className={wrong.length ? "text-warn" : "text-muted"}>
          {wrong.length ? "יש תקלה שדורשת טיפול." : "הכול תקין."} הלוחות עודכנו ב-{when(snapshot.generatedAt)}, ויש הקרנות {inVenues(screening.size)}.
        </p>
        {wrong.length > 0 && <Lines items={wrong} />}
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <Tile value={first ? span(hoursWhole(history, now)) : "אין נתונים"} label="ברצף בלי בית קולנוע שנעלם" goal="היעד: 14 ימים" />
        <Tile value={checked ? percent(sample.ok / checked) : "אין נתונים"} label="מההקרנות שנבדקו תאמו לאתר הכרטיסים" goal="היעד: 98%" />
      </div>

      <section className="flex flex-col gap-2">
        <h2 className="font-serif text-[20px] font-bold leading-tight">המדגם היומי</h2>
        {last ? (
          <>
            <p>בבדיקה האחרונה, ב-{when(last.at)}: {last.ok} הקרנות נכונות, {last.wrong.length} שגויות ו-{last.unchecked} שאי אפשר היה לבדוק.</p>
            {last.wrong.length > 0 && <ul className="flex flex-col gap-1 text-[13px] text-warn">{last.wrong.map((w) => <li key={w}>{w}</li>)}</ul>}
          </>
        ) : <p className="text-muted">עוד לא נערך מדגם.</p>}
      </section>

      {snapshot.health && snapshot.health.problems.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="font-serif text-[20px] font-bold leading-tight">דורש בדיקה</h2>
          <Lines items={snapshot.health.problems} />
        </section>
      )}

      {carried.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="font-serif text-[20px] font-bold leading-tight">מוצגים לפי הלוח הקודם</h2>
          <p className="text-[13px] text-muted">האתר שלהם לא נקרא בעדכון האחרון. הלוח שלהם נשאר עד שלושה ימים, ושל מובילנד וקולנוע יפו עד שבוע.</p>
          <ul className="flex flex-col gap-1 text-[14px]">
            {carried.sort((a, b) => a[1].localeCompare(b[1])).map(([id, since]) => (
              <li key={id} className="flex justify-between gap-3"><span>{name(id)}</span><span className="shrink-0 text-muted">{when(since)}</span></li>
            ))}
          </ul>
        </section>
      )}

      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="font-serif text-[20px] font-bold leading-tight">נוכחות ב-{DAYS} הימים האחרונים</h2>
          <p className="text-[13px] text-muted">
            {first ? `נמדד מאז ${short(ymdInIsrael(new Date(first)))}. ` : ""}רק בתי קולנוע עם לוח קבוע.
          </p>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted">
            <Key state="ok" text="לוח מעודכן" /><Key state="carried" text="לוח קודם" /><Key state="gone" text="לא הופיע" /><Key text="לא נמדד" />
          </div>
        </div>
        {shaky.map((r) => <Row key={r.id} r={r} name={name(r.id)} dates={dates} />)}
        {!shaky.length && rows.length > 0 && <p>אף בית קולנוע לא נעלם.</p>}
        {steady.length > 0 && (
          <details>
            <summary className="cursor-pointer text-[14px] font-medium text-accent">{venuesCount(steady.length)} עם נוכחות מלאה</summary>
            <div className="flex flex-col gap-3 pt-3">{steady.map((r) => <Row key={r.id} r={r} name={name(r.id)} dates={dates} />)}</div>
          </details>
        )}
      </section>
    </main>
  );
}

/** The runs' own notes, which are written in English. */
function Lines({ items }: { items: string[] }) {
  return <ul dir="ltr" className="flex flex-col gap-1 text-start text-[13px] leading-[1.5] text-muted">{items.map((x) => <li key={x}>{x}</li>)}</ul>;
}

function Tile({ value, label, goal }: { value: string; label: string; goal: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-line bg-card p-3.5">
      <span className="text-[22px] font-semibold leading-tight">{value}</span>
      <span className="text-[13px] leading-[1.4]">{label}</span>
      <span className="text-[12px] text-muted">{goal}</span>
    </div>
  );
}

const CELL: Record<DayState, string> = { ok: "bg-accent/45", carried: "bg-warn/60", gone: "bg-ink" };
const cell = (state?: DayState) => (state ? CELL[state] : "bg-line");
const SAYS: Record<DayState, string> = { ok: "לוח מעודכן", carried: "לוח קודם", gone: "לא הופיע" };

function Key({ state, text }: { state?: DayState; text: string }) {
  return <span className="inline-flex items-center gap-1.5"><span className={`h-2.5 w-2.5 rounded-[2px] ${cell(state)}`} />{text}</span>;
}

function Row({ r, name, dates }: { r: Presence; name: string; dates: string[] }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-3 text-[14px]">
        <span>{name}</span>
        <span className="shrink-0 text-[13px] text-muted">{r.longest > 0 && `${r.goneNow ? "חסר כרגע" : "נעלם"}, עד ${span(r.longest)} ברצף · `}{percent(r.share)}</span>
      </div>
      <div className="flex gap-[2px]">
        {dates.map((d) => <span key={d} title={`${short(d)}: ${r.days[d] ? SAYS[r.days[d]] : "לא נמדד"}`} className={`h-4 flex-1 rounded-[2px] ${cell(r.days[d])}`} />)}
      </div>
    </div>
  );
}
