export type Chain =
  | "planet"
  | "ravhen"
  | "cinemacity"
  | "hot"
  | "movieland"
  | "lev"
  | "cinematheque"
  | "other";

export type VenueKind = "multiplex" | "cinematheque" | "outdoor" | "boutique";

export interface Venue {
  id: string;
  chain: Chain;
  /** Display name, e.g. "רב חן דיזנגוף" */
  name: string;
  city: string;
  address?: string;
  lat: number;
  lng: number;
  kind: VenueKind;
  url?: string;
}

/** Screening-level attributes (hall type, format, language treatment). */
export type Attr =
  | "imax"
  | "4dx"
  | "vip"
  | "screenx"
  | "atmos"
  | "3d"
  | "35mm"
  | "outdoor"
  | "dubbed"
  | "subbed"
  | "live"
  /** the film comes with a lecture, before or after it */
  | "talk";

export interface FilmSource {
  chain: Chain;
  id: string;
  title: string;
}

export interface Film {
  id: string;
  title: string;
  originalTitle?: string;
  /** see RawFilm.nameHint */
  nameHint?: string;
  year?: number;
  country?: string;
  runtime?: number;
  /** Display labels (canonical Hebrew) */
  genres: string[];
  /** Canonical genre keys, see lib/genres.ts */
  genreKeys: string[];
  ageRating?: string;
  synopsis?: string;
  /** One sentence for the card, so the list can be read without opening anything. */
  shortSynopsis?: string;
  posterUrl?: string;
  /** Every poster candidate across chains, best first; served through /api/poster/[id] */
  posterUrls?: string[];
  trailerUrl?: string;
  imdbRating?: number;
  imdbVotes?: number;
  imdbId?: string;
  tmdbId?: number;
  tmdbPopularity?: number;
  backdropUrl?: string;
  director?: string;
  cast?: string[];
  /** alternate spellings of the title, director and cast, used for search but never shown */
  searchNames?: string[];
  /** Original spoken language (ISO 639-1) when known */
  language?: string;
  isKids: boolean;
  isIsraeli: boolean;
  /** Not a film: stand-up, opera broadcast, live show */
  isEvent: boolean;
  sources: FilmSource[];
}

export interface Screening {
  id: string;
  filmId: string;
  venueId: string;
  /** ISO 8601 with the Israel offset, e.g. 2026-09-13T18:15:00+03:00 */
  startsAt: string;
  attrs: Attr[];
  dubbedLang?: string;
  hall?: string;
  bookingUrl: string;
  soldOut?: boolean;
}

export interface SourceReport {
  /** the adapter's own label: several adapters share the "other" chain */
  chain: Chain | string;
  ok: boolean;
  films: number;
  screenings: number;
  ms: number;
  error?: string;
}

export interface Snapshot {
  generatedAt: string;
  venues: Venue[];
  films: Film[];
  screenings: Screening[];
  sources: SourceReport[];
  /**
   * Every film that has ever been published here and is no longer playing, by id.
   *
   * A list someone keeps outlives the schedule by months, and without this the site would have
   * nothing to call a film it stopped carrying in March. Names only, and they fall out after a
   * year and a half.
   */
  retired?: Record<string, { title: string; year?: number; seen?: string; poster?: string }>;
  /**
   * Venues whose source failed this run and whose schedule was carried from an earlier one, by id,
   * with the time it was last actually read. Absent for every venue read fresh.
   */
  carried?: Record<string, string>;
  /** Cinemas that practically always have a schedule, by id: what the monitor expects to find (src/lib/status.ts). */
  usual?: string[];
  /** Sources read only in part, by label, with when they were last read in full. */
  partial?: Record<string, string>;
  /** Films kept although a run lost them (src/scraper/gate.ts), by id, with when they were last read. */
  heldFilms?: Record<string, string>;
  /**
   * Which source each venue came from, by the adapter's label ("tlv city", "planet"). A venue is only
   * ever carried when its own source failed: one its source simply stopped listing — a duplicate
   * merged away, a concert filtered out — is gone, not missing.
   */
  venueSource?: Record<string, string>;
  /** How every source is doing, carried from run to run (src/scraper/health.ts). */
  health?: Health;
}

export interface Health {
  /** When each source was last read successfully, by label. */
  lastOk: Record<string, string>;
  /** When each problem was last raised, so a lasting one is raised once a day rather than hourly. */
  alerted: Record<string, string>;
  /** Everything wrong as of this run. */
  problems: string[];
  /** What this run raised: new problems, or old ones a day on. The workflow fails on these. */
  alerts: string[];
}

/** What one run left on the site, for the cinemas that are always here (src/scraper/history.ts). */
export interface RunNote {
  at: string;
  by: "github" | "mac";
  /** By venue id: screenings ahead, and how many of them in the next three days. */
  venues: Record<string, [number, number]>;
  /** Venues shown by an earlier schedule. */
  carried?: string[];
}

/** One day's lookup of published screenings where their tickets are sold (src/scraper/audit.ts). */
export interface AuditNote {
  at: string;
  ok: number;
  /** What did not match, in words. */
  wrong: string[];
  /** Could not be looked up: a site that refuses us, a page that does not say. */
  unchecked: number;
  /** By source: right, wrong, unchecked. */
  sources: Record<string, [number, number, number]>;
}

export interface History { runs: RunNote[]; audits: AuditNote[] }

/* ---- raw shapes produced by adapters, before films are unified across chains ---- */

export interface RawFilm {
  chain: Chain;
  sourceId: string;
  title: string;
  originalTitle?: string;
  year?: number;
  runtime?: number;
  genres?: string[];
  ageRating?: string;
  synopsis?: string;
  /** A rough form of the original name, to look the film up by and never to show */
  nameHint?: string;
  country?: string;
  posterUrl?: string;
  /** A frame from the film, shown only when nobody has a poster of it */
  stillUrl?: string;
  trailerUrl?: string;
  director?: string;
  cast?: string[];
  /** alternate spellings of the title, director and cast, used for search but never shown */
  searchNames?: string[];
  language?: string;
  isKids?: boolean;
  isIsraeli?: boolean;
  isEvent?: boolean;
  /** For dubbed re-releases that the chain lists as a separate film (e.g. Russian dub) */
  aliasOfSourceId?: string;
}

export interface RawScreening {
  chain: Chain;
  sourceId: string;
  sourceFilmId: string;
  venueId: string;
  startsAt: string;
  attrs: Attr[];
  dubbedLang?: string;
  hall?: string;
  bookingUrl: string;
  soldOut?: boolean;
}

export interface AdapterResult {
  chain: Chain;
  venues: Venue[];
  films: RawFilm[];
  screenings: RawScreening[];
  /** What the adapter skipped and a person should look at, such as a branch it does not know. */
  warnings?: string[];
  /** Set when part of the schedule could not be read, and says which part. What is missing is not gone. */
  missed?: string;
}
