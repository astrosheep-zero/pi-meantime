import { Box, Text, stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import type { Theme, ThemeColor } from '@earendil-works/pi-coding-agent';
import { isRecord } from './schema.ts';

export interface TaskDisplay {
  id: string; tool: string; state: string; command?: string; args?: Record<string, unknown>;
  createdAt?: number; endedAt?: number; exitCode?: number;
  output?: string; outputPath?: string; outputTail?: string; progress?: string; cancelRequestedAt?: number;
  detachReason?: string; notification?: string; notificationError?: string; isError?: boolean; recovered?: boolean;
}
export type RenderTheme = Pick<Theme, 'fg' | 'bg' | 'bold'>;
interface ResultLike { content: { type: string; text?: string }[] }
interface RenderOptions { expanded?: boolean; isPartial?: boolean }
interface WaitDisplay { waitOutcome?: unknown; waitedMs?: unknown; timeoutMs?: unknown; waitStartedAt?: unknown }
const GLYPHS: Record<string, [glyph: string, color: ThemeColor]> = {
  running: ['●', 'warning'], waiting: ['●', 'warning'], queued: ['●', 'warning'], started: ['●', 'warning'], cancel_requested: ['●', 'warning'],
  completed: ['✓', 'success'], failed: ['✕', 'error'], cancelled: ['⊘', 'dim'], outcome_unknown: ['?', 'dim'],
};
export function stateGlyph(theme: RenderTheme, state: string): string {
  const [glyph, color] = GLYPHS[state] ?? ['?', 'dim'];
  return theme.fg(color, glyph);
}
export function clean(text: string): string {
  return stripTerminalSequences(text).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\uFFF9-\uFFFB\r]/g, '');
}
export function shortId(id: string): string { return id.replace(/^mt_/, '').slice(0, 4); }
export function formatDuration(seconds: number): string {
  seconds = Math.max(0, Math.floor(seconds));
  return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`
    : `${Math.floor(seconds / 3600)}h${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}m`;
}
function active(task: TaskDisplay): boolean { return ['running', 'waiting', 'queued', 'started', 'cancel_requested'].includes(task.state); }
function failedTask(task: TaskDisplay): boolean { return task.state === 'failed' || Boolean(task.exitCode); }
function elapsedSecondsOf(task: TaskDisplay, now: number): number | undefined {
  if (task.createdAt === undefined || (!active(task) && task.endedAt === undefined)) return undefined;
  return Math.max(0, ((task.endedAt ?? now) - task.createdAt) / 1000);
}
export function elapsedText(task: TaskDisplay, now = Date.now()): string {
  const seconds = elapsedSecondsOf(task, now);
  return seconds === undefined ? '' : formatDuration(seconds);
}
/** Commands and non-shell inputs share one display path; args.code is the script itself. */
export function taskCommand(task: TaskDisplay): string | undefined {
  return task.command ?? (typeof task.args?.code === 'string' ? task.args.code : task.args
    ? Object.entries(task.args).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`).join('\n') : undefined);
}
export function previewTasks(tasks: TaskDisplay[]): TaskDisplay[] {
  const live = tasks.filter(active).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  return live.length ? live.slice(0, 3) : [...tasks].sort((a, b) => (b.endedAt ?? b.createdAt ?? 0) - (a.endedAt ?? a.createdAt ?? 0)).slice(0, 1);
}

/** Ticks on a task row's time rule; 8-tick majors. Same 32 as the Paseo card rule. */
export const RULE_TICKS = 32;
/** Logarithmic task-duration fill, identical to the Paseo card rule: a minute reads, ten minutes reach half, two hours fill. */
export function ruleLit(seconds: number | undefined, ticks = RULE_TICKS): number {
  if (seconds === undefined) return 0;
  return Math.min(ticks, Math.max(1, Math.ceil(ticks * Math.log1p(seconds / 60) / Math.log1p(120))));
}
function ruleCells(lit: number, cells: number): [on: string, off: string] {
  let on = '', off = '';
  for (let index = 0; index < cells; index++) {
    const major = index % 8 === 0;
    if (index < lit) on += major ? '┿' : '━';
    else off += major ? '┼' : '─';
  }
  return [on, off];
}
/** Whole seconds this wait has burned: waitedMs on final results, the real start clock on live partials. */
function waitSeconds(wait: WaitDisplay): { waited?: number; timeout?: number; outcome?: 'timeout' | 'interrupted' } {
  const timeout = typeof wait.timeoutMs === 'number' && Number.isFinite(wait.timeoutMs) && wait.timeoutMs > 0 ? wait.timeoutMs / 1000 : undefined;
  const waited = typeof wait.waitedMs === 'number' && Number.isFinite(wait.waitedMs) ? Math.max(0, wait.waitedMs / 1000)
    : wait.waitOutcome === undefined && typeof wait.waitStartedAt === 'number' && Number.isFinite(wait.waitStartedAt)
      ? Math.max(0, (Date.now() - wait.waitStartedAt) / 1000) : undefined;
  const outcome = wait.waitOutcome === 'timeout' || wait.waitOutcome === 'interrupted' ? wait.waitOutcome : undefined;
  return { waited, timeout, outcome };
}
/**
 * What the wait itself says, same words as the Paseo card: a live countdown,
 * `still running` past the timeout, `stopped · t` when interrupted, the time it
 * took once it returned. Empty when the window is unknown.
 */
function waitStatus(wait: WaitDisplay, theme: RenderTheme, now: number): string {
  const { waited, timeout, outcome } = waitSeconds(wait);
  if (outcome === 'interrupted') return theme.fg('dim', `stopped${waited !== undefined ? ` · ${formatDuration(waited)}` : ''}`);
  if (outcome === 'timeout') return theme.fg('warning', 'still running');
  const start = typeof wait.waitStartedAt === 'number' && Number.isFinite(wait.waitStartedAt) ? wait.waitStartedAt : undefined;
  if (typeof wait.waitedMs !== 'number') return timeout !== undefined && start !== undefined
    ? theme.fg('dim', `${formatDuration(Math.ceil(Math.max(0, timeout - Math.floor((now - start) / 1000))))} left`) : '';
  return waited !== undefined ? theme.fg('dim', formatDuration(waited)) : '';
}
/**
 * Linear wait-window fill for one row: full at timeout; a task that settled
 * mid-wait freezes at its own end. Undefined when the window is unknown —
 * old cards fall back to the logarithmic task rule.
 */
function waitRuleLit(task: TaskDisplay, wait: WaitDisplay, cells: number, now: number): number | undefined {
  const { timeout, outcome } = waitSeconds(wait);
  const start = typeof wait.waitStartedAt === 'number' && Number.isFinite(wait.waitStartedAt) ? wait.waitStartedAt : undefined;
  if (timeout === undefined || start === undefined) return undefined;
  if (outcome === 'timeout' && task.endedAt === undefined) return cells;
  const waitEnd = typeof wait.waitedMs === 'number' && Number.isFinite(wait.waitedMs) ? start + wait.waitedMs : undefined;
  const end = task.endedAt !== undefined ? Math.min(task.endedAt, waitEnd ?? Infinity)
    : waitEnd ?? (wait.waitOutcome === undefined ? now : undefined);
  if (end === undefined) return undefined;
  const waited = Math.max(0, end - start) / 1000;
  return Math.min(cells, Math.ceil(cells * Math.min(1, waited / timeout)));
}
function ruleColor(task: TaskDisplay): ThemeColor {
  return active(task) ? 'warning' : task.state === 'completed' ? 'success' : 'dim';
}
/** The rule under a task row: wait-window progress on wait cards, task duration elsewhere. */
function ruleLine(task: TaskDisplay, theme: RenderTheme, width: number, now: number, wait?: WaitDisplay): string {
  const cells = Math.max(0, Math.min(RULE_TICKS, width - 2));
  if (cells < 8) return '';
  const windowLit = wait !== undefined ? waitRuleLit(task, wait, cells, now) : undefined;
  // Already done when the wait began: the wait took no time, and an empty rule reads as broken.
  if (windowLit === 0 && !active(task)) return '';
  const [on, off] = ruleCells(windowLit ?? ruleLit(elapsedSecondsOf(task, now), cells), cells);
  return `  ${theme.fg(ruleColor(task), on)}${theme.fg('dim', off)}`;
}
/** A batch wait's one rule, under its title: the window alone, coloured by how the wait stands. */
function waitRule(wait: WaitDisplay, theme: RenderTheme, width: number, now: number): string {
  const cells = Math.max(0, Math.min(RULE_TICKS, width - 2));
  const lit = cells < 8 ? undefined : waitRuleLit({ id: '', tool: '', state: 'running' }, wait, cells, now);
  // A settled wait that took no time has nothing to measure; an empty rule reads as broken.
  if (lit === undefined || (lit === 0 && typeof wait.waitedMs === 'number')) return '';
  const color: ThemeColor = wait.waitOutcome === 'interrupted' ? 'dim' : wait.waitOutcome === 'timeout' || typeof wait.waitedMs !== 'number' ? 'warning' : 'success';
  const [on, off] = ruleCells(lit, cells);
  return `  ${theme.fg(color, on)}${theme.fg('dim', off)}`;
}
/**
 * One task row. On wait cards the number belongs to the wait: `status` is the
 * wait's own word for a lone active task, `''` keeps only the result, and the
 * task's run time moves into the expanded footer.
 */
export function taskLine(task: TaskDisplay, theme: RenderTheme, width = 100, now = Date.now(), status?: string): string {
  const state = task.state === 'cancel_requested' ? 'cancelling' : ['running', 'completed', 'failed'].includes(task.state) ? ''
    : ['waiting', 'queued', 'started', 'cancelled'].includes(task.state) ? task.state : 'unknown';
  const facts = [state, task.exitCode !== undefined && task.exitCode !== 0 ? `exit ${task.exitCode}` : '', status === undefined ? elapsedText(task, now) : ''].filter(Boolean).join(' · ');
  const tail = status && active(task) && !state ? status : '';
  const suffix = facts || tail ? `  ${theme.fg('dim', facts)}${facts && tail ? theme.fg('dim', ' · ') : ''}${tail}` : '';
  return truncateToWidth(`${stateGlyph(theme, task.exitCode ? 'failed' : task.state)} ${commandTitle(task, theme, width - visibleWidth(suffix) - 2)}${suffix}`, width, '…');
}
/** First command line with its program name in bold, `+N lines` when there is more, fit to `width`. */
function commandTitle(task: TaskDisplay, theme: RenderTheme, width: number): string {
  const parts = clean(taskCommand(task) ?? '').split('\n');
  const title = [task.command === undefined ? task.tool : '', parts[0]!.replace(/\s+/g, ' ').trim()].filter(Boolean).join(' ');
  const hint = parts.length > 1 ? ` +${parts.length - 1} line${parts.length === 2 ? "" : "s"}` : '';
  const head = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*\S+/.exec(title)?.[0] ?? '';
  return truncateToWidth(theme.bold(head) + title.slice(head.length), Math.max(1, width - visibleWidth(hint)), theme.fg('dim', '…')) + theme.fg('dim', hint);
}
/** Collapsed task row: the title line, then its rule — or the last error lines when failed. */
function collapsedRows(task: TaskDisplay, theme: RenderTheme, width: number, now: number, output?: string, wait?: WaitDisplay, status?: string, rule = true): string[] {
  const lines = [taskLine(task, theme, width, now, status)];
  if (failedTask(task)) {
    lines.push(...tailLines(output ?? task.output ?? task.outputTail ?? task.progress ?? '').slice(-2)
      .map(line => theme.fg('toolOutput', `  ${truncateToWidth(line, Math.max(1, width - 2), theme.fg('dim', '…'))}`)));
    return lines;
  }
  const line = rule ? ruleLine(task, theme, width, now, wait) : '';
  if (line) lines.push(line);
  return lines;
}
export function commandBlock(task: TaskDisplay, theme: RenderTheme, width: number): string[] {
  const raw = taskCommand(task);
  if (raw === undefined || (!task.args && !clean(raw).includes('\n') && !stripTerminalSequences(taskLine(task, theme, width)).includes('…'))) return [];
  return clean(raw).split('\n').map(line => theme.fg('toolOutput', `  ${line}`));
}
function tailLines(tail: string): string[] { return clean(tail).trimEnd().split('\n').filter(line => line.trim().length > 0); }
function footer(task: TaskDisplay, now: number, wait?: WaitDisplay): string {
  const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour12: false });
  const range = task.createdAt === undefined ? '' : task.endedAt !== undefined ? `${clock(task.createdAt)} → ${clock(task.endedAt)}`
    : active(task) ? `${clock(task.createdAt)} → now` : `started ${clock(task.createdAt)}`;
  const { timeout } = waitSeconds(wait ?? {}), ran = wait !== undefined ? elapsedText(task, now) : '';
  return [task.id, range, ran ? `ran ${ran}` : '', task.outputPath, task.recovered ? 'recovered' : '', task.isError && task.state !== 'failed' ? 'error reported' : '',
    task.notificationError ?? (task.notification === 'failed' ? 'notification failed' : ''), task.state === 'cancel_requested' ? 'cancel requested' : '',
    timeout !== undefined ? `timeout ${formatDuration(timeout)}` : ''].filter(Boolean).join(' · ');
}
function detailBlock(task: TaskDisplay, theme: RenderTheme, width: number, output = '', wait?: WaitDisplay, now = Date.now(), status?: string, withRule = true, maxLines = 40): string[] {
  const rule = failedTask(task) || !withRule ? '' : ruleLine(task, theme, width, now, wait);
  const allTail = tailLines(output);
  const omitted = Math.max(0, allTail.length - maxLines);
  const tail = [
    ...(omitted > 0 ? [theme.fg('dim', `  … ${omitted} earlier line${omitted === 1 ? '' : 's'}`)] : []),
    ...allTail.slice(-maxLines).map(line => theme.fg('toolOutput', `  ${line}`)),
  ];
  return [taskLine(task, theme, width, now, status), ...(rule ? [rule] : []),
    ...commandBlock(task, theme, width),
    ...tail,
    theme.fg('dim', `  ${footer(task, now, wait)}`)];
}
function taskCounts(tasks: readonly TaskDisplay[], theme: RenderTheme): string[] {
  const groups: [count: number, glyph: string, color: ThemeColor][] = [
    [tasks.filter(active).length, '●', 'warning'],
    [tasks.filter(task => !active(task) && failedTask(task)).length, '✕', 'error'],
    [tasks.filter(task => !active(task) && task.state === 'completed' && !task.exitCode).length, '✓', 'success'],
    [tasks.filter(task => !active(task) && task.state !== 'completed' && !failedTask(task)).length, '⊘', 'dim'],
  ];
  return groups.filter(([count]) => count > 0).map(([count, glyph, color]) => `${theme.fg(color, glyph)} ${theme.fg('dim', `${count}`)}`);
}
export function listHeading(tasks: TaskDisplay[], theme: RenderTheme): string {
  const counts = taskCounts(tasks, theme);
  return `${theme.bold('meantime')} list${counts.length ? ` ${counts.join(theme.fg('dim', ' · '))}` : ''}`;
}

/** Configured key labels for the panel footers; literals stay accepted even when remapped. */
export interface KeyHints { up: string; down: string; pageUp: string; pageDown: string; confirm: string }
const DEFAULT_KEY_HINTS: KeyHints = { up: '↑', down: '↓', pageUp: 'PgUp', pageDown: 'PgDn', confirm: 'Enter' };
export interface PanelView {
  tasks: readonly TaskDisplay[];
  selectedId?: string;
  scrollTop: number;
  pageSize: number;
  /** Concurrency cap, shown as `n/max running`. */
  maxRunning: number;
  previewLines: number;
  /** Selected task's recent output for the preview pane. */
  output: string;
  feedback?: { text: string; isError?: boolean };
  keyHints?: KeyHints;
}
export interface LogView {
  task: TaskDisplay;
  /** Output already wrapped by `wrapLog` at the same width. */
  lines: readonly string[];
  /** First shown line; undefined follows the tail. */
  top?: number;
  pageSize: number;
  feedback?: { text: string; isError?: boolean };
  keyHints?: KeyHints;
}
/** Panel heading: what is live and what went wrong come first, in words. */
function panelSummary(view: PanelView, theme: RenderTheme): string {
  const { tasks } = view;
  const running = tasks.filter(active).length, failed = tasks.filter(task => !active(task) && failedTask(task)).length;
  const done = tasks.filter(task => !active(task) && task.state === 'completed' && !task.exitCode).length;
  const cancelled = tasks.filter(task => !active(task) && !failedTask(task) && task.state === 'cancelled').length;
  const unknown = tasks.length - running - failed - done - cancelled;
  const unsent = tasks.filter(task => task.notification === 'failed').length;
  if (!tasks.length) return theme.fg('muted', 'no tasks');
  return [
    running ? theme.fg('warning', `${running}/${view.maxRunning} running`) : '',
    failed ? theme.fg('error', `${failed} failed`) : '',
    done ? theme.fg('success', `${done} done`) : '',
    cancelled ? theme.fg('dim', `${cancelled} cancelled`) : '',
    unknown ? theme.fg('dim', `${unknown} unknown`) : '',
    unsent ? theme.fg('error', `${unsent} notify failed`) : '',
  ].filter(Boolean).join(theme.fg('dim', ' · '));
}
/** Panel row: glyph and command on the left, state, exit, short id and time right-aligned. */
function panelRow(task: TaskDisplay, theme: RenderTheme, width: number, now: number): string {
  const state = task.state === 'cancel_requested' ? 'cancelling' : ['running', 'completed', 'failed'].includes(task.state) ? ''
    : ['waiting', 'queued', 'started', 'cancelled'].includes(task.state) ? task.state : 'unknown';
  const meta = theme.fg('dim', [state, task.exitCode ? `exit ${task.exitCode}` : '', task.notification === 'failed' ? 'notify failed' : '',
    shortId(task.id), elapsedText(task, now)].filter(Boolean).join(' · '));
  const glyph = `${stateGlyph(theme, task.exitCode ? 'failed' : task.state)} `;
  const command = commandTitle(task, theme, Math.max(1, width - visibleWidth(glyph + meta) - 2));
  const gap = Math.max(2, width - visibleWidth(glyph + command + meta));
  return truncateToWidth(`${glyph}${command}${' '.repeat(gap)}${meta}`, width, '…');
}
function fit(line: string, width: number): string { return truncateToWidth(line, Math.max(1, width), '…'); }
/** Master–detail panel: the task list on top, the selected task's live output below. */
export function renderTaskPanel(view: PanelView, theme: RenderTheme, width: number, now = Date.now()): string[] {
  width = Math.max(1, width);
  const divider = theme.fg('dim', '─'.repeat(width));
  const lines: string[] = [`${theme.bold('meantime')}  ${panelSummary(view, theme)}`, divider];
  const selected = view.tasks.find(task => task.id === view.selectedId);
  if (!selected) lines.push(theme.fg('muted', '  no background tasks'));
  else {
    const start = Math.max(0, Math.min(view.scrollTop, view.tasks.length - 1));
    const visible = view.tasks.slice(start, start + view.pageSize);
    if (start > 0) lines.push(theme.fg('dim', `  ↑ ${start} more`));
    for (const task of visible) {
      lines.push(`${task === selected ? theme.fg('accent', '▎ ') : '  '}${panelRow(task, theme, width - 2, now)}`);
    }
    const below = view.tasks.length - start - visible.length;
    if (below > 0) lines.push(theme.fg('dim', `  ↓ ${below} more`));
    lines.push(divider, theme.fg('dim', fit(footer(selected, now), width)));
    lines.push(...commandBlock(selected, theme, width - 2).slice(0, 3).map(line => fit(line, width)));
    const output = tailLines(view.output).slice(-view.previewLines).map(line => theme.fg('toolOutput', fit(`  ${line}`, width)));
    if (!output.length) output.push(theme.fg('muted', active(selected) ? '  no output yet' : '  no output'));
    while (output.length < view.previewLines) output.push('');
    lines.push(...output);
  }
  lines.push(divider);
  if (view.feedback) lines.push(theme.fg(view.feedback.isError ? 'error' : 'accent', view.feedback.text));
  const hints = view.keyHints ?? DEFAULT_KEY_HINTS;
  lines.push(theme.fg('dim', !selected ? 'q close' : `${hints.up}/${hints.down} select · ${hints.confirm} full log${active(selected) ? ' · c cancel' : ''} · q close`));
  return lines.flatMap(line => wrapTextWithAnsi(line, width));
}
/** Full output wrapped to the log view's text width; blank lines kept. */
export function wrapLog(output: string, width: number): string[] {
  const text = clean(output).trimEnd();
  return text ? text.split('\n').flatMap(line => line ? wrapTextWithAnsi(line, Math.max(1, width - 2)) : ['']) : [];
}
/** One task's whole output, scrollable; follows the tail until scrolled up. */
export function renderLogView(view: LogView, theme: RenderTheme, width: number, now = Date.now()): string[] {
  width = Math.max(1, width);
  const divider = theme.fg('dim', '─'.repeat(width));
  const total = view.lines.length, page = Math.max(1, view.pageSize);
  const start = Math.max(0, Math.min(view.top ?? Infinity, total - page)), shown = view.lines.slice(start, start + page);
  const position = total ? `${start + 1}–${start + shown.length} of ${total}${view.top === undefined ? ' · following' : ''}` : 'no output';
  const lines = [panelRow(view.task, theme, width, now), theme.fg('dim', fit(footer(view.task, now), width)), divider,
    ...shown.map(line => theme.fg('toolOutput', `  ${line}`)), divider];
  if (view.feedback) lines.push(theme.fg(view.feedback.isError ? 'error' : 'accent', view.feedback.text));
  const hints = view.keyHints ?? DEFAULT_KEY_HINTS;
  lines.push(theme.fg('dim', `${position} · ${hints.up}/${hints.down} ${hints.pageUp}/${hints.pageDown} g/G scroll${active(view.task) ? ' · c cancel' : ''} · Esc back · q close`));
  return lines.flatMap(line => wrapTextWithAnsi(line, width));
}
/**
 * Batch waits keep a title line under the call line; it names only what the
 * call line cannot: `all`, the pending count and the wait's own status.
 */
function waitTitle(details: Record<string, unknown>, theme: RenderTheme, now: number): string {
  const waitAll = details.waitAll === true;
  const pending = typeof details.pendingCount === 'number' && Number.isSafeInteger(details.pendingCount) && details.pendingCount > 0 ? details.pendingCount : undefined;
  return [waitAll ? 'wait all' : '', waitAll && pending !== undefined ? theme.fg('dim', `${pending} pending`) : '', waitStatus(details, theme, now)]
    .filter(Boolean).join(theme.fg('dim', ' · '));
}
/** Rows are measured at the real available width; expanded blocks alone wrap. */
function textAtWidth(build: (width: number) => string): Text {
  const text = new Text('', 0, 0), render = text.render.bind(text);
  text.render = width => { text.setText(build(width)); return render(width); };
  return text;
}
export function renderCompletion(message: { details?: unknown }, options: RenderOptions, theme: RenderTheme): Box | undefined {
  const details = isRecord(message.details) ? message.details : undefined;
  const tasks = (Array.isArray(details?.tasks) ? details.tasks : []).filter(isRecord) as unknown as TaskDisplay[];
  if (!tasks.length) return undefined;
  const box = new Box(0, 1, text => theme.bg('customMessageBg', text));
  box.addChild(textAtWidth(width => {
    const now = Date.now();
    return tasks.map(task => {
      const tail = typeof task.outputTail === 'string' ? task.outputTail : '';
      return options.expanded ? detailBlock(task, theme, width, tail, undefined, now).join('\n')
        : collapsedRows(task, theme, width, now, tail).join('\n');
    }).join(options.expanded ? '\n\n' : '\n');
  }));
  return box;
}
function resultTasks(details: unknown): { tasks: TaskDisplay[]; page: boolean } {
  if (!isRecord(details)) return { tasks: [], page: false };
  const raws = [...(Array.isArray(details.tasks) ? details.tasks : isRecord(details.task) ? [details.task] : typeof details.id === 'string' && typeof details.state === 'string' ? [details] : []),
    ...(Array.isArray(details.pending) ? details.pending : [])].filter(isRecord) as unknown as TaskDisplay[];
  return { tasks: [...new Map(raws.map(task => [task.id, task])).values()], page: Array.isArray(details.tasks) || isRecord(details.task) };
}
export function detachReasonSuffix(reason: string | undefined, autoDetachMs: number): string {
  return reason === 'timeout' ? ` (${autoDetachMs / 1000}s timeout)` : reason === 'shortcut' ? ' (manual detach)' : reason === 'steer' ? ' (steered)' : '';
}
export function renderTaskResult(result: ResultLike & { details?: unknown }, options: RenderOptions & { expanded: boolean },
  theme: RenderTheme, context: { args?: unknown }, isHandle: boolean, autoDetachMs = 0): Text {
  const details = isRecord(result.details) ? result.details : undefined;
  const { tasks, page } = resultTasks(details);
  return textAtWidth(width => {
    // Final results are snapshots: freeze active tasks at the producer's clock
    // instead of letting them grow on every later re-render.
    const now = !options.isPartial && typeof details?.snapshotAt === 'number' && Number.isFinite(details.snapshotAt) ? details.snapshotAt : Date.now();
    if (isHandle && tasks[0]) {
      const task = tasks[0];
      return `\n${options.expanded ? detailBlock(task, theme, width, undefined, undefined, now).join('\n')
        : `${stateGlyph(theme, task.exitCode ? 'failed' : task.state)} ${theme.fg('dim', `${task.state === 'running' ? 'running in background' : 'background'}${detachReasonSuffix(task.detachReason, autoDetachMs)}`)}`}`;
    }
    const isWait = isRecord(context.args) && context.args.action === 'wait', lines: string[] = [];
    if (isRecord(context.args) && context.args.action === 'list' && Array.isArray(details?.tasks) && !tasks.length) {
      lines.push(listHeading([], theme), theme.fg('dim', 'no tasks'));
    }
    // One waited task is one row: the wait speaks on its right. Batches keep a title line.
    const solo = isWait && details !== undefined && details.waitAll !== true && tasks.length === 1;
    // An unknown window leaves a lone row its own clock. Batch rows are plain task rows:
    // the title carries the wait's status and its one rule.
    const status = solo ? waitStatus(details, theme, now) || undefined : undefined;
    const rowWait = solo ? details : undefined, rowRule = !(isWait && !solo);
    if (isWait && details && !solo) {
      const title = waitTitle(details, theme, now), rule = waitRule(details, theme, width, now);
      if (title) lines.push(title);
      if (rule) lines.push(rule);
      if ((details.waitAll === true || (!tasks.length && Array.isArray(details.tasks))) && details.pendingCount === 0) lines.push(theme.fg('dim', 'no pending tasks'));
    }
    if (tasks.length && (isWait || page)) {
      const isCancel = isRecord(context.args) && context.args.action === 'cancel';
      const isList = !isWait && !isCancel;
      const shown = isList && !options.expanded ? previewTasks(tasks) : tasks;
      if (isList) lines.push(listHeading(tasks, theme) + theme.fg('dim', options.expanded ? ' ▴' : ' ▾'));
      if (options.expanded && !isList) {
        lines.push(tasks.map(task => detailBlock(task, theme, width,
          isWait ? options.isPartial ? task.outputTail ?? task.progress : task.output : task.outputTail, rowWait, now, status, rowRule).join('\n')).join('\n\n'));
      } else {
        lines.push(...shown.map(task => collapsedRows(task, theme, width, now,
          isWait && !options.expanded ? options.isPartial ? task.outputTail ?? task.progress : task.output : undefined, rowWait, status, rowRule).join('\n')));
      }
      if (isList) {
        const hidden = typeof details?.remainingCount === 'number' ? details.remainingCount : 0;
        const more = hidden + tasks.length - shown.length;
        if (more) lines.push(theme.fg('dim', `+${more} more`));
      }
    }
    if (!lines.length) {
      if (isRecord(context.args) && context.args.action === 'list') lines.push(listHeading([], theme));
      lines.push(...result.content.filter(b => b.type === 'text' && typeof b.text === 'string').flatMap(b => tailLines(b.text!)).map(line => theme.fg('toolOutput', line)));
    }
    return `\n${lines.join('\n')}`;
  });
}
export function renderMeantimeCall(args: unknown, theme: RenderTheme): Text {
  const action = isRecord(args) && typeof args.action === 'string' ? args.action : 'list';
  const timeout = isRecord(args) && typeof args.timeout === 'number' ? ` · ${formatDuration(args.timeout)}` : '';
  return new Text(`${theme.fg('toolTitle', theme.bold('meantime'))} ${theme.fg('accent', action)}${theme.fg('dim', timeout)}`, 0, 0);
}
