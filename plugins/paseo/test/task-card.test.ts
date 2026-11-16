import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { build } from "esbuild";

const bundle = await build({ stdin: { contents: `
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MeantimeTaskCard, ListCard} from './client/task-card.tsx';
import {TaskLine} from './client/task-view.tsx';
const theme = {colors:{surface0:'#fff',surface1:'#f4f5f4',foreground:'#111',foregroundMuted:'#777',border:'#ccc',statusWarning:'#b7791f',statusDanger:'#c2412d'}};
const layout = {compact:true,platform:'web'};
export function render(data) {
 return renderToStaticMarkup(<MeantimeTaskCard item={{data}} theme={theme} layout={layout}/>);
}
// The list card answers collapsed; this renders its pressed-open state.
export function renderList(data, openTask = false) {
 return renderToStaticMarkup(<ListCard data={data} colors={theme.colors} layout={layout} defaultOpen openTask={openTask}/>);
}
// Node renders statically: no press can be dispatched, so the same row is
// rendered in its expanded state to exercise the inline drawer.
export function renderLine(task) {
 return renderToStaticMarkup(<TaskLine task={task} colors={theme.colors} layout={layout} defaultOpen/>);
}`, loader: "tsx", resolveDir: new URL("..", import.meta.url).pathname },
  bundle: true, write: false, platform: "node", format: "cjs", alias: { "react-native": "react-native-web" },
  plugins: [{ name: "host-rn-stub", setup(b) {
    b.onResolve({ filter: /^@getpaseo\/plugin\/client\/react-native$/ }, () => ({ path: new URL("./stubs/paseo-react-native.js", import.meta.url).pathname }));
  }}],
  define: { "process.env.NODE_ENV": '"production"' } });
// Bundled CJS keeps React's node builtins available without writing build artifacts.
const { createRequire } = await import("node:module");
const module = { exports: {} as {
  render?: (data: unknown) => string;
  renderList?: (data: unknown, openTask?: boolean) => string;
  renderLine?: (task: unknown) => string;
} };
new Function("require", "module", "exports", bundle.outputFiles[0]!.text)(createRequire(import.meta.url), module, module.exports);
const render = module.exports.render!;
const renderList = module.exports.renderList!;
const renderLine = module.exports.renderLine!;

test("collapsed inventory previews work while retaining the real hidden count", () => {
  const tasks = Array.from({ length: 5 }, (_, i) => ({ id: `mt_${i}`, state: "running", command: `work${i}`, createdAt: i }));
  const text = render({ source: "meantime", action: "list", tasks, total: 12, remainingCount: 7 }).replace(/<[^>]*>/g, " ");
  assert.deepEqual([...text.matchAll(/work\d/g)].map(m => m[0]), ["work4", "work3", "work2"]);
  assert.ok(text.includes("+9 more"));
  const finished = render({ source: "meantime", action: "list", tasks: [
    { id: "mt_11111111", state: "completed", command: "older", endedAt: 10 },
    { id: "mt_22222222", state: "failed", command: "recent", endedAt: 20 },
  ] });
  assert.match(finished, /recent/);
  assert.match(finished, /\+1\b/);
});
test("wait-all retains its observed count and target rows together", () => {
  const html = render({ source: "meantime", action: "wait", waitAll: true, pendingCount: 2,
    tasks: [{ id: "mt_11111111", tool: "codemode", args: { code: "return 42;" }, state: "running" }] });
  assert.match(html, /meantime/);
  assert.match(html, / wait all/);
  assert.match(html, /2 pending/);
  assert.match(html, /codemode/);
});

test("wait cards retain every supplied target and its outcome", () => {
  const html = render({ source: "meantime", action: "wait", tasks: [
    { id: "mt_a1b2c3d4", state: "completed", command: "npm test", exitCode: 0 },
    { id: "mt_deadbeef", state: "failed", command: "make test", exitCode: 2 },
  ] });
  assert.match(html, /npm/);
  assert.match(html, /make/);
  assert.match(html, />exit 2</);
});
test("wait-all shows the supplied task count and an empty list remains an answer", () => {
  assert.match(render({ source: "meantime", action: "wait", tasks: [], waitAll: true, pendingCount: 0 }), /no pending tasks/);
  const empty = render({ source: "meantime", action: "list", tasks: [] });
  assert.match(empty, /meantime/);
  assert.match(empty, / list/);
  assert.match(empty, /no tasks/);
});
test("collapsed lists summarize active and total counts including inactive and single-task pages", () => {
  const tasks = [
    { id: "mt_11111111", state: "queued" }, { id: "mt_22222222", state: "waiting" },
    { id: "mt_33333333", state: "completed" }, { id: "mt_44444444", state: "failed" },
    { id: "mt_55555555", state: "cancelled" },
  ];
  const html = render({ source: "meantime", action: "list", tasks });
  // Counts, not wording: the label text is copy and stays free to change.
  const text = html.replace(/<[^>]*>/g, " ");
  for (const n of [2, 5]) assert.match(text, new RegExp(`\\b${n} \\S`));
  const single = render({ source: "meantime", action: "list", tasks: [tasks[2]] }).replace(/<[^>]*>/g, " ");
  for (const n of [0, 1]) assert.match(single, new RegExp(`\\b${n} \\S`));
});
test("opened list rows expose task details and remaining count", () => {
  const html = renderList({ source: "meantime", action: "list", tasks: [
    { id: "mt_deadbeef", state: "failed", command: "make test", output: "failure output" },
  ], total: 25, remainingCount: 24 }, true);
  for (const text of ["mt_deadbeef", "failure output", "+24 more"]) assert.ok(html.includes(text));
});
test("a launch receipt names the started observation", () => {
  assert.match(render({ source: "handle", tasks: [{ id: "mt_deadbeef", state: "running", command: "npm test" }] }), />started</);
});
test("opening a task exposes complete command, output and identity together", () => {
  const command = "const x = 1;\nreturn x;";
  const html = renderLine({ id: "mt_deadbeef", tool: "codemode", args: { code: command }, state: "completed", output: "result 1", outputPath: "/tmp/result.log" });
  for (const text of [command, "result 1", "mt_deadbeef", "/tmp/result.log"]) assert.ok(html.includes(text));
});
test("task output selects final result, then tail, then progress", () => {
  for (const fields of [{ output: "chosen", outputTail: "tail" }, { outputTail: "chosen", progress: "progress" }, { progress: "chosen" }]) {
    assert.match(renderLine({ id: "mt_deadbeef", state: "running", ...fields }), /chosen/);
  }
});
test("wait cards speak for the wait: one row alone, a lampless title over batches", () => {
  const running = { id: "mt_22222222", state: "running", command: "npm watch", createdAt: 0 };
  const strip = (html: string) => html.replace(/<[^>]*>/g, "");
  assert.match(strip(render({ source: "meantime", action: "wait", waitOutcome: "timeout", waitedSeconds: 90, tasks: [running] })), /still running/);
  const stopped = strip(render({ source: "meantime", action: "wait", waitOutcome: "interrupted", waitedSeconds: 45, tasks: [running] }));
  assert.match(stopped, /stopped · 0:45/);
  assert.doesNotMatch(stopped, /meantime wait|waited/);
  const done = strip(render({ source: "meantime", action: "wait", waitStartedAt: 0, waitTimeoutSeconds: 90, waitedSeconds: 3, tasks: [{ ...running, state: "completed", endedAt: 3000 }] }));
  assert.match(done, /✓/);
  assert.doesNotMatch(done, /0:03/, "the task's own time lives in the drawer");
  const batch = strip(render({ source: "meantime", action: "wait", waitOutcome: "interrupted", waitedSeconds: 72, tasks: [
    { id: "mt_11111111", state: "completed", command: "echo done", createdAt: 0, endedAt: 3000 }, running] }));
  assert.match(batch, /meantime wait/);
  assert.match(batch, /stopped · 1:12/);
});
test("actual call errors remain readable call-error cards", () => {
  assert.match(render({ source: "meantime", tasks: [], call: "meantime cancel", error: "cancel requires ids" }), /cancel requires ids/);
});
