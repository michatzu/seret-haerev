/**
 * For a monitor outside: 200 while the schedule is fresh and every cinema that is always here is here,
 * 503 with the reason when not. It looks at what this server is actually serving.
 */
import { getData } from "@/lib/data";
import { faults } from "@/lib/status";

export const dynamic = "force-dynamic";

export async function GET() {
  const { snapshot } = await getData();
  const wrong = faults(snapshot);
  return Response.json(
    { ok: !wrong.length, wrong, updated: snapshot.generatedAt },
    { status: wrong.length ? 503 : 200, headers: { "cache-control": "no-store" } },
  );
}
