/**
 * One-off: removes the three codes left over from testing the sync feature, and nothing else. Each is
 * deleted only while it still holds the single made-up film it was tested with. Goes in the next commit.
 */
import { kvDelete, kvGet, kvReady } from "@/lib/kv";

const TESTS: Record<string, string> = { "4829": "סרט א", "מראה-7888": "בדיקה", "עוגה-בצל-קיפוד-200": "בדיקה" };

export async function POST() {
  if (!kvReady()) return Response.json({ error: "unavailable" }, { status: 503 });
  const done: Record<string, string> = {};
  for (const [code, title] of Object.entries(TESTS)) {
    const raw = await kvGet(`sync:${code}`);
    if (!raw) { done[code] = "absent"; continue; }
    const films = Object.values((JSON.parse(raw) as { films?: Record<string, { title?: string }> }).films ?? {});
    if (films.length !== 1 || films[0].title !== title) { done[code] = "kept: not the test list"; continue; }
    done[code] = (await kvDelete(`sync:${code}`)) === 1 ? "deleted" : "absent";
  }
  return Response.json(done);
}
