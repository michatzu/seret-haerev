import type { AdapterResult, Chain } from "@/lib/types";
import { PLANET, RAVHEN, scrapeCineworld } from "./cineworld";
import { scrapeCinemaCity, scrapeHot, scrapeMovieland } from "./modulus";
import { scrapeLev } from "./lev";
import {
  scrapeHaifaCinematheque, scrapeHerzliyaCinematheque, scrapeHolonCinematheque,
  scrapeJerusalemCinematheque, scrapeSderotCinematheque, scrapeTelAvivCinematheque,
} from "./cinematheques";
import { scrapeSecretTelAviv, scrapeTlvCity } from "./popup";
import { scrapeHaifaFestival, scrapeJerusalemTheatre } from "./festivals";
import { scrapeSmarticket } from "./smarticket";
import { scrapeBeitGabriel } from "./betgabriel";
import { scrapeJaffaCinema } from "./jaffacinema";
import { scrapeMicrocinema } from "./microcinema";
import { scrapeSpiegel } from "./spiegel";
import { scrapeLimbo } from "./limbo";

export interface Source { chain: Chain; label?: string; run: () => Promise<AdapterResult> }

/**
 * Every source the scraper reads, each with its own label. A source is the unit that is carried
 * forward when it fails and that the health check watches, so two feeds are two sources even when
 * they fill the same kind of venue: the municipality and Secret Tel Aviv were once one, and a
 * timeout on one took its venues off the site while the other kept the pair counted as read. The six
 * cinematheques share a chain and nothing else, so each is its own as well.
 * Where two sources list the same venue at the same minute, the one earlier here wins it.
 */
export const SOURCES: Source[] = [
  { chain: "planet", run: () => scrapeCineworld(PLANET) },
  { chain: "ravhen", run: () => scrapeCineworld(RAVHEN) },
  { chain: "cinemacity", run: scrapeCinemaCity },
  { chain: "hot", run: scrapeHot },
  { chain: "movieland", run: scrapeMovieland },
  { chain: "lev", run: scrapeLev },
  { chain: "cinematheque", label: "jerusalem cinematheque", run: () => scrapeJerusalemCinematheque() },
  { chain: "cinematheque", label: "haifa cinematheque", run: scrapeHaifaCinematheque },
  { chain: "cinematheque", label: "tel aviv cinematheque", run: () => scrapeTelAvivCinematheque() },
  { chain: "cinematheque", label: "holon cinematheque", run: () => scrapeHolonCinematheque() },
  { chain: "cinematheque", label: "herzliya cinematheque", run: () => scrapeHerzliyaCinematheque() },
  { chain: "cinematheque", label: "sderot cinematheque", run: () => scrapeSderotCinematheque() },
  // ahead of the municipality, which lists the same nights at Rozin, some of them with no film named
  { chain: "other", label: "microcinema", run: scrapeMicrocinema },
  { chain: "other", label: "tlv city", run: scrapeTlvCity },
  // ahead of Secret Tel Aviv, which lists some of the same nights by their English names
  { chain: "other", label: "limbo", run: scrapeLimbo },
  { chain: "other", label: "secret tlv", run: scrapeSecretTelAviv },
  { chain: "other", label: "haifa festival", run: scrapeHaifaFestival },
  { chain: "other", label: "jerusalem theatre", run: () => scrapeJerusalemTheatre() },
  { chain: "other", label: "smarticket", run: scrapeSmarticket },
  { chain: "other", label: "beit gabriel", run: scrapeBeitGabriel },
  { chain: "other", label: "jaffa cinema", run: scrapeJaffaCinema },
  { chain: "other", label: "cinema spiegel", run: scrapeSpiegel },
];

export const labelOf = (s: Source): string => s.label ?? s.chain;
