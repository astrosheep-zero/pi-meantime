import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { test } from 'node:test';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import type { AssistantMessage, ToolCall } from '@earendil-works/pi-ai';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/compat';
import { install } from '../src/extension.ts';
import { validateConfig } from '../src/config.ts';
import type { Snapshot } from '../src/runtime.ts';
import { deferred } from './helpers.ts';

interface TurnPlan {
  beforeEmit?(context: { messages: readonly unknown[] }): Promise<void> | void;
  calls?: ToolCall[] | ((context: { messages: readonly unknown[] }) => ToolCall[]);
}

async function setupSdk(plans: TurnPlan[], opts: { steerGraceMs?: number; afterInstall?(pi: ExtensionAPI): void } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'meantime-steer-sdk-'));
  const gates = new Map<string, ReturnType<typeof deferred<void>>>();
  const starts = new Map<string, ReturnType<typeof deferred<void>>>();
  const signals = new Map<string, AbortSignal | undefined>();
  const seenContexts: unknown[][] = [];
  const errors: unknown[] = [];
  let plugin: ReturnType<typeof install> | undefined;
  let turn = 0;

  const gate = (key: string) => {
    const d = deferred<void>();
    const s = deferred<void>();
    gates.set(key, d);
    starts.set(key, s);
    return { gate: d, started: s };
  };

  const settings = SettingsManager.inMemory({
    defaultTools: ['slow_work', 'seq_step'],
    compaction: { enabled: false },
    retry: { enabled: false },
  });
  const loader = new DefaultResourceLoader({
    cwd: root, agentDir: root, settingsManager: settings,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
    extensionFactories: [pi => {
      pi.registerProvider('steer-fixture', {
        api: 'openai-completions', baseUrl: 'https://fixture.invalid', apiKey: 'offline',
        models: [{ id: 'fixture', name: 'fixture', reasoning: false, input: ['text'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 1024 }],
        streamSimple(model, context, options) {
          const plan = plans[turn++];
          seenContexts.push([...context.messages]);
          const stream = createAssistantMessageEventStream();
          void (async () => {
            await plan?.beforeEmit?.(context);
            const calls = typeof plan?.calls === 'function' ? plan.calls(context) : (plan?.calls ?? []);
            const message: AssistantMessage = {
              role: 'assistant', api: model.api, provider: model.provider, model: model.id,
              content: calls.length ? calls : [{ type: 'text', text: 'done' }],
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
              stopReason: options?.signal?.aborted ? 'aborted' : calls.length ? 'toolUse' : 'stop',
              timestamp: Date.now(),
            };
            stream.push({ type: 'start', partial: message });
            for (const [contentIndex, toolCall] of calls.entries()) {
              stream.push({ type: 'toolcall_start', contentIndex, partial: message });
              stream.push({ type: 'toolcall_end', contentIndex, toolCall, partial: message });
            }
            stream.push({ type: 'done', reason: calls.length ? 'toolUse' : 'stop', message });
            stream.end();
          })().catch(error => { errors.push(error); stream.end(); });
          return stream;
        },
      });
      pi.registerTool({
        name: 'slow_work', label: 'Slow', description: 'Gated managed tool',
        parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } as never,
        async execute(_id, args, signal) {
          const key = String((args as { key: string }).key);
          signals.set(key, signal);
          starts.get(key)?.resolve();
          await gates.get(key)?.promise;
          return { content: [{ type: 'text', text: `done:${key}` }], details: { key } };
        },
      });
      pi.registerTool({
        name: 'seq_step', label: 'Sequential', description: 'Gated sequential tool',
        executionMode: 'sequential',
        parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } as never,
        async execute(_id, args) {
          const key = String((args as { key: string }).key);
          starts.get(key)?.resolve();
          await gates.get(key)?.promise;
          return { content: [{ type: 'text', text: `seq:${key}` }], details: { key } };
        },
      });
      plugin = install(pi, {
        config: validateConfig({
          autoDetachMs: 0,
          explicitDetachMs: 0,
          notifyDebounceMs: 5000,
          shutdownGraceMs: 15,
          steerGraceMs: opts.steerGraceMs ?? 30_000,
        }),
      });
      opts.afterInstall?.(pi);
    }],
  });

  await loader.reload();
  assert.deepEqual(loader.getExtensions().errors, []);
  const modelRuntime = await ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath: join(root, 'models.json') });
  const { session } = await createAgentSession({
    cwd: root, agentDir: root, resourceLoader: loader, settingsManager: settings,
    sessionManager: SessionManager.create(root, join(root, 'sessions')), modelRuntime,
  });
  await session.bindExtensions({ mode: 'rpc', onError: error => { errors.push(error); } });
  await session.setModel(modelRuntime.getModel('steer-fixture', 'fixture')!);

  const toolResult = (callId: string) =>
    [...session.messages].reverse().find(m => m.role === 'toolResult' && m.toolCallId === callId) as
      | { content: { type: string; text?: string }[]; details?: Record<string, unknown> }
      | undefined;
  const tasks = () => (plugin!.inspect() as { tasks: Snapshot[] }).tasks;

  async function close() {
    for (const d of gates.values()) d.resolve();
    try { await session.abort(); await plugin?.dispose(); }
    finally { session.dispose(); rmSync(root, { recursive: true, force: true }); }
  }

  return { session, gate, gates, starts, signals, seenContexts, errors, toolResult, tasks, close };
}

test('real SDK: input handled by a later extension never detaches the foreground call', async () => {
  const h = await setupSdk([{ calls: [{ type: 'toolCall', id: 'held', name: 'slow_work', arguments: { key: 'one' } }] }], {
    steerGraceMs: 0, afterInstall: pi => { pi.on('input', event => {
      if (event.text === 'intercept me') return { action: 'handled' };
    }); },
  });
  try {
    const { gate, started } = h.gate('one');
    const run = h.session.prompt('start'); await started.promise;
    assert.equal(await h.session.steer('intercept me'), 'handled');
    assert.equal(h.session.getSteeringMessages().length, 0);
    assert.equal(h.tasks()[0]?.delivery, 'foreground');
    gate.resolve(); await run;
    assert.match(h.toolResult('held')!.content[0]!.text!, /done:one/);
    assert.deepEqual(h.errors, []);
  } finally { await h.close(); }
});

test('real SDK: thinking-phase steer detaches slow tool immediately and leaves next turn foreground once consumed', async () => {
  const thinking = deferred<void>(), releaseTurn1 = deferred<void>();
  let h!: Awaited<ReturnType<typeof setupSdk>>;
  h = await setupSdk([
    {
      async beforeEmit() { thinking.resolve(); await releaseTurn1.promise; },
      calls: [{ type: 'toolCall', id: 'c1', name: 'slow_work', arguments: { key: 't1' } }],
    },
    {
      calls: [{ type: 'toolCall', id: 'c2', name: 'slow_work', arguments: { key: 't2' } }],
    },
    {},
  ]);
  const t1 = h.gate('t1'), t2 = h.gate('t2');
  try {
    const run = h.session.prompt('start');
    await thinking.promise;
    await h.session.steer('pivot during thinking', undefined, { source: 'rpc' });
    releaseTurn1.resolve();

    // t2 starts only after t1 detached immediately (0ms grace vs 30s steerGraceMs) and steer was delivered.
    await t2.started.promise;
    await nextTurn();
    await nextTurn();
    const c1Result = h.toolResult('c1');
    assert.equal(c1Result?.details?.detachReason, 'steer');
    assert.equal(h.signals.get('t1')?.aborted, false);
    assert.ok(h.seenContexts[1]!.some(m => (m as { role?: string; content?: unknown }).role === 'user' && JSON.stringify((m as { content?: unknown }).content).includes('pivot during thinking')));
    assert.equal(h.tasks().find(t => (t.args as { key?: string } | undefined)?.key === 't2')?.delivery, 'foreground');

    t2.gate.resolve();
    await run;
    assert.deepEqual(h.toolResult('c2')?.details, { key: 't2' });
    assert.deepEqual(h.errors, []);
  } finally {
    releaseTurn1.resolve();
    await h.close();
  }
});

test('real SDK: steer arriving during a sequential tool immediately detaches a following managed tool in the same batch', async () => {
  let h!: Awaited<ReturnType<typeof setupSdk>>;
  h = await setupSdk([
    {
      calls: [
        { type: 'toolCall', id: 'seq1', name: 'seq_step', arguments: { key: 's1' } },
        { type: 'toolCall', id: 'slow1', name: 'slow_work', arguments: { key: 'w1' } },
      ],
    },
    {},
  ]);
  const s1 = h.gate('s1'), w1 = h.gate('w1');
  try {
    const run = h.session.prompt('batch');
    await s1.started.promise;
    await h.session.steer('steer during sequential step', undefined, { source: 'rpc' });
    s1.gate.resolve();

    // w1 detaches immediately without waiting 30s steerGraceMs; run finishes turn 2 with steer delivered.
    await run;
    assert.deepEqual(h.toolResult('seq1')?.details, { key: 's1' });
    assert.equal(h.toolResult('slow1')?.details?.detachReason, 'steer');
    assert.equal(h.signals.get('w1')?.aborted, false);
    assert.ok(h.seenContexts[1]!.some(m => (m as { role?: string; content?: unknown }).role === 'user' && JSON.stringify((m as { content?: unknown }).content).includes('steer during sequential step')));
    assert.deepEqual(h.errors, []);
  } finally {
    await h.close();
  }
});

test('real SDK: thinking-phase steer immediately interrupts meantime wait without cancelling the background task', async () => {
  const thinking2 = deferred<void>(), releaseTurn2 = deferred<void>();
  let bgTaskId = '';
  let h!: Awaited<ReturnType<typeof setupSdk>>;
  h = await setupSdk([
    {
      calls: [{ type: 'toolCall', id: 'spawn', name: 'slow_work', arguments: { key: 'bg', __meantime__: 'background' } }],
    },
    {
      async beforeEmit() {
        bgTaskId = String(h.toolResult('spawn')?.details?.id ?? '');
        assert.match(bgTaskId, /^mt_/);
        thinking2.resolve();
        await releaseTurn2.promise;
      },
      calls: () => [{ type: 'toolCall', id: 'wait1', name: 'meantime', arguments: { action: 'wait', ids: [bgTaskId], timeout: 60 } }],
    },
    {},
  ]);
  h.gate('bg');
  try {
    const run = h.session.prompt('spawn and wait');
    await thinking2.promise;
    await h.session.steer('stop waiting', undefined, { source: 'rpc' });
    releaseTurn2.resolve();

    await run;
    assert.equal(h.toolResult('wait1')?.details?.waitOutcome, 'interrupted');
    assert.equal(h.signals.get('bg')?.aborted, false);
    assert.ok(h.seenContexts[2]!.some(m => (m as { role?: string; content?: unknown }).role === 'user' && JSON.stringify((m as { content?: unknown }).content).includes('stop waiting')));
    assert.deepEqual(h.errors, []);
  } finally {
    releaseTurn2.resolve();
    await h.close();
  }
});

test('real SDK: custom steer detaches late tool immediately and clears once consumed on the next turn', async () => {
  const thinking = deferred<void>(), releaseTurn1 = deferred<void>();
  let h!: Awaited<ReturnType<typeof setupSdk>>;
  h = await setupSdk([
    {
      async beforeEmit() { thinking.resolve(); await releaseTurn1.promise; },
      calls: [{ type: 'toolCall', id: 'c1', name: 'slow_work', arguments: { key: 'c1' } }],
    },
    {
      calls: [{ type: 'toolCall', id: 'c2', name: 'slow_work', arguments: { key: 'c2' } }],
    },
    {},
  ]);
  const c1 = h.gate('c1'), c2 = h.gate('c2');
  try {
    const run = h.session.prompt('custom steer');
    await thinking.promise;
    await h.session.sendCustomMessage(
      { customType: 'ext-steer', content: 'redirect via custom', display: true, details: { tag: 'custom-1' } },
      { deliverAs: 'steer', triggerTurn: true },
    );
    releaseTurn1.resolve();

    await c2.started.promise;
    await nextTurn();
    await nextTurn();
    assert.equal(h.toolResult('c1')?.details?.detachReason, 'steer');
    assert.ok(h.seenContexts[1]!.some(m => JSON.stringify((m as { content?: unknown }).content).includes('redirect via custom')));
    assert.ok(h.session.messages.some(m => m.role === 'custom' && m.customType === 'ext-steer'));
    assert.equal(h.tasks().find(t => (t.args as { key?: string } | undefined)?.key === 'c2')?.delivery, 'foreground');

    c2.gate.resolve();
    await run;
    assert.deepEqual(h.toolResult('c2')?.details, { key: 'c2' });
    assert.deepEqual(h.errors, []);
  } finally {
    releaseTurn1.resolve();
    await h.close();
  }
});

test('real SDK: clearQueue cancels pending user and custom steers so subsequent tools stay foreground', async () => {
  const thinking = deferred<void>(), releaseTurn1 = deferred<void>();
  let h!: Awaited<ReturnType<typeof setupSdk>>;
  h = await setupSdk([
    {
      async beforeEmit() { thinking.resolve(); await releaseTurn1.promise; },
      calls: [{ type: 'toolCall', id: 'c1', name: 'slow_work', arguments: { key: 'fg' } }],
    },
    {},
  ]);
  const fg = h.gate('fg');
  try {
    const run = h.session.prompt('clear queue');
    await thinking.promise;
    await h.session.steer('cancelled user steer', undefined, { source: 'rpc' });
    await h.session.sendCustomMessage(
      { customType: 'ext-steer', content: 'cancelled custom steer', display: true, details: { tag: 'x' } },
      { deliverAs: 'steer', triggerTurn: true },
    );
    h.session.clearQueue();
    releaseTurn1.resolve();

    await fg.started.promise;
    await nextTurn();
    await nextTurn();
    assert.equal(h.tasks().find(t => (t.args as { key?: string } | undefined)?.key === 'fg')?.delivery, 'foreground');
    fg.gate.resolve();
    await run;
    assert.deepEqual(h.toolResult('c1')?.details, { key: 'fg' });
    assert.deepEqual(h.errors, []);
  } finally {
    releaseTurn1.resolve();
    await h.close();
  }
});
