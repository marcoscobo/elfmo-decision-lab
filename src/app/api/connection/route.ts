import { createLiveProvider, publicError } from "@/lib/provider";
import { getKey, noStore, readJson } from "@/lib/http";
import { defaultInput, modelIds, addUsage, type Passage } from "@/lib/types";
import { cost, PRICING_DATE } from "@/lib/pricing";
import { z } from "zod";

export const runtime = "nodejs";
export const maxDuration = 90;
export async function POST(request: Request) {
  try {
    const { generationModel } = z.object({ generationModel: z.enum(modelIds) }).parse(await readJson(request));
    const key = getKey(request);
    if (!key) return Response.json({ error: "Enter a valid API key." }, { status: 401, headers: noStore });
    const provider = createLiveProvider(key, AbortSignal.any([request.signal, AbortSignal.timeout(75000)]));
    const passage: Passage = { id: "CONNECTION-TEST", documentId: "TEST", filename: "connection-test.txt", title: "Connection test", page: 1, part: 1, collection: "test", text: "The indicator on the fictional test unit is blue when ready.", score: 1, tokens: 15 };
    const input = { ...defaultInput, generationModel, mode: "live" as const, query: "What colour is the indicator on the test unit when ready?" };
    const [gate, generated] = await Promise.all([provider.assess(input.query, [passage]), provider.generate(input, [passage])]);
    return Response.json({ ok: true, decisionModel: gate.model, generationModel: generated.model, usage: addUsage(gate.usage, generated.usage), costUsd: cost(gate.usage, "gpt-6-luna", true) + cost(generated.usage, generationModel), pricingDate: PRICING_DATE }, { headers: noStore });
  } catch (error) { return Response.json({ error: publicError(error) }, { status: 502, headers: noStore }); }
}
