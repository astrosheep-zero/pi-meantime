import type { PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import { pillPresentation, type PillPresentation } from "../shared/pill.js";
import { foldItem, mergeTasks, sortTasks, type TaskSummary } from "../shared/tasks.js";
import { loadBoardTasks } from "./board-data.js";

type PaseoApi = PluginClientContext["paseo"];

export interface AgentPillSnapshot {
  readonly tasks: readonly TaskSummary[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly presentation: PillPresentation;
}

const EMPTY_SNAPSHOT: AgentPillSnapshot = {
  tasks: [],
  loading: false,
  error: null,
  presentation: pillPresentation([]),
};

interface AgentPillEntry {
  readonly agentId: string;
  workspaceId?: string;
  byId: Map<string, TaskSummary>;
  snapshot: AgentPillSnapshot;
  hydrated: boolean;
  generation: number;
  loadingBuffer?: unknown[];
  loadAbort?: AbortController;
  timelineUnsub?: () => void;
  registration?: PluginButtonRegistration;
  syncButton?: (presentation: PillPresentation) => void;
  readonly listeners: Set<() => void>;
}

let activePaseo: PaseoApi | undefined;
const entries = new Map<string, AgentPillEntry>();

function getOrCreate(agentId: string): AgentPillEntry {
  let entry = entries.get(agentId);
  if (!entry) {
    entry = {
      agentId,
      byId: new Map(),
      snapshot: EMPTY_SNAPSHOT,
      hydrated: false,
      generation: 0,
      listeners: new Set(),
    };
    entries.set(agentId, entry);
  }
  return entry;
}

function commit(entry: AgentPillEntry, patch?: { loading?: boolean; error?: string | null }): void {
  const tasks = sortTasks([...entry.byId.values()]);
  const presentation = pillPresentation(tasks);
  const loading = patch?.loading ?? entry.snapshot.loading;
  const error = patch?.error !== undefined ? patch.error : entry.snapshot.error;
  entry.snapshot = { tasks, loading, error, presentation };
  entry.syncButton?.(presentation);
  for (const listener of entry.listeners) listener();
}

function startLoad(entry: AgentPillEntry): void {
  const paseo = activePaseo;
  if (!paseo) return;
  const handle = paseo.agents.ref(entry.agentId);
  entry.loadAbort?.abort();
  const controller = new AbortController();
  entry.loadAbort = controller;
  const ticket = ++entry.generation;
  const updates: unknown[] = [];
  entry.loadingBuffer = updates;
  commit(entry, { loading: true, error: null });
  loadBoardTasks(handle.timeline, controller.signal)
    .then(history => {
      if (controller.signal.aborted || ticket !== entry.generation) return;
      const byId = new Map(history.map(task => [task.id, task]));
      for (const item of updates) foldItem(byId, item);
      entry.byId = byId;
      entry.hydrated = true;
      entry.loadingBuffer = undefined;
      commit(entry, { loading: false, error: null });
    })
    .catch((cause: unknown) => {
      if (controller.signal.aborted || ticket !== entry.generation) return;
      entry.loadingBuffer = undefined;
      commit(entry, { loading: false, error: cause instanceof Error ? cause.message : String(cause) });
    });
}

function attachTimeline(entry: AgentPillEntry, hydrate: boolean): void {
  const paseo = activePaseo;
  if (!paseo) return;
  if (!entry.timelineUnsub) {
    const handle = paseo.agents.ref(entry.agentId);
    const subscription = handle.timeline.subscribe(event => {
      const inner = event.event;
      if (inner.type === "replacement" || inner.type === "subscription_restored") {
        if (entry.hydrated || entry.snapshot.tasks.length > 0 || entry.listeners.size > 0) startLoad(entry);
        return;
      }
      if (inner.type !== "timeline") return;
      entry.loadingBuffer?.push(inner.item);
      if (foldItem(entry.byId, inner.item)) {
        commit(entry);
        if (!entry.hydrated && !entry.loadingBuffer) startLoad(entry);
      }
    });
    entry.timelineUnsub = () => { subscription(); };
    if (hydrate && !entry.hydrated && !entry.loadingBuffer) {
      subscription.ready
        .then(() => { if (entry.timelineUnsub && !entry.hydrated && !entry.loadingBuffer) startLoad(entry); })
        .catch(() => {});
      return;
    }
  }
  if (hydrate && !entry.hydrated && !entry.loadingBuffer) startLoad(entry);
}

/** Observe tasks already rendered by a timeline card for this agent. */
export function observeAgentTasks(agentId: string, tasks: readonly TaskSummary[]): void {
  if (!agentId || tasks.length === 0) return;
  const entry = getOrCreate(agentId);
  if (mergeTasks(entry.byId, tasks)) commit(entry);
  attachTimeline(entry, true);
}

/** Sync full-history tasks folded by the workspace board panel. */
export function syncBoardTasks(agentId: string, tasks: readonly TaskSummary[]): void {
  if (!agentId) return;
  const entry = getOrCreate(agentId);
  entry.byId = new Map(tasks.map(task => [task.id, task]));
  entry.hydrated = true;
  commit(entry, { loading: false, error: null });
  attachTimeline(entry, false);
}

/** Ensure full task history and live updates are active when the popover opens. */
export function ensureAgentHydrated(agentId: string): void {
  const entry = getOrCreate(agentId);
  attachTimeline(entry, true);
}

export function getAgentPillSnapshot(agentId: string): AgentPillSnapshot {
  return entries.get(agentId)?.snapshot ?? EMPTY_SNAPSHOT;
}

export function subscribeAgentPill(agentId: string, listener: () => void): () => void {
  const entry = getOrCreate(agentId);
  entry.listeners.add(listener);
  return () => { entry.listeners.delete(listener); };
}

export function disposeAgentPill(agentId: string): void {
  const entry = entries.get(agentId);
  if (!entry) return;
  entry.loadAbort?.abort();
  entry.timelineUnsub?.();
  entry.registration?.remove();
  entries.delete(agentId);
}

export function attachAgentPillRegistration(
  agentId: string,
  workspaceId: string,
  registration: PluginButtonRegistration,
  syncButton: (presentation: PillPresentation) => void,
  running: boolean,
): void {
  const entry = getOrCreate(agentId);
  entry.registration?.remove();
  entry.workspaceId = workspaceId;
  entry.registration = registration;
  entry.syncButton = syncButton;
  syncButton(entry.snapshot.presentation);
  if (running || entry.snapshot.tasks.length > 0 || entry.listeners.size > 0) {
    attachTimeline(entry, entry.snapshot.tasks.length > 0 || entry.listeners.size > 0);
  }
}

export function setActivePaseo(client: PluginClientContext | undefined): void {
  activePaseo = client?.paseo;
  if (!client) {
    for (const agentId of [...entries.keys()]) disposeAgentPill(agentId);
  }
}
