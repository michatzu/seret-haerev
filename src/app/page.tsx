import Link from "next/link";
import { Header } from "@/components/Header";
import { SortSegment } from "@/components/SortSegment";
import { SearchBox } from "@/components/SearchBox";
import { LocationHint } from "@/components/LocationHint";
import { FilmCard } from "@/components/FilmCard";
import { LazyGroup } from "@/components/LazyGroup";
import { getData } from "@/lib/data";
import { getPlace } from "@/lib/location";
import { genreOptions, venueOptions } from "@/lib/options";
import { buildList, parseQuery, queryToSearch } from "@/lib/query";
import { Freshness } from "@/components/Freshness";
import { HomeScreenHowTo } from "@/components/HomeScreenHowTo";

export const dynamic = "force-dynamic";

/** The parameters that mean somebody chose something; anything else in the address (a campaign tag, say) does not. */
const FILTER_PARAMS = ["day", "from", "r", "hall", "v", "g", "q", "sort"];

export default async function Home(props: PageProps<"/">) {
  const sp = await props.searchParams;
  let q = parseQuery(sp);
  const [place, data] = await Promise.all([getPlace(), getData()]);
  const now = new Date();
  let list = buildList(data.films, data.venues, data.snapshot.screenings, q, place, now);
  /**
   * Opening the site late in the evening, or on a day the cinemas are closed, should not greet
   * anybody with an empty list when tomorrow has what they came for. This happens only on a fresh
   * open, with no filter in the address — somebody who picks "today", or narrows anything down,
   * gets exactly that, even if it is empty — and only if tomorrow really has something to show.
   */
  const isEmpty = (l: typeof list) => !l.main.length && !l.kids.length && !l.small.length && !l.farther.length;
  let rolled = false;
  if (!FILTER_PARAMS.some((k) => sp[k] !== undefined) && isEmpty(list)) {
    const tomorrow = parseQuery({ ...sp, day: "tomorrow" });
    const next = buildList(data.films, data.venues, data.snapshot.screenings, tomorrow, place, now);
    if (!isEmpty(next)) { q = tomorrow; list = next; rolled = true; }
  }
  // When nothing the filter asked for was inside the radius, the list dropped it — so the filter
  // above has to say "בכל הארץ" rather than a distance the results plainly ignore.
  const shown = list.widened ? { ...q, radius: "all" as const } : q;
  const search = queryToSearch({ ...shown, kids: false, small: false, far: false });

  return (
    <>
      <Header q={shown} place={place} venues={venueOptions([...data.venues.values()].filter((v) => data.screening.has(v.id)), place)} genres={genreOptions(data.films.values())} />
      <main className="mx-auto flex w-full max-w-[520px] flex-1 flex-col gap-3 px-4 pb-10 pt-3.5">
        {place.source !== "cookie" && <LocationHint label={place.label} />}
        {rolled && (
          <div className="rounded-xl border border-line bg-card px-3 py-2.5 text-center text-[13px] text-muted">אין עוד הקרנות היום, אז מוצגות ההקרנות של מחר.</div>
        )}
        <SearchBox q={shown} />
        <SortSegment q={shown} />

        {list.main.length === 0 && (
          <div className="rounded-xl border border-line bg-card px-4 py-8 text-center text-[15px] text-muted">אין הקרנות שמתאימות לסינון הזה. אפשר להרחיב את המרחק או את השעה.</div>
        )}

        <div className="flex flex-col gap-2.5">
          {list.main.map((row) => (
            <FilmCard key={row.film.id} row={row} q={shown} search={search} />
          ))}
          <LazyGroup label="לילדים ומדובבים" count={list.kids.length} param="kids" open={q.kids}>
            {q.kids && list.kids.map((row) => <FilmCard key={row.film.id} row={row} q={shown} search={search} />)}
          </LazyGroup>
          <LazyGroup label="סרטים שלא מצאנו את הכרזה שלהם" count={list.small.length} param="small" open={q.small}>
            {q.small && list.small.map((row) => <FilmCard key={row.film.id} row={row} q={shown} search={search} />)}
          </LazyGroup>
          <LazyGroup label="מוקרן רחוק יותר" count={list.farther.length} param="far" open={q.far}>
            {q.far && list.farther.map((row) => <FilmCard key={row.film.id} row={row} q={shown} search={search} />)}
          </LazyGroup>
        </div>

        <div className="flex flex-col pt-4">
          <HomeScreenHowTo />
        </div>

        <p className="flex flex-wrap justify-center gap-x-2 pt-1 text-center text-[12px] text-muted">
          <Freshness generatedAt={data.snapshot.generatedAt} now={now} />
          <span>·</span>
          <Link href="/about" className="underline decoration-dotted">אודות</Link>
          <span>·</span>
          <Link href="/privacy" className="underline decoration-dotted">מדיניות הפרטיות</Link>
        </p>
      </main>
    </>
  );
}
