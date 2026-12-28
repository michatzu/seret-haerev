const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

/**
 * A full set of the headers a browser sends. Several of these sites sit behind protection that
 * scores a request on how complete its headers look, and a bare user-agent is what a script sends.
 * It is not a disguise: the scraper still identifies itself as Chrome on a Mac, which is what it
 * behaves like, and it reads only pages a visitor can read.
 */
const BROWSER_HEADERS: Record<string, string> = {
  "user-agent": UA,
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "accept-language": "he-IL,he;q=0.9,en-US;q=0.8,en;q=0.7",
  "cache-control": "no-cache",
  pragma: "no-cache",
  "sec-ch-ua": '"Chromium";v="128", "Not;A=Brand";v="24", "Google Chrome";v="128"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"macOS"',
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "sec-fetch-user": "?1",
  "upgrade-insecure-requests": "1",
};

/** A server that stumbles is asked once more, a moment later. One that refuses is not. */
const RETRY_MS = Number(process.env.RETRY_MS ?? 1500);
class Refused extends Error {}

export async function getText(url: string, init: RequestInit = {}, timeoutMs = 25_000): Promise<string> {
  try {
    return await getOnce(url, init, timeoutMs);
  } catch (e) {
    if (e instanceof Refused) throw e;
    await new Promise((r) => setTimeout(r, RETRY_MS));
    return getOnce(url, init, timeoutMs);
  }
}

async function getOnce(url: string, init: RequestInit, timeoutMs: number): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: ctrl.signal,
      headers: { ...BROWSER_HEADERS, ...(init.headers ?? {}) },
    });
    if (res.status >= 400 && res.status < 500) throw new Refused(`HTTP ${res.status} for ${url}`);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export async function getJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const text = await getText(url, { ...init, headers: { accept: "application/json, text/plain, */*", ...(init.headers ?? {}) } });
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Non-JSON response from ${url}: ${text.slice(0, 120)}`);
  }
}

/**
 * The text of an endpoint that only ever sends a piece of a page or some JSON.
 *
 * When a whole page comes back instead, it is the site's own wall — a robot check, a maintenance
 * notice — and it arrives as a success. Read as a schedule it is a cinema with nothing on, which is
 * how Lev and two cinematheques went off the site while every source was reported as read. The
 * page's title goes in the error, so the log says what was actually sent.
 */
export async function getFragment(url: string, init: RequestInit = {}): Promise<string> {
  const text = await getText(url, init);
  if (/^\s*<(?:!doctype|html)\b/i.test(text)) {
    const title = /<title[^>]*>([^<]*)/i.exec(text)?.[1]?.replace(/\s+/g, " ").trim();
    throw new Error(`a whole page${title ? ` ("${title.slice(0, 60)}")` : ""} instead of data from ${new URL(url).host}`);
  }
  return text;
}

/** Run tasks with limited concurrency, keeping order. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { status: "fulfilled", value: await fn(items[i], i) };
      } catch (e) {
        results[i] = { status: "rejected", reason: e };
      }
    }
  });
  await Promise.all(workers);
  return results;
}
