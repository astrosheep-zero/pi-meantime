import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { Text, getCapabilities, getImageDimensions, imageFallback, stripTerminalSequences,
  matchesKey } from '@earendil-works/pi-tui';
import type { Config } from './config.ts';
import type { Context, EventHandler, EventMap, Json, PiHost, Result } from './protocol.ts';
import { override } from './codemode.ts';
import { captureSession, manageTools } from './host.ts';
import type { HostSession, ManagedCall } from './host.ts';
import { CONTROL, isRecord, projectResult } from './schema.ts';
import { detachReasonSuffix, renderCompletion, renderLogView, renderMeantimeCall, renderTaskPanel, renderTaskResult, wrapLog } from './render.ts';
import { TaskRuntime } from './runtime.ts';
import { CompletionDelivery } from './notifications.ts';
import type { Snapshot, View, TaskRecord, IndexChange } from './runtime.ts';
import { truncateUtf8 } from './store.ts';

export interface InstallOptions { config: Config; connect?: (pi: PiHost) => HostSession }
const RESULT_SCHEMA = {
  type: 'object', properties: { task: { type: 'object' }, result: {}, tasks: { type: 'array', items: { type: 'object' } }, pending: { type: 'array', items: { type: 'object' } }, result_available: { type: 'boolean' },
    total: { type: 'integer' }, remainingCount: { type: 'integer' }, waitAll: { type: 'boolean' }, pendingCount: { type: 'integer' } },
};
function textResult(text: string, details?: unknown, isError = false): Result {
  return { content: [{ type: 'text', text }], details, isError };
}
function interactive(ctx: Context): boolean { return ctx.mode === 'tui' || ctx.mode === 'rpc'; }
function owner(ctx: Context): string {
  // Include the session file to isolate equal session IDs in different agent roots.
  return `${ctx.sessionManager.getSessionId()}\0${ctx.sessionManager.getSessionFile() ?? ''}`;
}
function json(value: unknown): Json { return JSON.parse(JSON.stringify(value)) as Json; }
function foregroundOrHandle(view: View, autoDetachMs: number): Result {
  if (view.kind === 'handle') {
    const previewTask = view.task;
    return {
      content: [{ type: 'text', text: `Meantime ${view.task.id} running in background${detachReasonSuffix(view.task.detachReason, autoDetachMs)}.` }],
      details: { ...previewTask, snapshotAt: Date.now() },
      structuredContent: { task: json(previewTask), result_available: false },
    };
  }
  if (view.thrown) throw view.thrown.error;
  return { ...view.result, isError: view.isError ?? view.result.isError ?? false };
}
/** Display preview for details payloads: line breaks inside the budget survive for multi-line views. */
function commandPreview(command: string): string {
  const cleaned = stripTerminalSequences(command).trim();
  const preview = truncateUtf8(cleaned, 120);
  return preview === cleaned ? cleaned : `${preview}…`;
}
/** Same preview flattened for single-line surfaces (receipts and TUI list rows). */
function commandOneLine(command: string): string {
  return commandPreview(command).replace(/\s+/g, ' ');
}
function elapsed(task: Snapshot): string {
  // Active tasks tick; an inactive task without endedAt (outcome_unknown)
  // has no honest runtime to show.
  const active = task.localRunning === true || task.state === 'running' || task.state === 'cancel_requested';
  if (!active && task.endedAt === undefined) return '';
  return `${Math.max(0, Math.floor(((task.endedAt ?? Date.now()) - task.createdAt) / 1000))}s`;
}
function taskHeader(task: Snapshot): string {
  return [
    task.id,
    task.state,
    ...(task.exitCode !== undefined ? [`exit ${task.exitCode}`] : []),
    elapsed(task),
  ].join(' · ');
}
function taskReceipt(task: Snapshot): string {
  const what = task.command !== undefined ? commandOneLine(task.command) : task.tool;
  return `${taskHeader(task)} — ${what}${task.notificationError ? ` · ${task.notificationError}` : ''}`;
}
const TAIL_BYTES = 1024;
/** Last ~1KB of a finished task's text output, fenced as untrusted data. */
function outputTail(text: string): string {
  text = text.trimEnd();
  if (!text) return '';
  const bytes = Buffer.from(text);
  let start = Math.max(0, bytes.length - TAIL_BYTES);
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
  let tail = bytes.subarray(start).toString('utf8');
  if (start > 0 && bytes[start - 1] !== 0x0a) {
    const nl = tail.indexOf('\n');
    if (nl >= 0 && nl + 1 < tail.length) tail = tail.slice(nl + 1).replace(/^\n+/, '');
  }
  return `\n<untrusted-output${start > 0 ? ' truncated' : ''}>\n${tail}\n</untrusted-output>`;
}
function receipt(task: Snapshot): string {
  const command = task.command !== undefined
    ? `\n$ ${truncateUtf8(task.command.replaceAll('\n', ' ').trim(), 120)}`
    : `\n${task.tool}`;
  return `${taskHeader(task)}${command}${task.outputPath ? `\nOutput: ${task.outputPath}` : ''}`;
}
/** A running task keeps its plain receipt; a settled one has no retained result. */
function noResultReceipt(task: Snapshot): string {
  return task.localRunning ? receipt(task) : `${receipt(task)}\nNo retained result.`;
}
function storedResult(task: Snapshot, source: Result, budget?: { remaining: number }): Result {
  // A receipt will itself enter Pi's persisted toolResult pipeline. Never pass
  // unknown live details back into that append path either.
  source = projectResult(source);
  let inlineOmitted = false;
  const content = source.content.filter(b => b.type === 'text').map(block => {
    if (!budget) return block;
    const text = truncateUtf8(block.text, budget.remaining);
    inlineOmitted ||= text !== block.text;
    budget.remaining -= Buffer.byteLength(text);
    return { type: 'text' as const, text };
  });
  const omitted = task.recovered && task.textOnly ? 'Recovered text only (images/structured data not persisted).'
    : source.content.some(b => b.type === 'image') ? 'Images omitted from receipt; retained in task result.' : '';
  return {
    content: [{ type: 'text', text: receipt(task) }, ...content,
      ...(inlineOmitted ? [{ type: 'text' as const, text: `Truncated; use meantime(action="wait", ids=["${task.id}"]) for full output.` }] : []),
      ...(omitted ? [{ type: 'text' as const, text: omitted }] : []),
      ...(source.persistenceOmissions?.length ? [{ type: 'text' as const, text: `Non-JSON fields omitted (${source.persistenceOmissions.join(', ')}); retained in memory.` }] : []),
    ],
    // Retrieval is not another execution: expose retained usage as metadata,
    // never as top-level usage that Pi would charge on every wait. Native
    // details stay whole under one envelope: spreading them drops legal arrays
    // and strings and let a native `task` field overwrite this receipt's own.
    details: {
      task: { ...task, output: content.map(b => b.text).join('\n') },
      ...(source.details !== undefined ? { nativeDetails: source.details } : {}),
      ...(source.usage ? { usage: source.usage } : {}), ...(source.nestedCalls ? { nestedCalls: source.nestedCalls } : {}),
      ...(source.persistenceOmissions ? { persistenceOmissions: source.persistenceOmissions } : {}),
    },
    structuredContent: { task: json(task), result_available: true,
      result: source.structuredContent ?? content.map(b => b.text).join('\n') },
    isError: task.isError ?? source.isError ?? false,
    ...(source.terminate ? { terminate: true } : {}),
  };
}

/** Runtime/UI composition. Pi-specific interception is isolated in host.ts. */
/** Last `limit` bytes of a log file, starting at a whole line when cut. */
function readTail(path: string, limit: number): string {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size, length = Math.min(size, limit), buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    const text = buffer.toString('utf8');
    return length < size ? text.slice(text.indexOf('\n') + 1) : text;
  } finally { closeSync(fd); }
}
export function install(pi: PiHost, options: InstallOptions): { dispose(): Promise<void>; inspect(): unknown } {
  const { config } = options;
  let host: ReturnType<typeof manageTools> | undefined;
  // Only live public call identities may donate manual detach intent to later nested calls.
  const calls = new Map<string, { parent?: string; detach?: boolean }>();
  let currentSession: HostSession | undefined;
  let pendingCustomSteers: { customType: string; content: unknown; details: unknown }[] = [];
  function hasPendingSteer(): boolean {
    if (!config.detachOnSteer || !live) return false;
    return (currentSession?.getSteeringMessages().length ?? 0) > 0 || pendingCustomSteers.length > 0;
  }
  function steerArrived(): void {
    if (!config.detachOnSteer) return;
    runtime?.releaseWaiters();
    runtime?.detachAll('steer');
  }
  function manualDetach(): number {
    for (const call of calls.values()) call.detach = true;
    runtime?.releaseWaiters();
    return runtime?.detachAll('shortcut') ?? 0;
  }
  function inheritedManualDetach(id: string): boolean {
    let call = calls.get(id);
    while (call) {
      if (call.detach) return true;
      call = call.parent ? calls.get(call.parent) : undefined;
    }
    return false;
  }
  const diagnostics = new Map<string, string>();
  const disposers: (() => void)[] = [];
  let runtime: TaskRuntime | undefined;
  let delivery: CompletionDelivery | undefined;
  let restoreSend: (() => void) | undefined;
  let restoreClear: (() => void) | undefined;
  let unsubscribeSession: (() => void) | undefined;
  let currentCtx: Context | undefined;
  let currentOwner: string | undefined;
  let live = false;
  let refreshPanel: (() => void) | undefined;
  let closePanel: (() => void) | undefined;

  async function taskPanel(ctx: Context): Promise<void> {
    const r = assertRuntime(ctx);
    closePanel?.();
    await ctx.ui.custom<void>((tui, theme, keys, done) => {
      const PAGE_SIZE = 8, PREVIEW_LINES = 6, LOG_PAGE = 20;
      const labels: Record<string, string> = { up: '↑', down: '↓', pageUp: 'PgUp', pageDown: 'PgDn', enter: 'Enter' };
      type Action = 'up' | 'down' | 'pageUp' | 'pageDown' | 'confirm';
      const hint = (action: Action) => {
        const key = keys.getKeys(`tui.select.${action}`)[0] ?? (action === 'confirm' ? 'enter' : action);
        return labels[key] ?? key;
      };
      const hints = { up: hint('up'), down: hint('down'), pageUp: hint('pageUp'), pageDown: hint('pageDown'), confirm: hint('confirm') };
      let selected: string | undefined, scrollTop = 0, tasks: Snapshot[] = [];
      /** Open full-log view: its task, wrapped lines from the last render, and first shown line (undefined follows the tail). */
      let log: { id: string; output: string; lines: string[]; width?: number; top?: number } | undefined;
      let armed: string | undefined;
      let feedback: { text: string; isError?: boolean } | undefined;
      let closed = false;
      const close = () => { if (closed) return; closed = true; dispose(); done(); };
      const liveOutput = (task: Snapshot) => r.tasks.get(task.id)?.outputTail ?? task.progress ?? '';
      const fullOutput = (task: Snapshot) => {
        if (task.outputPath) try { return readTail(task.outputPath, 1 << 20); } catch { /* Fall back to what memory still holds. */ }
        const result = r.tasks.get(task.id)?.result;
        return result ? result.content.filter(b => b.type === 'text').map(b => b.text).join('\n') : liveOutput(task);
      };
      const syncSelection = () => {
        if (!tasks.length) { selected = undefined; log = undefined; scrollTop = 0; return; }
        const index = Math.max(0, tasks.findIndex(task => task.id === selected));
        selected = tasks[index]!.id;
        if (index < scrollTop) scrollTop = index;
        else if (index >= scrollTop + PAGE_SIZE) scrollTop = index - PAGE_SIZE + 1;
        scrollTop = Math.max(0, Math.min(scrollTop, tasks.length - PAGE_SIZE));
        const open = log && tasks.find(task => task.id === log!.id);
        if (log && !open) log = undefined;
        else if (log && open) {
          const output = fullOutput(open);
          if (log.output !== output) { log.output = output; log.width = undefined; }
        }
      };
      const refresh = () => { tasks = r.list(); syncSelection(); tui.requestRender(); };
      const move = (delta: number) => {
        const next = Math.max(0, Math.min(tasks.length - 1, tasks.findIndex(task => task.id === selected) + delta));
        selected = tasks[next]?.id;
        syncSelection(); tui.requestRender();
      };
      /** Positive scrolls up; reaching the end resumes following. */
      const scroll = (delta: number) => {
        const end = Math.max(0, log!.lines.length - LOG_PAGE);
        const top = Math.max(0, Math.min(end, (log!.top ?? end) - delta));
        log!.top = top >= end ? undefined : top;
        tui.requestRender();
      };
      /** First `c` on a live task arms, the second cancels; anything else disarms. */
      const cancel = () => {
        const task = tasks.find(item => item.id === (log?.id ?? selected));
        if (!task) return;
        if (task.localRunning && armed !== task.id) {
          armed = task.id;
          feedback = { text: `Press c again to cancel ${task.id}.` };
          tui.requestRender();
          return;
        }
        armed = undefined;
        try {
          const settled = r.cancel(task.id);
          feedback = { text: settled.localRunning && settled.cancelRequestedAt ? `Cancellation requested for ${settled.id}.` : `Task ${settled.id}: ${settled.state}.` };
        } catch (cause) {
          feedback = { text: cause instanceof Error ? cause.message : String(cause), isError: true };
        }
        refresh();
      };
      const timer = setInterval(() => {
        if (tasks.some(task => task.localRunning || ['running', 'waiting', 'queued', 'started', 'cancel_requested'].includes(task.state))) refresh();
      }, 1000);
      const dispose = () => {
        clearInterval(timer);
        if (refreshPanel === refresh) { refreshPanel = undefined; closePanel = undefined; }
      };
      refreshPanel = refresh; closePanel = close;
      refresh();
      return {
        /** Viewport keys follow the open log, not the transcript behind it (fullscreen consumes them first otherwise). */
        get capturesViewportInput() { return log !== undefined; },
        render(width) {
          const task = log && tasks.find(item => item.id === log!.id);
          if (log && task) {
            if (log.width !== width) { log.lines = wrapLog(log.output, width); log.width = width; }
            return renderLogView({ task, lines: log.lines, top: log.top, pageSize: LOG_PAGE, feedback, keyHints: hints }, theme, width);
          }
          const current = tasks.find(item => item.id === selected);
          return renderTaskPanel({
            tasks, selectedId: selected, scrollTop, pageSize: PAGE_SIZE, maxRunning: config.maxRunning,
            previewLines: PREVIEW_LINES, output: current ? liveOutput(current) : '', feedback, keyHints: hints,
          }, theme, width);
        },
        invalidate() {},
        handleInput(data) {
          if (matchesKey(data, 'q') || matchesKey(data, 'ctrl+c')) { close(); return; }
          if (matchesKey(data, 'c')) { cancel(); return; }
          armed = undefined; feedback = undefined;
          const select = (action: Action | 'cancel') => keys.matches(data, `tui.select.${action}`)
            || matchesKey(data, action === 'confirm' ? 'enter' : action === 'cancel' ? 'escape' : action);
          const confirm = select('confirm') || matchesKey(data, 'return');
          if (select('cancel') || (log && confirm)) {
            if (!log) { close(); return; }
            log = undefined; tui.requestRender();
          } else if (select('up') || matchesKey(data, 'k')) log ? scroll(1) : move(-1);
          else if (select('down') || matchesKey(data, 'j')) log ? scroll(-1) : move(1);
          else if (log) {
            if (select('pageUp')) scroll(LOG_PAGE);
            else if (select('pageDown')) scroll(-LOG_PAGE);
            else if (matchesKey(data, 'g')) scroll(Infinity);
            else if (matchesKey(data, 'shift+g')) scroll(-Infinity);
            else tui.requestRender();
          } else if (confirm && selected) {
            const task = tasks.find(item => item.id === selected)!;
            log = { id: task.id, output: fullOutput(task), lines: [] };
            tui.requestRender();
          } else tui.requestRender();
        },
        dispose,
      };
    });
  }

  function assertRuntime(ctx: Context): TaskRuntime {
    if (!runtime || !live || owner(ctx) !== currentOwner) throw new Error('Background runtime is not bound to this session');
    return runtime;
  }
  function controlFeedback(ctx: Context, message: string): void {
    // Replace the latest control feedback without adding history or taking focus.
    ctx.ui.setWidget('bg-control', message.split('\n'));
  }
  function taskList(tasks: Snapshot[]): string {
    return `Current session tasks ${tasks.length || '(none)'}:\n${tasks.map(t => `${taskReceipt(t)}${t.recovered ? ' · recovered' : ''}`).join('\n')}`;
  }
  function updateStatus(): void {
    if (!live || !runtime || !currentCtx) return;
    const tasks = runtime.list();
    const active = tasks.filter(t => t.localRunning);
    const exhausted = tasks.filter(t => t.notification === 'failed');
    currentCtx.ui.setStatus('meantime', exhausted.length ? `meantime: ${exhausted.length} notification(s) unsent`
      : active.length ? `bg ${active.length}/${config.maxRunning}` : undefined);
    for (const task of exhausted) diagnostic(task.id, task.notificationError!);
  }
  function diagnostic(name: string, message: string): void {
    if (diagnostics.get(name) === message) return;
    diagnostics.set(name, message);
    if (diagnostics.size > 256) diagnostics.delete(diagnostics.keys().next().value!);
    try { currentCtx?.ui.notify(`meantime: ${name}: ${message}`, 'warning'); } catch {}
  }
  function on<K extends keyof EventMap>(event: K, handler: EventHandler<K>): void {
    disposers.push(pi.on(event, handler));
  }
  function run(call: ManagedCall): Promise<Result> {
    const r = assertRuntime(call.ctx);
    const shell = call.name === 'bash' || call.name === 'powershell';
    return r.run({ tool: call.name, kind: shell ? 'bash' : 'tool', callId: call.id,
      mode: call.mode, ...(shell && typeof call.args.command === 'string' ? { command: call.args.command } : { args: call.args }),
      canDetach: interactive(call.ctx) && call.canDetach, parentSignal: call.signal, onUpdate: call.update,
      userDetach: inheritedManualDetach(call.id) ? 'shortcut' : hasPendingSteer() ? 'steer' : undefined, execute: call.execute,
      codemodeRootId: call.codemodeRootId, onDetach: call.onDetach, onSettled: call.onSettled,
      scope: call.scope, finalize: call.finalize,
    }).then(view => foregroundOrHandle(view, config.autoDetachMs));
  }

  pi.registerMessageRenderer('meantime-completion', (message, options, theme) => renderCompletion(message, options, theme));

  pi.registerToolRenderer((name, next) => {
    const native = next();
    if (name !== 'meantime' && !host?.names().includes(name)) return native;
    return {
      ...native,
      // The control tool gets a compact call row; managed tools keep their own call rendering.
      ...(name === 'meantime' ? { renderCall: (args: unknown, theme: Parameters<typeof renderMeantimeCall>[1]) => renderMeantimeCall(args, theme) } : {}),
      renderResult(result, renderOptions, theme, context) {
        const details = result.details;
        // Pi projects renderer input to content/details; structuredContent is
        // model/programmatic data and is not passed to this callback.
        const handle = isRecord(details) && details.delivery === 'background'
          && typeof details.id === 'string' && typeof details.createdAt === 'number';
        if (handle || name === 'meantime') return renderTaskResult(result, renderOptions, theme, context, handle, config.autoDetachMs);
        if (native?.renderResult) return native.renderResult(result, renderOptions, theme, context);
        // Match Pi's generic result preview for tools without a renderer.
        const blocks = result.content.filter(block => block.type === 'text').map(block =>
          stripTerminalSequences(block.text).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\uFFF9-\uFFFB\r]/g, ''));
        if (!getCapabilities().images || !context.showImages) {
          blocks.push(...result.content.filter(block => block.type === 'image').map(block =>
            imageFallback(block.mimeType, getImageDimensions(block.data, block.mimeType) ?? undefined)));
        }
        const lines = blocks.join('\n').split('\n');
        const shown = renderOptions.expanded ? lines : lines.slice(0, 10);
        const remaining = lines.length - shown.length;
        const text = shown.map(line => theme.fg('toolOutput', line)).join('\n');
        return new Text(text + (remaining ? `${theme.fg('muted', `\n... (${remaining} more lines,`)} ${context.keyHint('app.tools.expand', 'to expand')}${theme.fg('muted', ')')}` : ''), 0, 0);
      },
    };
  });

  pi.registerTool({
    name: 'meantime', label: 'meantime', exposure: 'model-only',
    description: 'List, wait on, or cancel background tasks. Tasks notify automatically when done — only call wait when blocked on a result or to read full output.',
    parameters: { type: 'object', properties: {
      action: { type: 'string', enum: ['list', 'wait', 'cancel'] },
      ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 32,
        description: 'Task IDs or unique prefixes. Omit in wait to wait for all pending tasks; required for cancel.' },
      mode: { type: 'string', enum: ['any', 'all'],
        description: '"all" (default, wait for all targets) or "any" (return when the first settles).' },
      timeout: { type: 'number', minimum: 0,
        description: 'Max wait in seconds (default 90; 0 returns current state/output immediately).' },
      offset: { type: 'integer', minimum: 0 },
      limit: { type: 'integer', minimum: 1, maximum: 32 },
    }, required: ['action'], additionalProperties: false },
    outputSchema: RESULT_SCHEMA,
    async execute(_id, params, signal, _update, ctx): Promise<Result> {
      const r = assertRuntime(ctx);
      // Snapshots don't carry output; attach the retained tail so cards and
      // detail sheets can show it without a second round-trip.
      const withTail = <T extends { id: string }>(t: T): T & { outputTail?: string } => {
        const tail = r.tasks.get(t.id)?.outputTail;
        return tail ? { ...t, outputTail: tail } : t;
      };
      if (params.action === 'list') {
        const offset = Number.isInteger(params.offset) && Number(params.offset) >= 0 ? Number(params.offset) : 0;
        const limit = Number.isInteger(params.limit) && Number(params.limit) > 0 ? Math.min(32, Number(params.limit)) : 10;
        const all = r.list(); const tasks = all.slice(offset, offset + limit).map(t => withTail({ ...t, progress: t.progress?.slice(0, 256) }));
        const page = { tasks, next_offset: offset + limit < all.length ? offset + limit : null, total: all.length,
          remainingCount: Math.max(0, all.length - offset - tasks.length), snapshotAt: Date.now() };
        const text = tasks.map(taskReceipt).join('\n') || 'No meantime tasks.';
        const result = textResult(`${text}${page.next_offset !== null ? `\n+${all.length - page.next_offset} more` : ''}`, page); result.structuredContent = json(page); return result;
      }
      const timeout = (typeof params.timeout === 'number' && params.timeout >= 0 ? params.timeout : 90) * 1000;
      if (params.action !== 'wait' && params.action !== 'cancel') throw new Error('Unknown meantime action');
      const cancel = params.action === 'cancel';
      if (!cancel && params.mode !== undefined && params.mode !== 'any' && params.mode !== 'all') throw new Error('mode must be any or all');
      const waitAll = !cancel && params.ids === undefined;
      const waitMeta = (tasks: Snapshot[]): Record<string, Json> => waitAll ? { waitAll: true, pendingCount: tasks.filter(t => t.localRunning || t.endedAt === undefined).length } : {};
      let ids = params.ids as string[] | undefined;
      if (ids === undefined) {
        if (cancel) throw new Error('cancel requires ids');
        ids = r.list().filter(task => task.localRunning || task.endedAt === undefined).map(task => task.id);
        if (ids.length === 0) {
          const page = { tasks: [] as unknown[], pending: [] as unknown[], ...waitMeta([]) };
          const empty = textResult('No pending meantime tasks.', page); empty.structuredContent = json(page); return empty;
        }
      }
      if (!Array.isArray(ids) || ids.length < 1 || (!waitAll && ids.length > 32) || !ids.every(id => typeof id === 'string')) throw new Error('ids must contain 1 to 32 task ids');
      // Snapshot the targets before blocking so the streaming update can name them.
      const targets = [...new Map(ids.map(id => { const t = r.get(id); return [t.id, t] as const; })).values()];
      const waitStartedAt = Date.now();
      // Wait-window data is producer truth: clients draw the linear wait
      // progress and the "/ total" text from these, never from guessed defaults.
      const waitWindow = { waitStartedAt, timeoutMs: cancel ? config.shutdownGraceMs : timeout };
      let lastPreview = '';
      const emitPreview = () => {
        try {
          const snapshots = targets.map(t => r.get(t.id));
          const previewTargets = snapshots.map(withTail);
          const key = JSON.stringify(previewTargets);
          if (key === lastPreview) return;
          lastPreview = key;
          _update?.({
            content: [{ type: 'text', text: snapshots.map(taskReceipt).join('\n') }],
            details: { tasks: previewTargets, ...waitWindow, ...waitMeta(snapshots) },
          });
        } catch { /* A dead renderer cannot interrupt the wait. */ }
      };
      let timer: ReturnType<typeof setInterval> | undefined;
      try {
        emitPreview();
        if (_update && (cancel ? config.shutdownGraceMs : timeout) > 0 && targets.some(t => t.localRunning)) {
          timer = setInterval(emitPreview, 120);
        }
        if (ids.length === 1) {
          const { task, result, waitOutcome } = await r.wait(ids[0]!, cancel ? config.shutdownGraceMs : timeout, signal, cancel);
          // A single wait returns the task's own result (its error included);
          // a cancel only observes the outcome — the cancelled task's failure
          // is not the cancel call's failure.
          if (result) {
            const receipt = storedResult(withTail(task), result);
            const meta = waitMeta([task]);
            return { ...receipt, ...(cancel ? { isError: false } : {}), details: { ...receipt.details as object, ...meta, ...waitWindow, waitedMs: Math.max(0, Date.now() - waitStartedAt), snapshotAt: Date.now() },
              structuredContent: { ...receipt.structuredContent as Record<string, Json>, ...meta } };
          }
          const previewTask = withTail(task);
          const meta = waitMeta([task]);
          return {
            ...textResult(noResultReceipt(task), { ...previewTask, ...meta, ...waitWindow, waitedMs: Math.max(0, Date.now() - waitStartedAt), snapshotAt: Date.now(), ...(waitOutcome ? { waitOutcome } : {}) }),
            structuredContent: { task: json(previewTask), result_available: false, ...meta },
          };
        }
        const batch = cancel
          ? await r.cancelMany(ids, config.shutdownGraceMs, signal)
          : await r.waitMany(ids, params.mode === 'any' ? 'any' : 'all', timeout, signal);
        const { tasks, pending } = batch;
        const waitOutcome = 'waitOutcome' in batch ? batch.waitOutcome : undefined;
        const budget = { remaining: 32 * 1024 };
        const views = tasks.map(({ task, result }) => result ? storedResult(task, result, budget) : textResult(noResultReceipt(task)));
        const page = { tasks: tasks.map(({ task, result }, i) => {
            const taskDetails = isRecord(views[i]!.details) && isRecord((views[i]!.details as Record<string, unknown>).task)
              ? (views[i]!.details as { task: { output?: string } }).task : undefined;
            return withTail({ ...task, ...(taskDetails?.output !== undefined ? { output: taskDetails.output } : {}),
              result_available: result !== undefined, result: (views[i]!.structuredContent as { result?: Json } | undefined)?.result });
          }),
          pending: pending.map(withTail), ...waitMeta([...tasks.map(pair => pair.task), ...pending]),
          ...waitWindow, waitedMs: Math.max(0, Date.now() - waitStartedAt), snapshotAt: Date.now(), ...(waitOutcome ? { waitOutcome } : {}) };
        return {
          content: [...views.flatMap(view => view.content), { type: 'text', text: `Pending: ${pending.map(task => task.id).join(', ') || '(none)'}` }],
          details: page, structuredContent: json(page),
          // Observing a failed task is a successful wait: the failure is the
          // task's state (details.tasks[].isError), not this call's error.
          isError: false,
        };
      } catch (error) {
        if (cancel || !signal?.aborted) throw error;
        const errMsg = error instanceof Error ? error.message : String(error);
        const abortedTasks = targets.map(t => withTail(r.get(t.id)));
        return { content: [{ type: 'text', text: errMsg }], details: { tasks: abortedTasks, ...waitMeta(abortedTasks), ...waitWindow, waitedMs: Math.max(0, Date.now() - waitStartedAt), snapshotAt: Date.now(), waitOutcome: 'interrupted' as const }, isError: true };
      } finally {
        clearInterval(timer);
      }
    },
  });

  async function start(ctx: Context): Promise<void> {
    if (runtime) await stop();
    currentCtx = ctx; currentOwner = owner(ctx); live = true;
    ctx.ui.setWidget('bg-control', undefined);
    const boundOwner = currentOwner;
    const manager = ctx.sessionManager;
    const session = (options.connect ?? captureSession)(pi);
    currentSession = session; pendingCustomSteers = [];
    const sendCustomMessage = session.sendCustomMessage.bind(session);
    const clearQueue = session.clearQueue?.bind(session);
    const records = new Map<string, TaskRecord>();
    // Jobs are real side effects shared by this session's branches. Forks copy
    // entries but have a new owner, so they never adopt the original jobs.
    const entries = manager.getEntries();
    let receiptCursor = entries.length;
    for (const entry of entries) {
      if (entry.type !== 'custom' || entry.customType !== 'meantime-index' || !isRecord(entry.data) || entry.data.owner !== boundOwner) continue;
      const change = entry.data.change as IndexChange;
      if (change && 'task' in change) records.set(change.task.id, change.task);
      else if (change && 'completion' in change) {
        const record = records.get(change.completion.id);
        if (record) record.completion = change.completion;
      }
      else if (change && 'removed' in change) for (const id of change.removed) records.delete(id);
      else if (change && 'observed' in change) {
        const record = records.get(change.observed);
        if (record) record.observed = true;
      }
      else if (change && 'delivered' in change) for (const id of change.delivered) {
        const record = records.get(id);
        if (record) record.delivered = true;
      }
    }
    const created: TaskRuntime = new TaskRuntime(config, {
      notify(tasks) { return boundDelivery.send(tasks); },
      changed() { updateStatus(); refreshPanel?.(); },
      hasPendingSteer,
      index(change) {
        if (!live || runtime !== created || currentOwner !== boundOwner) throw new Error('Stale task index target');
        if ('completion' in change && change.completion.result) {
          change = { completion: { ...change.completion, result: projectResult(change.completion.result) } };
        }
        // Preflight the WHOLE payload before Pi can advance its in-memory leaf.
        pi.appendEntry('meantime-index', json({ owner: boundOwner, change }));
        const c = 'completion' in change && change.completion.codemodeRootId
          && change.completion.toolCallId === change.completion.codemodeRootId ? change.completion : undefined;
        const usage = c?.lateScope ? c.nestedUsage : c?.result?.usage;
        if (c && usage) {
          const note = `meantime:${c.id}:${c.toolCallId}${c.lateScope ? ':scope' : ''}`;
          if (!manager.getEntries().some(entry => entry.type === 'usage' && entry.note === note)) {
            pi.appendUsage({ kind: 'meantime', provider: 'tools', model: 'codemode', usage, note });
          }
        }
      },
    }, [...records.values()]);
    runtime = created;
    // Old entries (including copied branches) cannot acknowledge a new send.
    const boundDelivery = new CompletionDelivery(created, session, () => ctx.isIdle(), () => {
      const all = manager.getEntries();
      const recent = all.slice(receiptCursor);
      receiptCursor = all.length;
      return recent;
    }, tasks => {
      if (!live || runtime !== created || currentOwner !== boundOwner) throw new Error('Stale notification target');
      const entries = tasks.map(t => {
        const tail = outputTail(created.tasks.get(t.id)?.outputTail ?? '');
        const hasMore = tail.includes('<untrusted-output truncated>') || Boolean(t.outputPath)
          || Boolean(created.tasks.get(t.id)?.result?.content.some(b => b.type !== 'text'));
        return { text: `${receipt(t)}${tail}`, hasMore };
      });
      return { customType: 'meantime-completion',
          content: `<system-reminder>\n${entries.map(e => e.text).join('\n\n')}${entries.some(e => e.hasMore) ? '\n\nUse meantime(action="wait", ids=[...]) for full output.' : ''}\n</system-reminder>`,
          display: true, details: { taskIds: tasks.map(t => t.id),
            tasks: tasks.map(t => ({ id: t.id, tool: t.tool, state: t.state,
              ...(t.command !== undefined ? { command: t.command } : {}), ...(t.args !== undefined ? { args: t.args } : {}),
              ...(t.exitCode !== undefined ? { exitCode: t.exitCode } : {}),
              ...(t.outputPath !== undefined ? { outputPath: t.outputPath } : {}),
              ...(t.cancelRequestedAt !== undefined ? { cancelRequestedAt: t.cancelRequestedAt } : {}),
              ...(t.createdAt !== undefined ? { createdAt: t.createdAt } : {}),
              ...(t.endedAt !== undefined ? { endedAt: t.endedAt } : {}),
              // Untrusted output tail for display (timeline detail modal); the
              // same bytes appear in the prose receipt's untrusted-output.
              ...(created.tasks.get(t.id)?.outputTail ? { outputTail: created.tasks.get(t.id)!.outputTail } : {}) })) },
        };
    }, sendCustomMessage);
    delivery = boundDelivery;
    unsubscribeSession = session.subscribe(event => {
      if (!live || runtime !== created) return;
      if (event.type === 'queue_update' && event.steering && event.steering.length > 0) {
        steerArrived();
      } else if (event.type === 'message_start' && event.message?.role === 'custom' && pendingCustomSteers.length > 0) {
        const msg = event.message;
        const index = pendingCustomSteers.findIndex(entry =>
          entry.customType === msg.customType && entry.details === msg.details
          && (entry.content == null ? Array.isArray(msg.content) && msg.content.length === 0 : entry.content === msg.content));
        if (index >= 0) pendingCustomSteers.splice(index, 1);
      }
    });
    restoreClear = clearQueue ? override(session, 'clearQueue', function (this: HostSession) {
      pendingCustomSteers = [];
      return clearQueue();
    }) : undefined;
    restoreSend = override(session, 'sendCustomMessage', function (this: HostSession, message, opts) {
      const customSteer = config.detachOnSteer && opts?.triggerTurn !== false
        && opts?.deliverAs !== 'followUp' && opts?.deliverAs !== 'nextTurn' && this.isStreaming
        ? { customType: message.customType, content: message.content, details: message.details } : undefined;
      if (customSteer) pendingCustomSteers.push(customSteer);
      let pending: ReturnType<HostSession['sendCustomMessage']>;
      try { pending = sendCustomMessage(message, opts); }
      catch (error) {
        if (customSteer) { const i = pendingCustomSteers.lastIndexOf(customSteer); if (i >= 0) pendingCustomSteers.splice(i, 1); }
        throw error;
      }
      if (customSteer) steerArrived();
      return pending;
    });
    host = manageTools(session, config, run, diagnostic);
    updateStatus();
  }
  async function stop(): Promise<void> {
    unsubscribeSession?.(); unsubscribeSession = undefined;
    restoreClear?.(); restoreClear = undefined;
    restoreSend?.(); restoreSend = undefined;
    delivery?.close(); delivery = undefined;
    closePanel?.();
    host?.closeAdmission();
    // Keep this generation's finishing hooks/index alive through cancellation
    // and drain. Only then dispose it, before Pi can select another session.
    await runtime?.close();
    host?.dispose(); host = undefined;
    live = false; runtime = undefined;
    try { currentCtx?.ui.setStatus('meantime', undefined); currentCtx?.ui.setWidget('bg-control', undefined); } catch {}
    currentCtx = undefined; currentOwner = undefined; currentSession = undefined;
    calls.clear(); pendingCustomSteers = [];
  }
  on('session_start', (_event, ctx) => start(ctx));
  on('session_shutdown', () => stop());
  on('session_before_tree', () => runtime?.drainCodemode());

  on('before_agent_start', async (event, ctx) => {
    if (live) {
      currentCtx = ctx; host?.refresh();
      event.systemPromptOptions.sections.meantime = `Tools with ${CONTROL} accept: "auto" (default; ${config.autoDetachMs > 0 ? 'moves to background if not finished in time' : 'never detaches on a timer'}), "background" (run in background), or "foreground" (stay in foreground). Background tasks notify automatically when done — do not re-run them. Do other work while they run; only call meantime(action="wait") when blocked on a result.`;
      await delivery?.atBoundary(event.messageType === 'user');
    }
  });
  on('agent_settled', event => { calls.clear(); pendingCustomSteers = []; delivery?.settled(event.aborted); });
  on('turn_end', async event => {
    calls.clear();
    const staged = await delivery?.atBoundary();
    if (staged && event.outcome !== 'aborted' && event.outcome !== 'error') return { continue: true };
  });
  on('ui_prompt_start', () => runtime?.prompt(true));
  on('ui_prompt_end', () => runtime?.prompt(false));
  on('tool_execution_start', (event, ctx) => {
    if (live && owner(ctx) === currentOwner) {
      calls.set(event.toolCallId, { parent: event.parentToolCallId });
    }
  });
  on('tool_execution_end', (event, ctx) => {
    host?.end(event.toolCallId);
    if (!live || owner(ctx) !== currentOwner) return;
    calls.delete(event.toolCallId);
    const data = event.result.structuredContent;
    const details = event.result.details;
    const task = isRecord(data) && isRecord(data.task) ? data.task
      : isRecord(details) && isRecord(details.task) ? details.task : details;
    // Task UUID prevents a late event from an old session with a reused call ID
    // from publishing a new session's task. Redacted metadata fails closed.
    if (isRecord(task) && typeof task.id === 'string') runtime?.published(event.toolCallId, task.id);
  });
  pi.registerShortcut('ctrl+shift+b', {
    description: 'Detach managed foreground calls without cancellation',
    handler(ctx) { assertRuntime(ctx); const count = manualDetach(); controlFeedback(ctx, `Detached ${count} call(s) to background.`); },
  });
  const meantimeCommand = { description: 'Background runtime: /meantime [detach|rescan|cancel <id>] (alias: /bg)', async handler(args: string, ctx: Context): Promise<void> {
    const [command, ...rest] = args.trim() ? args.trim().split(/\s+/) : [];
    if (command === 'cancel') {
      const r = assertRuntime(ctx);
      if (rest.length !== 1) {
        const tasks = r.list();
        controlFeedback(ctx, `Usage: /meantime cancel <id>. No task was cancelled.\n${taskList(tasks)}`);
        return;
      }
      try {
        const task = r.cancel(rest[0]!);
        const message = task.localRunning && task.cancelRequestedAt
          ? `Cancellation requested for ${task.id}. The native tool outcome is not settled yet.`
          : `Task ${task.id}: ${task.state}. No running local call was cancelled.`;
        controlFeedback(ctx, message);
      } catch (error) {
        // A session-scoped lookup/retired controller failure is visible, never a guessed target.
        ctx.ui.notify(`Cannot cancel ${rest[0]}: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    } else if (!command) {
      if (ctx.mode === 'tui') { await taskPanel(ctx); return; }
      controlFeedback(ctx, `${taskList(assertRuntime(ctx).list())}\nCancel: /meantime cancel <id>; output: ask meantime(action="wait", ids=[...]).\nManaged tools: ${host?.names().length ?? 0}; warnings: ${diagnostics.size}.`);
    } else if (rest.length) controlFeedback(ctx, 'Use /meantime [detach|rescan|cancel <id>]');
    else if (command === 'detach') {
      assertRuntime(ctx);
      const count = manualDetach();
      controlFeedback(ctx, `Detached ${count} call(s) to background.`);
    }
    else if (command === 'rescan') { host?.refresh(); controlFeedback(ctx, 'Managed tool registry refreshed. Use /meantime.'); }
    else controlFeedback(ctx, 'Use /meantime [detach|rescan|cancel <id>]');
  } };
  pi.registerCommand('meantime', meantimeCommand);
  pi.registerCommand('bg', { ...meantimeCommand, description: 'Alias for /meantime' });
  return {
    async dispose() { await stop(); for (const dispose of disposers) dispose(); },
    inspect() { return { tasks: runtime?.list() ?? [], managed: host?.names() ?? [], diagnostics: Object.fromEntries(diagnostics) }; },
  };
}
