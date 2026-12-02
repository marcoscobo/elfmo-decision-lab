export type GoldenQuestion = { id: string; question: string; referenceAnswer: string };
export type GoldenDatasetSummary = { id: string; name: string; revision: string; sourceFile: string; questionCount: number };
export type GoldenManifest = { version: number; revision: string; builtAt: string; datasets: (GoldenDatasetSummary & { questions: { id: string; question: string }[] })[] };
export type GoldenQuestionContext = { dataset: GoldenDatasetSummary; question: GoldenQuestion };
