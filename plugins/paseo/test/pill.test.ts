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

test("composer pill and popover show only running tasks, then disappear on completion", () => {
  const running = task("mt_11111111", "running");
  const history = ["completed", "failed", "cancelled", "waiting", "queued", "outcome_unknown"]
    .map((state, i) => task(`mt_0000000${i}`, state));
  assert.equal(pillPresentation([]).visible, false);
  const byId = new Map<string, TaskSummary>();
  mergeTasks(byId, [running, ...history]);
  const pill = () => pillPresentation([...byId.values()]);
  assert.equal(pill().visible, true);
  assert.equal(pill().label, "1");
  assert.deepEqual(pill().tasks, [running]);
  mergeTasks(byId, [{ ...running, state: "failed", exitCode: 1 }]);
  assert.equal(pill().visible, false);
  assert.deepEqual(pill().tasks, []);
});

test("mergeTasks keeps terminal states protected from late active snapshots", () => {
  const byId = new Map<string, TaskSummary>();
  assert.equal(mergeTasks(byId, [task("mt_11111111", "completed", { endedAt: 20 })]), true);
  assert.equal(mergeTasks(byId, [task("mt_11111111", "running", { command: "npm test" })]), true);
  assert.equal(byId.get("mt_11111111")?.state, "completed");
  assert.equal(byId.get("mt_11111111")?.command, "npm test");
});
