/**
 * Import first. The scraper keeps its caches under data/ in the working directory; a test has its own,
 * empty but for the addresses already looked up, so it neither reads nor writes the real ones.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FIXTURES } from "./web";

const dir = mkdtempSync(path.join(tmpdir(), "seret-test-"));
mkdirSync(path.join(dir, "data"));
const known = path.join(FIXTURES, "geocode-cache.json");
if (existsSync(known)) copyFileSync(known, path.join(dir, "data", "geocode-cache.json"));
process.chdir(dir);
/** Film pages read per house. A few are enough to test how a page is read. */
process.env.PAGE_BUDGET = "4";
process.env.RETRY_MS = "0";
