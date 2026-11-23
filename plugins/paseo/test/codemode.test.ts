import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCodemodeSource } from "../client/codemode-source.ts";
import { codemodeCardSchema, codemodeErrorSummary, recognizeCodemodeCall } from "../shared/codemode.ts";
import { foldTimeline, type ToolCallItemLike } from "../shared/tasks.ts";

const code = 'const doc = await tools.read({ path: "README.md" });\ntext(doc);\n';
const text = (value: string) => ({ type: "text", text: value });
const running: ToolCallItemLike = {
  type: "tool_call", name: "codemode", status: "running",
  detail: { type: "unknown", input: { code }, output: null },
};
const result = (output: unknown) => ({ type: "unknown", input: { code }, output });

test("projects the exact source from invocation and keeps foreground output separate", () => {
  assert.deepEqual(codemodeCardSchema.parse(recognizeCodemodeCall(running)), { code, status: "running" });
  const detail = result({ content: [text("one"), text("two")], details: { calls: [] } });
  assert.deepEqual(recognizeCodemodeCall({ ...running, status: "completed", detail }), {
    code, status: "completed", output: "one\ntwo",
  });
  assert.equal(recognizeCodemodeCall({ ...running, name: "other" }), undefined);
  assert.equal(recognizeCodemodeCall({ ...running, detail: { type: "unknown", input: null } }), undefined);
});

test("exposes failure without repeating the same result under Output", () => {
  const error = { content: [text("TypeError: invalid argument")] };
  assert.deepEqual(recognizeCodemodeCall({ ...running, status: "failed", error, detail: result(error) }), {
    code, status: "failed", error: "TypeError: invalid argument",
  });
});

test("formats async-body JavaScript without touching the options directive or shell literal", () => {
  const directive = '// @options: {"timeout_ms": 25000}';
  const command = String.raw`"printf '%s\\n' 'a  b'; pwd"`;
  const source = `${directive}\nreturn await tools.bash({command:${command},timeout:25}).then(text);\n`;
  const formatted = formatCodemodeSource(source, true);
  assert.ok(formatted.startsWith(`${directive}\nreturn await tools.bash({\n`));
  assert.ok(formatted.includes(`  command: ${command},\n  timeout: 25`));
  assert.equal(formatCodemodeSource("const broken = {", true), "const broken = {");
});

test("summarizes a failed execution with the diagnostic, not the outer envelope", () => {
  const error = "Script failed\nWall time 0.1 seconds\nOutput:\npartial output\n"
    + "\nScript error:\nError: ENOENT: no such file or directory\n\nTool calls made before the failure";
  assert.equal(codemodeErrorSummary(error), "Error: ENOENT: no such file or directory");
  assert.equal(codemodeErrorSummary("TypeError: invalid argument\nstack"), "TypeError: invalid argument");
});

test("a detached CodeMode return is a background handle, not a finished task", () => {
  const id = "mt_a1b2c3d4";
  const output = `Meantime ${id} running in background.`;
  const item: ToolCallItemLike = {
    ...running, status: "completed", detail: result({
      content: [text(output)], details: { id, tool: "codemode", state: "running", delivery: "background" },
    }),
  };
  assert.deepEqual(recognizeCodemodeCall(item), { code, status: "background", taskId: id, output });
  assert.equal(foldTimeline([{ item }])[0]?.id, id);
});
