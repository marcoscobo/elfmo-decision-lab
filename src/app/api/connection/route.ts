import { publicError } from "@/lib/provider";
import { createProvider } from "@/lib/providers";
import { getKey, noStore, readJson } from "@/lib/http";
import { defaultInput, inputSchema, addUsage, type Passage } from "@/lib/types";
import { providerConfigs } from "@/lib/models";
import { cost, PRICING_DATE } from "@/lib/pricing";

export const runtime = "nodejs";
export const maxDuration = 90;
export async function POST(request: Request) {
  try {
    const raw = await readJson(request);
    const parsed = inputSchema.safeParse({ ...defaultInput, decisionModel: undefined, ...(typeof raw === "object" && raw ? raw : {}), mode: "live", query: "What colour is the indicator on the test unit when ready?" });
    if (!parsed.success) return Response.json({ error: "Choose valid models for the selected provider." }, { status: 400, headers: noStore });
    const input = parsed.data;
    const key = getKey(request);
    if (!key) return Response.json({ error: "Enter a valid API key." }, { status: 401, headers: noStore });
    const provider = createProvider(key, input, AbortSignal.any([request.signal, AbortSignal.timeout(75000)]));
    const passage: Passage = { id: "CONNECTION-TEST", documentId: "TEST", filename: "connection-test.txt", title: "Connection test", page: 1, part: 1, collection: "test", text: "The indicator on the fictional test unit is blue when ready.", score: 1, tokens: 15 };
    const [gate, generated] = await Promise.all([provider.assess(input.query, [passage]), provider.generate(input, [passage])]);
    return Response.json({ ok: true, provider: input.provider, decisionService: providerConfigs[input.provider].decisionService, decisionModel: gate.model, generationModel: generated.model, usage: addUsage(gate.usage, generated.usage), costUsd: cost(gate.usage, input.decisionModel, true) + cost(generated.usage, input.generationModel), pricingDate: PRICING_DATE }, { headers: noStore });
  } catch (error) { return Response.json({ error: publicError(error) }, { status: 502, headers: noStore }); }
}
