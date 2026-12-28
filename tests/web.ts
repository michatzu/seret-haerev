/**
 * The web as it was on one evening, for tests. `record` runs a source against the real thing and keeps
 * every answer it got; `replay` runs it again with nothing but those answers, at the hour they were
 * given. Both work under the adapters, on fetch itself, so the adapters know nothing about either.
 */
import { gunzipSync, gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mock } from "node:test";
import type { AdapterResult } from "@/lib/types";

export interface Answer { status: number; type: string; body: string }
/** `expected` is what the source made of these answers when somebody last looked at it and agreed. */
export interface Tape { at: string; answers: Record<string, Answer>; expected: string[] }

export const FIXTURES = path.join(import.meta.dirname, "fixtures");
const file = (label: string) => path.join(FIXTURES, `${label.replace(/\s+/g, "-")}.json.gz`);

const realFetch = globalThis.fetch;
type Input = Parameters<typeof fetch>[0];
const urlOf = (input: Input) => (typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
/** One request, told from another. A body matters: the municipality takes its question there. */
function keyOf(input: Input, init?: RequestInit): string {
  const body = typeof init?.body === "string" ? ` ${createHash("sha1").update(init.body).digest("hex").slice(0, 10)}` : "";
  return `${init?.method ?? "GET"} ${urlOf(input)}${body}`;
}

/** Fields of the ticket shops and the municipality that are long, or somebody's, and that nothing here reads. */
const UNREAD = new Set(["content", "pricelist", "memberships", "gallery", "membership_events", "unavailability_msg", "Caption", "Type"]);
/** The municipality sends dozens of fields for every event in the city; popup.ts reads these. */
const CITY = new Set(["Comments", "ListID", "ListItemID", "Title", "TlvAddress1", "TlvCityLocation", "TlvFieldsOfInterests", "TlvStartDate", "TlvSummary", "WebID"]);
/**
 * A recording is published with the code, so it keeps only what the parsers read. Out go scripts, styles
 * and drawings, access tokens, and the addresses and telephones of the people behind an event.
 */
export function trim(body: string): string {
  return scrub(/^\s*</.test(body) ? trimPage(body) : /^\s*[[{]/.test(body) ? trimJson(body) : body);
}
const scrub = (s: string) => s
  .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "someone@example.com")
  .replace(/(?<!\d)(?:\+972[- ]?|0)(?:5\d|7\d)[- ]?\d{3}[- ]?\d{4}(?!\d)/g, "000-0000000")
  .replace(/(?<![\d./-])0[23489][- ]?\d{3}[- ]?\d{4}(?![\d-])/g, "00-0000000");
function trimJson(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body, (k, v) => {
      if (UNREAD.has(k) && (k !== "content" || typeof v === "string")) return undefined;
      if (k === "Fields" && Array.isArray(v)) return v.filter((f: { InternalName?: string }) => CITY.has(f.InternalName ?? ""));
      return /^(?:instance|visitorId|svSession)$|token$/i.test(k) && typeof v === "string" ? "scrubbed" : v;
    }));
  } catch {
    return body;
  }
}
function trimPage(body: string): string {
  return body
    .replace(/<script(?![^>]*json)\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<(style|svg|noscript)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/\ssrcset="[^"]*"/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/(?:\r?\n\s*){2,}/g, "\n");
}

export async function record<T>(run: () => Promise<T>, now = new Date()): Promise<{ result: T; tape: Tape }> {
  const tape: Tape = { at: now.toISOString(), answers: {}, expected: [] };
  globalThis.fetch = async (input, init) => {
    const res = await realFetch(input, init);
    const body = await res.clone().text();
    tape.answers[keyOf(input, init)] = { status: res.status, type: res.headers.get("content-type") ?? "", body };
    return res;
  };
  try {
    return { result: await run(), tape };
  } finally {
    globalThis.fetch = realFetch;
  }
}

/** Runs with the answers of `tape`, or with whatever `answer` makes of them; anything else is a 599. */
export async function replay<T>(tape: Tape, run: () => Promise<T>, answer: (a: Answer | undefined, url: string, n: number) => Answer | undefined = (a) => a): Promise<T> {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: Date.parse(tape.at) });
  globalThis.fetch = async (input, init) => {
    const a = answer(tape.answers[keyOf(input, init)], urlOf(input), n++);
    if (!a) return new Response("not on the tape", { status: 599 });
    return new Response([204, 304].includes(a.status) ? null : a.body, { status: a.status, headers: { "content-type": a.type } });
  };
  try {
    return await run();
  } finally {
    globalThis.fetch = realFetch;
    mock.timers.reset();
  }
}

export const save = (label: string, tape: Tape) => writeFileSync(file(label), gzipSync(JSON.stringify(tape), { level: 9 }));
export const load = (label: string): Tape => JSON.parse(gunzipSync(readFileSync(file(label))).toString("utf8"));
export const has = (label: string) => existsSync(file(label));

/** A source's answer as lines a person can read and compare: every screening, then every film. */
export function describe(r: AdapterResult): string[] {
  const films = new Map(r.films.map((f) => [f.sourceId, f]));
  const line = (...parts: unknown[]) => parts.map((p) => (Array.isArray(p) ? p.join("+") : p ?? "")).join(" | ");
  return [
    ...r.screenings.map((s) => line(s.startsAt, s.venueId, films.get(s.sourceFilmId)?.title, s.attrs, s.dubbedLang, s.bookingUrl)).sort(),
    ...r.films.map((f) => line(f.title, f.originalTitle, f.year, f.director, f.runtime, f.isEvent ? "event" : "film", f.isKids ? "kids" : "")).sort(),
  ];
}
