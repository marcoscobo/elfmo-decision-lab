import type { SourceLocation } from "./types";

export function sourceLocation(source: SourceLocation): string {
  if (source.format && source.format !== "pdf") {
    return source.lineStart ? `Lines ${source.lineStart}–${source.lineEnd ?? source.lineStart}` : source.format.toUpperCase();
  }
  return `PDF page ${source.page ?? 1}`;
}
