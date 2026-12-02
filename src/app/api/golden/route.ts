import { goldenManifest } from "@/lib/golden";
import { noStore } from "@/lib/http";

export const runtime = "nodejs";
export async function GET() {
  try { return Response.json(await goldenManifest(), { headers: noStore }); }
  catch { return Response.json({ error: "The private golden datasets are unavailable. Prepare them from the datasets folder before running evaluations." }, { status: 503, headers: noStore }); }
}
