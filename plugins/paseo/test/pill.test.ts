import assert from "node:assert/strict";
import { test } from "node:test";
import { pillPresentation } from "../shared/pill.ts";
import { mergeTasks, type TaskSummary } from "../shared/tasks.ts";

const task = (id: string, state: string, extra: Partial<TaskSummary> = {}): TaskSummary => ({
  id,
  tool: "bash",
  state,
  ...extra,
});

test("composer pill hides with no tasks and surfaces running, failed, and settled summaries", () => {
  assert.deepEqual(pillPresentation([]), {
    visible: false,
    tone: "neutral",
    label: "bg",
    title: "Background tasks",
    activeCount: 0,
    failedCount: 0,
    total: 0,
  });

  const running = pillPresentation([task("mt_11111111", "running"), task("mt_22222222", "completed")]);
  assert.equal(running.visible, true);
  assert.equal(running.tone, "run");
  assert.equal(running.label, "1 running");
  assert.equal(running.title, "1 running · 2 background tasks");

  const failedOnly = pillPresentation([task("mt_11111111", "failed", { exitCode: 1 })]);
  assert.equal(failedOnly.visible, true);
  assert.equal(failedOnly.tone, "bad");
  assert.equal(failedOnly.label, "1 failed");

  const mixedFailed = pillPresentation([
    task("mt_11111111", "completed"),
    task("mt_22222222", "completed", { exitCode: 2 }),
  ]);
  assert.equal(mixedFailed.tone, "bad");
  assert.equal(mixedFailed.label, "2 bg · 1 failed");

  const settledOk = pillPresentation([task("mt_11111111", "completed"), task("mt_22222222", "cancelled")]);
  assert.equal(settledOk.tone, "ok");
  assert.equal(settledOk.label, "2 bg");

  const cancelledOnly = pillPresentation([task("mt_11111111", "cancelled")]);
  assert.equal(cancelledOnly.tone, "neutral");
  assert.equal(cancelledOnly.label, "1 bg");
});

test("mergeTasks keeps terminal states protected from late active snapshots", () => {
  const byId = new Map<string, TaskSummary>();
  assert.equal(mergeTasks(byId, [task("mt_11111111", "completed", { endedAt: 20 })]), true);
  assert.equal(mergeTasks(byId, [task("mt_11111111", "running", { command: "npm test" })]), true);
  assert.equal(byId.get("mt_11111111")?.state, "completed");
  assert.equal(byId.get("mt_11111111")?.command, "npm test");
});
