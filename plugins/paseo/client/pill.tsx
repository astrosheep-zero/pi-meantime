import type {
  PluginButtonContentProps,
  PluginButtonIconProps,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/react-native";
import { useEffect, useSyncExternalStore, type ComponentType } from "react";
import { Pressable, Text, View } from "react-native";
import type { PillPresentation, PillTone } from "../shared/pill.js";
import { isActiveTask } from "../shared/tasks.js";
import { TintedCard } from "./card.js";
import {
  attachAgentPillRegistration,
  disposeAgentPill,
  ensureAgentHydrated,
  getAgentPillSnapshot,
  setActivePaseo,
  subscribeAgentPill,
} from "./pill-store.js";
import { dividerColor, frameColor, secondaryColor } from "./rows.js";
import { ListCard, ListTitle } from "./task-card.js";
import { Pip, StatusRule } from "./task-view.js";
import { typography } from "./typography.js";

function makeLampIcon(tone: PillTone) {
  return function MeantimePillIcon({ theme, size }: PluginButtonIconProps) {
    return (
      <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
        <Pip tone={tone} colors={theme.colors} />
      </View>
    );
  };
}

const LAMP_ICONS: Record<PillTone, ComponentType<PluginButtonIconProps>> = {
  run: makeLampIcon("run"),
  ok: makeLampIcon("ok"),
  bad: makeLampIcon("bad"),
  neutral: makeLampIcon("neutral"),
};

function makePopover(client: PluginClientContext) {
  return function MeantimePillPopover(props: PluginButtonContentProps) {
    const { theme, layout, close, workspaceId } = props;
    const agentId = props.context === "agent" ? props.agentId : "";
    const colors = theme.colors;
    const type = typography(theme, layout.platform);
    const state = useSyncExternalStore(
      listener => (agentId ? subscribeAgentPill(agentId, listener) : () => {}),
      () => getAgentPillSnapshot(agentId),
      () => getAgentPillSnapshot(agentId),
    );

    useEffect(() => {
      if (agentId) ensureAgentHydrated(agentId);
    }, [agentId]);

    const hasActive = state.tasks.some(isActiveTask);

    return (
      <View style={{ width: layout.compact ? undefined : 460, maxWidth: "100%", backgroundColor: colors.surface0 }}>
        <ScrollView
          style={{ maxHeight: layout.compact ? 400 : 360 }}
          contentContainerStyle={{ padding: layout.compact ? 10 : 12, gap: 8 }}
        >
          {state.error ? (
            <TintedCard colors={colors} tone="bad" layout={layout}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Pip tone="bad" colors={colors} />
                <ListTitle theme={theme} layout={layout} flex />
              </View>
              <StatusRule colors={colors} />
              <Text style={{ ...type.code, color: secondaryColor(colors) }}>{state.error}</Text>
            </TintedCard>
          ) : null}
          {state.loading && state.tasks.length === 0 ? (
            <Text style={{ ...type.sm, paddingVertical: 8, color: frameColor(colors) }}>Loading tasks…</Text>
          ) : (
            <ListCard
              theme={theme}
              layout={layout}
              defaultOpen
              data={{
                source: "meantime",
                action: "list",
                tasks: [...state.tasks],
                total: state.tasks.length,
                remainingCount: 0,
                live: true,
              }}
              hint={hasActive ? "Ask the agent to cancel a task." : undefined}
            />
          )}
        </ScrollView>
        {agentId ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "flex-end",
              paddingHorizontal: layout.compact ? 12 : 14,
              paddingVertical: 8,
              borderTopWidth: 0.5,
              borderTopColor: dividerColor(colors),
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open meantime board"
              onPress={() => {
                close();
                client.openPanel("meantime-board", { workspaceId, agentId });
              }}
              style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 2, paddingHorizontal: 4 }}
            >
              <Icon name="Layers" size={12} color={secondaryColor(colors)} />
              <Text style={{ ...type.sm, color: colors.foreground }}>Open board</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    );
  };
}

/** Register live per-agent composer capsules showing background task status and a quick task popover. */
export function contributeComposerPills(client: PluginClientContext): () => void {
  setActivePaseo(client);
  const lifetime = new AbortController();
  const Popover = makePopover(client);
  const trackedWorkspace = new Map<string, string>();

  const register = (agent: {
    id: string;
    workspaceId?: string | null;
    provider?: string;
    status?: string;
    archivedAt?: string | null;
  }) => {
    if (lifetime.signal.aborted) return;
    if (!agent.workspaceId || agent.provider !== "pi" || agent.archivedAt) {
      trackedWorkspace.delete(agent.id);
      disposeAgentPill(agent.id);
      return;
    }
    const workspaceId = agent.workspaceId;
    const running = agent.status === "running";
    if (trackedWorkspace.get(agent.id) === workspaceId) {
      if (running) ensureAgentHydrated(agent.id);
      return;
    }
    trackedWorkspace.set(agent.id, workspaceId);
    const initial = getAgentPillSnapshot(agent.id).presentation;
    const registration = client.addComposerPill({
      id: "meantime",
      workspaceId,
      agentId: agent.id,
      button: {
        title: initial.title,
        label: initial.label,
        icon: LAMP_ICONS[initial.tone],
        visible: initial.visible,
        behavior: { kind: "popover", Content: Popover },
      },
    });
    const syncButton = (next: PillPresentation) => {
      registration.update({
        title: next.title,
        label: next.label,
        icon: LAMP_ICONS[next.tone],
        visible: next.visible,
      });
    };
    attachAgentPillRegistration(agent.id, workspaceId, registration, syncButton, running);
  };

  const removeAll = () => {
    for (const agentId of trackedWorkspace.keys()) disposeAgentPill(agentId);
    trackedWorkspace.clear();
  };

  void client.paseo.agents
    .list({ subscribe: {}, signal: lifetime.signal })
    .then(({ subscription }) => {
      subscription.subscribe({
        snapshot: ({ entries }) => {
          removeAll();
          for (const { agent } of entries) register(agent);
        },
        update: message => {
          if (message.type !== "agent_update") return;
          const update = message.payload;
          if (update.kind === "upsert") return register(update.agent);
          trackedWorkspace.delete(update.agentId);
          disposeAgentPill(update.agentId);
        },
      });
      return undefined;
    })
    .catch(error => {
      if (!lifetime.signal.aborted) console.error("pi-meantime pill agent observation failed", error);
    });

  return () => {
    lifetime.abort();
    removeAll();
    setActivePaseo(undefined);
  };
}
