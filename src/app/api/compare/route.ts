import { compare, preview } from "@/lib/compare";
import { inputSchema } from "@/lib/types";
import { createProvider } from "@/lib/providers";
import { getKey, noStore, readJson } from "@/lib/http";

export const runtime = "nodejs";
export const maxDuration = 300;
export async function POST(request: Request) {
  try {
    const parsed = inputSchema.safeParse(await readJson(request));
    if (!parsed.success) return Response.json({ error: "Enter a question and choose valid provider models and retrieval limits. Initial N must be no greater than maximum N." }, { status: 400, headers: noStore });
    if (parsed.data.mode === "preview") return Response.json(await preview(parsed.data), { headers: noStore });
    const key = getKey(request);
    if (!key) return Response.json({ error: "Add your API key in AI connection to run a live comparison." }, { status: 401, headers: noStore });
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(250000)]);
    return Response.json(await compare(parsed.data, createProvider(key, parsed.data, signal)), { headers: noStore });
  } catch {
    // Never log a request, key, prompt, or upstream error body.
    return Response.json({ error: "The request could not be processed. Check the question, settings and local index." }, { status: 400, headers: noStore });
  }
}
