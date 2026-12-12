import assert from 'node:assert/strict';
import { test } from 'node:test';
import { install } from '../src/extension.ts';
import { validateConfig } from '../src/config.ts';
import { elapsedText, formatDuration, renderCompletion, renderMeantimeCall, renderTaskResult, ruleLit, RULE_TICKS, stateGlyph } from '../src/render.ts';
import type { TaskDisplay } from '../src/render.ts';
import { FakePi } from './host.ts';
const plain = { fg: (_c: string, text: string) => text, bg: (_c: string, text: string) => text, bold: (text: string) => text };
const render = (component: { render(width: number): readonly string[] } | undefined, width = 100) => component?.render(width).map(line => line.trimEnd()).join('\n').trim() ?? '';
const done: TaskDisplay = { id: 'mt_a1b2c3d4', tool: 'bash', state: 'completed', command: 'npm test', createdAt: 1000, endedAt: 73000, exitCode: 0, output: '✔ all passed', outputTail: '✔ all passed', outputPath: '/tmp/result.log' };
const running: TaskDisplay = { id: 'mt_deadbeef', tool: 'bash', state: 'running', command: 'npm watch' };
const result = (details: unknown, action = 'list', expanded = false, isPartial = false) => render(renderTaskResult({ content: [], details }, { expanded, isPartial }, plain, { args: { action } }, false));

test('collapsed task inventory previews newest active work and reports every hidden task', () => {
  const tasks = Array.from({ length: 5 }, (_, i) => ({ ...running, id: `mt_${i}`, command: `task-${i}`, createdAt: i }));
  const text = result({ tasks, total: 12, remainingCount: 7 });
  assert.deepEqual([...text.matchAll(/^● (task-\d+)/gm)].map(m => m[1]), ['task-4', 'task-3', 'task-2']);
  assert.match(text, /\+9 more/);
  const expanded = result({ tasks, total: 12, remainingCount: 7 }, 'list', true);
  for (const task of tasks) assert.ok(expanded.includes(task.command));
  assert.match(expanded, /\+7 more/);
  assert.match(result({ tasks: [{ ...done, command: 'older', endedAt: 10 }, { ...done, command: 'recent', endedAt: 20 }] }), /✓ recent/);
});
test('wait-all renders the supplied current pending count with task rows', () => {
  const text = result({ waitAll: true, pendingCount: 3, tasks: [running] }, 'wait');
  assert.match(text, /^wait all · 3 pending/);
  assert.match(text, /● npm watch/);
});

test('state glyphs distinguish outcomes and active states', () => {
  assert.deepEqual(['running', 'waiting', 'cancel_requested', 'completed', 'failed', 'cancelled', 'outcome_unknown'].map(state => stateGlyph(plain, state)), ['●', '●', '●', '✓', '✕', '⊘', '?']);
});
test('durations use seconds, minutes and hours without inventing recovered runtime', () => {
  assert.deepEqual([42, 72, 3720].map(formatDuration), ['42s', '1m12s', '1h02m']);
  assert.equal(elapsedText({ ...running, state: 'outcome_unknown', createdAt: 1 }), '');
});
test('completion and list cards retain task identity and output in expanded details', () => {
  const collapsedCard = render(renderCompletion({ details: { tasks: [done] } }, { expanded: false }, plain));
  assert.match(collapsedCard, /✓ npm test  1m12s\n  ┿/);
  assert.ok(!collapsedCard.includes('✔ all passed'), 'collapsed rows stay two lines; output stays behind expand');
  const expanded = render(renderCompletion({ details: { tasks: [done] } }, { expanded: true }, plain));
  for (const text of [done.id, done.command!, done.outputPath!, done.output!]) assert.ok(expanded.includes(text));
  assert.equal(renderCompletion({}, {}, plain), undefined);
});
test('call headers summarize actions and ids', () => {
  assert.equal(render(renderMeantimeCall({ action: 'wait', ids: [done.id], timeout: 30 }, plain)), 'meantime wait · 30s');
});
test('installed handle renderer uses the configured timeout and distinct detach reasons', () => {
  const pi = new FakePi(), app = install(pi, { config: validateConfig({ autoDetachMs: 120000 }), connect: () => pi });
  const renderer = pi.renderers[0]!('meantime', () => undefined)!;
  for (const [reason, suffix] of [['timeout', ' (120s timeout)'], ['shortcut', ' (manual detach)'], ['steer', ' (steered)'], ['explicit', '']]) {
    const text = render(renderer.renderResult!({ content: [], details: { ...running, delivery: 'background', createdAt: 1, detachReason: reason } }, { expanded: false, isPartial: false }, plain as never, {} as never));
    assert.equal(text, `● running in background${suffix}`);
  }
  void app.dispose();
});
test('pending siblings render alongside settled rows under the wait status', () => {
  const text = result({ tasks: [done], pending: [running], waitOutcome: 'timeout', waitedMs: 72000, timeoutMs: 72000, waitStartedAt: 1000 }, 'wait');
  for (const fragment of ['● npm watch', 'still running']) assert.ok(text.includes(fragment), fragment);
  assert.match(text, /^✓ npm test {2}\S+$/m, 'batch rows keep their own duration');
  assert.match(text, /^still running\n {2}[┿━┼─]+\n✓/, 'the batch has one rule, under its title');
  assert.equal(text.match(/^ {2}[┿━┼─]+$/gm)?.length, 1, 'rows carry no rules of their own');
  assert.match(result({ tasks: [done], waitOutcome: 'timeout', waitedMs: 72000 }, 'wait', true), /✔ all passed/);
  const stopped = result({ tasks: [running], waitOutcome: 'interrupted', waitedMs: 2000 }, 'wait');
  assert.match(stopped, /^● npm watch {2}stopped · 2s$/m, 'one waited task is one row');
});
test('waiting and cancellation requests have readable active state labels', () => {
  assert.match(result({ tasks: [{ ...running, state: 'waiting' }] }), /waiting/);
  const text = result({ tasks: [{ ...running, state: 'cancel_requested' }] }, 'cancel', true);
  assert.match(text, /cancelling/);
  assert.match(text, /cancel requested/);
  assert.match(result({ tasks: [{ ...done, state: 'cancelled', cancelRequestedAt: 1 }] }, 'cancel', true), /⊘ npm test/);
});
test('collapsed commands advertise hidden lines and expanded commands preserve the whole script', () => {
  const command = 'printf first\n  printf second\n' + 'long argument '.repeat(30);
  const task = { ...done, command };
  assert.match(result({ tasks: [task] }), /\+2 lines/);
  const expanded = render(renderTaskResult({ content: [], details: { tasks: [task] } }, { expanded: true }, plain, { args: { action: 'wait' } }, false), 1000);
  for (const line of command.split('\n')) assert.ok(expanded.includes(line.trimEnd()));
  assert.match(result({ tasks: [{ ...done, command: 'argument '.repeat(80) }] }), /…/);
});
test('existing non-shell code and args provide titles and complete details', () => {
  for (const fields of [{ tool: 'codemode', command: undefined, args: { code: 'const x = 1;\nreturn x;' } }, { tool: 'square', command: undefined, args: { square: 'fixture-square' } }]) {
    const text = result({ tasks: [{ ...done, ...fields }] }, 'wait', true);
    assert.ok(text.includes(fields.tool));
    for (const line of (fields.args.code ?? 'fixture-square').split('\n')) assert.ok(text.includes(line));
  }
});
test('list pagination and notification failures remain actionable', () => {
  const text = result({ tasks: [done], total: 31, remainingCount: 24, next_offset: 7 }, 'list', true);
  assert.match(text, /\+24 more/);
  const notified = result({ tasks: [{ ...done, notification: 'failed', notificationError: 'Delivery retry exhausted' }] }, 'wait', true);
  assert.match(notified, /Delivery retry exhausted/);
});
test('streaming waits retain bounded latest output and progress fallback', () => {
  const tail = Array.from({ length: 25 }, (_, i) => `live ${i + 1}`).join('\n');
  const collapsed = result({ tasks: [{ ...running, outputTail: tail }] }, 'wait', false, true);
  assert.ok(!collapsed.includes('live 25'), 'collapsed wait rows stay two lines; the stream stays behind expand');
  assert.ok(result({ tasks: [{ ...running, outputTail: tail }] }, 'wait', true, true).includes(tail.split('\n').map(line => `  ${line}`).join('\n')));
  assert.match(result({ tasks: [{ ...running, progress: 'latest update' }] }, 'wait', true, true), /latest update/);
});
test('the time rule shares the Paseo log scale: a minute reads, ten minutes half, two hours full', () => {
  assert.equal(ruleLit(undefined), 0);
  assert.equal(ruleLit(0), 1);
  assert.equal(ruleLit(60), 5);
  assert.equal(ruleLit(600), 16);
  assert.equal(ruleLit(2 * 3600), RULE_TICKS);
  assert.equal(ruleLit(48 * 3600), RULE_TICKS);
});
test('a lone wait row counts down, then says still running with a full window', () => {
  assert.match(result({ tasks: [running], timeoutMs: 90_000, waitStartedAt: Date.now() - 18_000 }, 'wait', false, true), /● npm watch {2}1m12s left/);
  const text = result({ tasks: [running], waitOutcome: 'timeout', waitedMs: 90_000, timeoutMs: 90_000, waitStartedAt: Date.now() - 90_000 }, 'wait');
  assert.match(text, /● npm watch {2}still running/);
  const rule = text.split('\n').find(line => line.includes('━'))!;
  assert.ok(rule && !rule.includes('─'), 'a task still running at timeout fills the whole window');
});
test('a task settled mid-wait freezes its window rule where it ended', () => {
  const start = 1_000_000_000_000;
  const task = { ...done, createdAt: start - 10_000, endedAt: start + 45_000 };
  const text = result({ tasks: [task], waitedMs: 60_000, timeoutMs: 90_000, waitStartedAt: start }, 'wait');
  const rule = text.split('\n').find(line => line.includes('━') || line.includes('┿'))!;
  assert.equal([...rule].filter(cell => cell === '━' || cell === '┿').length, 16, '45s of a 90s window lights half');
});
test('list headings count by glyph and omit zero groups', () => {
  const tasks = [
    { ...done, id: 'mt_00000001' }, { ...done, id: 'mt_00000002' }, { ...done, id: 'mt_00000003' },
    { ...done, id: 'mt_00000004', state: 'failed', exitCode: 1 },
    { ...running, id: 'mt_00000005' }, { ...running, id: 'mt_00000006' },
  ];
  const text = result({ tasks }, 'list');
  assert.match(text, /meantime list ● 2 · ✕ 1 · ✓ 3/);
  assert.ok(!text.includes('⊘'));
});
test('text-only errors and terminal sanitization remain readable', () => {
  assert.equal(render(renderTaskResult({ content: [{ type: 'text', text: 'Unknown task' }] }, { expanded: false }, plain, { args: { action: 'wait' } }, false)), 'Unknown task');
  assert.match(result({ tasks: [{ ...done, command: 'printf \u001b[2JSAFE' }] }), /printf SAFE/);
});
