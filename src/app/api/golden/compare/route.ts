import { z } from "zod";
import { inputSchema } from "@/lib/types";
import { getKey, noStore, readJson } from "@/lib/http";
import { getGoldenQuestion } from "@/lib/golden";
import { compare } from "@/lib/compare";
import { createProvider } from "@/lib/providers";
import { evaluateGoldenCase } from "@/lib/golden-evaluation";

export const runtime = "nodejs";
export const maxDuration = 300;
const requestSchema = z.object({ datasetId: z.string().min(1).max(200), datasetRevision: z.string().min(1).max(200), questionId: z.string().min(1).max(200), input: z.record(z.string(), z.unknown()) });

export async function POST(request: Request) {
  try {
    const key = getKey(request);
    if (!key) return Response.json({ error: "Add your API key in AI connection before running a golden evaluation." }, { status: 401, headers: noStore });
    const raw = requestSchema.safeParse(await readJson(request));
    if (!raw.success) return Response.json({ error: "Select a golden dataset and valid question." }, { status: 400, headers: noStore });
    const context = await getGoldenQuestion(raw.data.datasetId, raw.data.questionId);
    if (context.dataset.revision !== raw.data.datasetRevision) return Response.json({ error: "The golden dataset changed. Reload the page before starting another run." }, { status: 409, headers: noStore });
    const parsed = inputSchema.safeParse({ ...raw.data.input, query: context.question.question, mode: "live" });
    if (!parsed.success) return Response.json({ error: "Choose valid provider models and retrieval settings." }, { status: 400, headers: noStore });
    const provider = createProvider(key, parsed.data, AbortSignal.any([request.signal, AbortSignal.timeout(250000)]));
    if (!provider.judgeGolden) return Response.json({ error: "This provider does not support reference evaluation." }, { status: 501, headers: noStore });
    // Generate both answers before any reference answer enters a provider request.
    const comparison = await compare(parsed.data, provider);
    return Response.json(await evaluateGoldenCase(comparison, context, provider.judgeGolden), { headers: noStore });
  } catch {
    // Never log question text, private references, API keys or provider bodies.
    return Response.json({ error: "The golden evaluation could not be completed. Check the dataset and retry. Any calls already received may be billable." }, { status: 400, headers: noStore });
  }
}
