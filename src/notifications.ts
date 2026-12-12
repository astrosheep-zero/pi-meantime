import type { AgentSession } from '@earendil-works/pi-coding-agent';
import type { Snapshot, TaskRuntime } from './runtime.ts';
import { isRecord } from './schema.ts';

type Message = Parameters<AgentSession['sendCustomMessage']>[0];
type DeliveryEntry = { type: string; customType?: string; details?: unknown };
type Handoff = { boundary: boolean };
export interface DeliveryEvent {
  type: string;
  message?: { role: string; customType?: string; content?: unknown; details?: unknown };
  steering?: readonly string[];
}
export interface DeliveryHost {
  subscribe(listener: (event: DeliveryEvent) => void): () => void;
  waitForIdle(): Promise<void>;
}

/** Keep completions in runtime's outbox until a public boundary or idle handoff.
 * Message events signal progress; only a matching session entry confirms delivery. */
export class CompletionDelivery {
  private boundaries = 0;
  private staged = 0;
  private stopped = false;
  private wakeSuppressed = false;
  private closed = false;
  private waking = false;
  private awaitingIdle = false;
  private unconfirmed = new Map<string, Handoff>();
  private consumed = new Set<string>();
  private retry?: ReturnType<typeof setTimeout>;
  private ready?: ReturnType<typeof setImmediate>;
  private unsubscribe: () => void;
  private runtime: TaskRuntime;
  private host: DeliveryHost;
  private isIdle: () => boolean;
  private entries: () => readonly DeliveryEntry[];
  private message: (tasks: Snapshot[]) => Message;
  private sendCustomMessage: AgentSession['sendCustomMessage'];

  constructor(runtime: TaskRuntime, host: DeliveryHost, isIdle: () => boolean, entries: () => readonly DeliveryEntry[],
    message: (tasks: Snapshot[]) => Message, sendCustomMessage: AgentSession['sendCustomMessage']) {
    this.runtime = runtime; this.host = host; this.isIdle = isIdle; this.entries = entries;
    this.message = message; this.sendCustomMessage = sendCustomMessage;
    this.unsubscribe = host.subscribe(event => {
      if (event.type === 'message_end' && event.message?.role === 'custom'
        && event.message.customType === 'meantime-completion') this.hostReady();
    });
  }

  send(tasks: Snapshot[]): void | false {
    const boundary = this.boundaries > 0;
    if (this.closed || this.retry) return false;
    // Busy completions stay ours: no steering queue, interception or withdrawal.
    if (!boundary && (this.waking || !this.isIdle())) {
      this.waitForHost();
      return false;
    }
    const ids = tasks.map(task => task.id);
    const handoff = { boundary };
    for (const id of ids) this.unconfirmed.set(id, handoff);
    const triggerTurn = !boundary && !this.stopped && !this.wakeSuppressed;
    if (triggerTurn) this.waking = true;
    let checkOnResolve = false;
    const finish = (rejected: boolean, error?: unknown) => {
      if (this.closed) return;
      if (triggerTurn) this.waking = false;
      // A run can swallow an append failure or reject after a successful append.
      if (rejected || checkOnResolve) {
        this.flushReceipts();
        if (this.fail(ids.filter(id => this.unconfirmed.get(id) === handoff), rejected ? error : 'no notification entry after send')) return;
      }
      this.hostReady();
    };
    try {
      const pending = this.sendCustomMessage(this.message(tasks), { triggerTurn });
      // During settled dispatch Pi can defer a trigger past its returned Promise.
      checkOnResolve = !boundary && (!triggerTurn || !this.isIdle());
      if (boundary) { this.staged += tasks.length; this.waitForHost(); }
      void pending.then(() => finish(false), error => finish(true, error));
    } catch (error) { finish(true, error); }
  }

  private fail(ids: string[], error: unknown): boolean {
    if (!ids.length) return false;
    for (const id of ids) this.unconfirmed.delete(id);
    const delay = this.runtime.notificationFailed(ids, error);
    if (delay !== undefined) this.wakeSuppressed = true;
    if (!delay) return false;
    if (!this.stopped && !this.retry) {
      this.retry = setTimeout(() => {
        this.retry = undefined;
        if (!this.closed) this.runtime.flushNotifications();
      }, delay);
      this.retry.unref();
    }
    return true;
  }

  private waitForHost(): void {
    if (this.awaitingIdle || this.isIdle()) return;
    this.awaitingIdle = true;
    const ready = () => { this.awaitingIdle = false; this.hostReady(); };
    void this.host.waitForIdle().then(ready, ready);
  }

  async atBoundary(resume = false): Promise<boolean> {
    if (this.closed) return false;
    if (resume) { this.stopped = false; this.wakeSuppressed = false; }
    const before = this.staged;
    this.flushReceipts();
    this.boundaries++;
    try {
      await this.runtime.flushNotificationsAtBoundary();
      return this.staged > before;
    } finally { this.boundaries--; }
  }

  settled(aborted = false): void {
    if (aborted) {
      this.stopped = true; this.wakeSuppressed = true;
      clearTimeout(this.retry); this.retry = undefined;
    }
    this.hostReady();
  }

  private hostReady(): void {
    if (this.closed || this.ready) return;
    // Leave host dispatch before looking for the appended entry.
    this.ready = setImmediate(() => {
      this.ready = undefined;
      if (this.closed) return;
      this.flushReceipts();
      if (this.isIdle()) {
        // Pi acknowledges staging before its boundary drain. If the drain
        // failed, there is no send rejection to release these reservations.
        const missing = [...this.unconfirmed].flatMap(([id, handoff]) => handoff.boundary ? [id] : []);
        if (this.fail(missing, 'no notification entry after the run')) return;
      }
      this.runtime.flushNotifications();
    });
  }

  private flushReceipts(): void {
    if (this.unconfirmed.size) {
      const confirmed: string[] = [];
      for (const entry of this.entries()) {
        if (entry.type !== 'custom_message' || entry.customType !== 'meantime-completion' || !isRecord(entry.details)) continue;
        const ids = entry.details.taskIds;
        if (Array.isArray(ids)) for (const id of ids) {
          if (typeof id === 'string' && this.unconfirmed.delete(id)) confirmed.push(id);
        }
        if (!this.unconfirmed.size) break;
      }
      if (confirmed.length) {
        this.runtime.notificationConsumed(confirmed);
        for (const id of confirmed) this.consumed.add(id);
      }
    }
    if (!this.consumed.size) return;
    const ids = [...this.consumed];
    if (this.runtime.notificationDurable(ids)) for (const id of ids) this.consumed.delete(id);
  }

  close(): void {
    this.closed = true;
    this.unconfirmed.clear();
    this.consumed.clear();
    clearTimeout(this.retry); this.retry = undefined;
    clearImmediate(this.ready); this.ready = undefined;
    this.unsubscribe();
  }
}
