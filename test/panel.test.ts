import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KeybindingsManager, TUI_KEYBINDINGS, visibleWidth } from '@earendil-works/pi-tui';
import { install } from '../src/extension.ts';
import { validateConfig } from '../src/config.ts';
import type { Context, Outcome } from '../src/protocol.ts';
import { TaskRuntime } from '../src/runtime.ts';
import type { Snapshot } from '../src/runtime.ts';
import { FakePi, fixtureBash } from './host.ts';
import { deferred, ok, sleep, until } from './helpers.ts';

test('TUI panel selects, previews, opens full logs, cancels, refreshes and releases resources on close and session shutdown', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const root = mkdtempSync(join(tmpdir(), 'meantime-panel-'));
  const pi = new FakePi();
  const work = deferred<Outcome>();
  let aborts = 0, update: ((text: string) => void) | undefined;
  pi.registerTool({ ...fixtureBash(root), async execute(_id, _args, signal, onUpdate) {
    signal?.addEventListener('abort', () => { aborts++; });
    update = text => onUpdate?.(ok(text).result);
    return (await work.promise).result;
  } });
  const instance = install(pi, { config: validateConfig({ autoDetachMs: 0, explicitDetachMs: 0, shutdownGraceMs: 1 }), connect: () => pi });
  type Factory = Parameters<Context['ui']['custom']>[0];
  type Component = Awaited<ReturnType<Factory>>;
  let panel: Component | undefined, renders = 0, closed = 0;
  const keybindings = new KeybindingsManager(TUI_KEYBINDINGS, { 'tui.select.up': 'w', 'tui.select.down': 's' });
  pi.ctx.ui.custom = async factory => new Promise(resolve => {
    panel = factory({ requestRender() { renders++; } } as Parameters<Factory>[0],
      { fg: (color: string, text: string) => color === 'warning' ? `!${text}` : color === 'muted' ? `~${text}` : text, bold: (text: string) => text } as Parameters<Factory>[1],
      keybindings as unknown as Parameters<Factory>[2], result => { closed++; panel?.dispose?.(); resolve(result); }) as Component;
  });
  const text = () => panel!.render(1000).join('\n');
  const command = (args = '') => pi.commands.get('bg')!(args, pi.ctx);
  try {
    await pi.emit('session_start', { type: 'session_start' });
    // Start times differ so newest-first ordering is deterministic.
    const a = await pi.call('bash', { command: 'first command', __meantime__: 'background' });
    await sleep(2);
    const longCommand = 'npm run integration-tests -- --verbose --timeout=120000';
    const b = await pi.call('bash', { command: longCommand, __meantime__: 'background' });
    const idA = (a.result.details as Snapshot).id, idB = (b.result.details as Snapshot).id;
    const opening = command();
    assert.match(text().split('\n')[0]!, /^meantime\s+!2\/4 running$/);
    assert.ok(text().indexOf(longCommand) < text().indexOf("first command"));
    assert.match(text(), new RegExp(`${idB.slice(3, 7)} · \\d+s$`, 'm'), 'row meta is right-aligned with the short id and time');
    assert.match(text(), /~  no output yet/, 'the preview pane follows the selection without pressing Enter');
    const changedBefore = renders, updateSecond = update!;
    await sleep(2);
    await pi.call('bash', { command: 'third command', __meantime__: 'background' });
    assert.ok(renders > changedBefore, 'runtime changed sink refreshes without a timer tick');
    assert.match(text(), /third command/);
    const beforeOutput = renders;
    updateSecond(`${Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n')}\nlive progress\u001b[2J`);
    assert.equal(renders, beforeOutput, 'producer chunks do not trigger unbounded panel redraws');
    t.mock.timers.tick(1000);
    assert.match(text(), /line 29\n\s+live progress/, 'selection stays on its task when a newer one arrives');
    assert.doesNotMatch(text(), /line 20\b/, 'the preview shows only the newest lines');
    assert.ok(panel!.render(20).every(line => visibleWidth(line) <= 20));
    panel!.handleInput!('\r');
    assert.match(text(), /31 of 31 · following/, 'Enter opens the full log at its tail');
    assert.match(text(), /line 11\b/);
    assert.equal(panel!.capturesViewportInput, true, 'fullscreen passes viewport keys to the open log');
    panel!.handleInput!('\x1b[5~');
    assert.match(text(), /1–20 of 31/);
    panel!.handleInput!('\x1b[6~');
    assert.match(text(), /following/);
    panel!.handleInput!('g');
    assert.match(text(), /1–20 of 31/);
    assert.match(text(), /line 0\b/);
    updateSecond(`${Array.from({ length: 33 }, (_, i) => `line ${i}`).join('\n')}\nlive progress`);
    t.mock.timers.tick(1000);
    assert.match(text(), /1–20 of 34/, 'a scrolled-up log stays put while output grows');
    panel!.handleInput!('G');
    assert.match(text(), /following/);
    panel!.handleInput!('\x1b[103u');
    assert.match(text(), /1–20 of 34/, 'Kitty CSI-u g jumps to the top');
    panel!.handleInput!('G');
    assert.ok(panel!.render(20).every(line => visibleWidth(line) <= 20));
    panel!.handleInput!('\u001b');
    assert.match(text().split('\n')[0]!, /running/, 'Esc returns from the log to the list');
    assert.equal(panel!.capturesViewportInput, false);
    panel!.handleInput!('c');
    assert.equal(aborts, 0, 'a single c only arms');
    assert.match(text(), new RegExp(`Press c again to cancel ${idB}`));
    panel!.handleInput!('j');
    panel!.handleInput!('k');
    panel!.handleInput!('w');
    assert.match(text().split('\n').find(line => line.includes('▎')) ?? '', /third command/, 'configured tui.select.up moves the selection');
    panel!.handleInput!('s');
    assert.match(text().split('\n').find(line => line.includes('▎')) ?? '', /npm run integration-tests/, 'configured tui.select.down moves it back');
    assert.match(text(), /w\/s select/, 'footer hints follow the configured keys');
    panel!.handleInput!('c');
    assert.equal(aborts, 0, 'moving disarms');
    panel!.handleInput!('c');
    assert.equal(aborts, 1);
    assert.match(text(), /!●.*cancelling/, 'cancellation request keeps the running row with a warning glyph');
    assert.match(text(), new RegExp(`Cancellation requested for ${idB}`));
    const cancel = t.mock.method(TaskRuntime.prototype, 'cancel', () => { throw new Error('Recovered task has no live local controller'); });
    panel!.handleInput!('c'); panel!.handleInput!('c');
    assert.match(text(), /Recovered task has no live local controller/);
    cancel.mock.restore();
    panel!.handleInput!('\x03'); await opening;
    assert.equal(closed, 1, 'Ctrl+C closes the panel instead of being swallowed');
    let before = renders;
    t.mock.timers.tick(2000); assert.equal(renders, before, 'closed panel has no timer');
    work.resolve(ok('recent output'));
    await until(() => (instance.inspect() as { tasks: Snapshot[] }).tasks.every(task => !task.localRunning));
    assert.equal(renders, before, 'closed panel has no changed sink listener');
    await until(() => pi.notifications.length === 1);
    assert.match(pi.notifications[0]!.content, new RegExp(`${idB} · completed`));
    assert.equal((instance.inspect() as { tasks: Snapshot[] }).tasks.find(task => task.id === idB)!.state, 'completed');

    await command('status');
    assert.equal(closed, 1);
    assert.match(pi.uiMessages.at(-1)!, /Use \/meantime \[detach\|rescan\|cancel <id>\]/);
    const reopened = command();
    assert.match(text(), /recent output/);
    assert.match(text(), /✓/, 'the cooperatively cancelled task settles with the completed glyph');
    await sleep(10); assert.equal(pi.notifications.length, 1);
    panel!.handleInput!('\u001b'); await reopened;
    assert.equal(closed, 2);

    const stopped = command();
    await pi.emit('session_shutdown', { type: 'session_shutdown' }); await stopped;
    assert.equal(closed, 3);
    before = renders; t.mock.timers.tick(2000);
    assert.equal(renders, before, 'session stop closes the open panel and its timer');
  } finally {
    work.resolve(ok()); await instance.dispose(); rmSync(root, { recursive: true, force: true });
  }
});

for (const mode of ['print', 'json'] as const) test(`${mode} bare command lists every task, never opens custom UI`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'meantime-text-'));
  const pi = new FakePi('A', mode);
  const work = deferred<Outcome>();
  pi.registerTool({ ...fixtureBash(root), async execute() { return (await work.promise).result; } });
  const instance = install(pi, { config: validateConfig({ explicitDetachMs: 0 }), connect: () => pi });
  try {
    await pi.emit('session_start', { type: 'session_start' });
    await pi.commands.get('meantime')!('', pi.ctx);
    assert.equal(pi.uiMessages.at(-1), 'Current session tasks (none):\n\nCancel: /meantime cancel <id>; output: ask meantime(action="wait", ids=[...]).\nManaged tools: 1; warnings: 0.');
    pi.ctx = { ...pi.ctx, mode: 'rpc' };
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const result = await pi.call('bash', { command: `printf task-${i}`, __meantime__: 'background' });
      ids.push((result.result.details as Snapshot).id);
    }
    pi.ctx = { ...pi.ctx, mode };
    await pi.commands.get('meantime')!('', pi.ctx);
    assert.match(pi.uiMessages.at(-1)!, /Current session tasks 4:/);
    for (const id of ids) assert.ok(pi.uiMessages.at(-1)!.includes(id));
    assert.doesNotMatch(pi.uiMessages.at(-1)!, /More:/);
  } finally { work.resolve(ok()); await instance.dispose(); rmSync(root, { recursive: true, force: true }); }
});
