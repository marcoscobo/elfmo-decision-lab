import { corpusManifest } from "@/lib/rag";
import { noStore } from "@/lib/http";
export const runtime = "nodejs";
export async function GET() {
  try { return Response.json(await corpusManifest(), { headers: noStore }); }
  catch { return Response.json({ error: "The prebuilt document index is unavailable." }, { status: 503, headers: noStore }); }
}
