import { z } from "zod";
import { isRecord, outputPreview, TASK_ID, type ToolCallItemLike } from "./tasks.ts";

export const codemodeCardSchema = z.object({
  code: z.string(),
  status: z.enum(["running", "completed", "failed", "canceled", "background"]),
  output: z.string().optional(),
  error: z.string().optional(),
  taskId: z.string().optional(),
});
export type CodemodeCardData = z.output<typeof codemodeCardSchema>;

function resultText(result: unknown): string | undefined {
  if (typeof result === "string") return result;
  if (!isRecord(result)) return undefined;
  const content = Array.isArray(result.content) ? result.content.flatMap(block =>
    isRecord(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : [],
  ).join("\n") : "";
  return content || [result.output, result.stdout, result.text, result.message].find(
    (value): value is string => typeof value === "string" && value.length > 0,
  ) || (result.structuredContent != null ? JSON.stringify(result.structuredContent, null, 2) : undefined);
}

export function codemodeErrorSummary(error: string): string {
  // CodeMode's execution envelope can include stdout before the actual exception.
  const marker = "\nScript error:\n";
  const start = error.startsWith("Script failed") ? error.lastIndexOf(marker) : -1;
  const diagnostic = start < 0 ? error : error.slice(start + marker.length);
  return diagnostic.trimStart().split(/\r?\n/, 1)[0] || "CodeMode failed";
}

export function recognizeCodemodeCall(item: ToolCallItemLike): CodemodeCardData | undefined {
  const { detail } = item;
  if (item.name !== "codemode" || !isRecord(detail) || detail.type !== "unknown"
    || !isRecord(detail.input) || typeof detail.input.code !== "string") return undefined;

  const result = detail.output;
  const details = isRecord(result) && isRecord(result.details) ? result.details : undefined;
  const taskId = item.status === "completed" && details?.delivery === "background"
    && typeof details.id === "string" && TASK_ID.test(details.id) ? details.id : undefined;
  const status = item.status === "completed" && isRecord(result) && result.isError === true ? "failed"
    : taskId ? "background" : item.status;
  const output = resultText(result);
  const error = status === "failed" ? resultText(item.error) || output || "CodeMode failed" : undefined;
  return {
    code: detail.input.code, status,
    ...(status === "background" ? { taskId } : {}),
    ...(output && output !== error ? { output: outputPreview(output) } : {}),
    ...(error ? { error: outputPreview(error) } : {}),
  };
}
