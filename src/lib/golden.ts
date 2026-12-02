import { readFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { openCorpus } from "./corpus";
import type { GoldenManifest, GoldenQuestionContext } from "./golden-types";

const questionSchema = z.object({ id: z.string().min(1).max(200), question: z.string().min(3).max(2000), referenceAnswer: z.string().min(1).max(50000) });
const datasetSchema = z.object({ id: z.string().min(1).max(200), name: z.string().min(1).max(200), revision: z.string().min(1), sourceFile: z.string().min(1), questionCount: z.number().int().min(1).max(5000), questions: z.array(questionSchema).min(1).max(5000) });
const archiveSchema = z.object({ version: z.literal(1), revision: z.string().min(1), builtAt: z.string().min(1), datasets: z.array(datasetSchema) }).superRefine((archive, context) => {
  if (new Set(archive.datasets.map(dataset => dataset.id)).size !== archive.datasets.length) context.addIssue({ code: "custom", message: "Duplicate dataset IDs" });
  for (const dataset of archive.datasets) {
    if (dataset.questionCount !== dataset.questions.length) context.addIssue({ code: "custom", message: "Question count mismatch" });
    if (new Set(dataset.questions.map(question => question.id)).size !== dataset.questions.length) context.addIssue({ code: "custom", message: "Duplicate question IDs" });
  }
});
type GoldenArchive = z.infer<typeof archiveSchema>;
let loaded: Promise<GoldenArchive> | undefined;

export function parseGoldenArchive(raw: Buffer, keyHex?: string, requireEncrypted = false): GoldenArchive {
  return archiveSchema.parse(JSON.parse(gunzipSync(openCorpus(raw, keyHex, requireEncrypted)).toString("utf8")));
}

async function loadGoldenArchive() {
  const key = process.env.RAG_INDEX_KEY;
  if (process.env.VERCEL && !key) throw Error("GOLDEN_KEY_REQUIRED");
  const filename = key ? "golden-datasets.enc" : "golden-datasets.json.gz";
  loaded ??= readFile(path.join(process.cwd(), "data", filename)).then(raw => parseGoldenArchive(raw, key, Boolean(process.env.VERCEL))).catch(error => { loaded = undefined; throw error; });
  return loaded;
}

export function manifestFromArchive(archive: GoldenArchive): GoldenManifest {
  return { version: archive.version, revision: archive.revision, builtAt: archive.builtAt,
    datasets: archive.datasets.map(({ questions, ...dataset }) => ({ ...dataset, questions: questions.map(({ id, question }) => ({ id, question })) })) };
}

export async function goldenManifest(): Promise<GoldenManifest> { return manifestFromArchive(await loadGoldenArchive()); }

export async function getGoldenQuestion(datasetId: string, questionId: string): Promise<GoldenQuestionContext> {
  const archive = await loadGoldenArchive();
  const dataset = archive.datasets.find(item => item.id === datasetId);
  if (!dataset) throw Error("GOLDEN_DATASET_NOT_FOUND");
  const question = dataset.questions.find(item => item.id === questionId);
  if (!question) throw Error("GOLDEN_QUESTION_NOT_FOUND");
  const { questions: _questions, ...summary } = dataset;
  return { dataset: summary, question: { ...question } };
}
