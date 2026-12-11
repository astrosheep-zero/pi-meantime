import type { PluginClientContext } from "@getpaseo/plugin/client";
import { MeantimeBoard } from "./client/board.js";
import { CodemodeCard } from "./client/codemode-card.js";
import { contributeComposerPills } from "./client/pill.js";
import { MeantimeTaskCard } from "./client/task-card.js";
import { codemodeCardSchema, recognizeCodemodeCall } from "./shared/codemode.js";
import { cardDataSchema, recognizeTimelineToolCall } from "./shared/tasks.js";

export default function contribute(client: PluginClientContext) {
  const removals = [
    client.addTimelineTransformer({
      id: "meantime-task",
      query: { itemType: "tool_call" },
      transform({ item }) {
        const data = recognizeTimelineToolCall(item);
        if (!data) return undefined;
        return {
          items: [{
            type: "plugin" as const,
            kind: "meantime-task",
            version: 1,
            data,
          }],
        };
      },
    }),
    client.addTimelineRenderer({
      kind: "meantime-task",
      version: 1,
      schema: cardDataSchema,
      Component: MeantimeTaskCard,
    }),
    client.addTimelineTransformer({
      id: "codemode-call",
      query: { itemType: "tool_call" },
      transform({ item }) {
        const data = recognizeCodemodeCall(item);
        return data ? { items: [{ type: "plugin", kind: "codemode-call", version: 1, data }] } : undefined;
      },
    }),
    client.addTimelineRenderer({
      kind: "codemode-call",
      version: 1,
      schema: codemodeCardSchema,
      Component: CodemodeCard,
    }),
    client.addWorkspacePanel({
      id: "meantime-board",
      title: "meantime list",
      icon: "Layers",
      context: "agent",
      locations: ["workspace", "explorer"],
      Component: MeantimeBoard,
    }),
    client.addCommandCenterItem({
      id: "open-meantime-board",
      title: "meantime list",
      icon: "Layers",
      context: "agent",
      onSelect({ openPanel }) {
        openPanel("meantime-board");
      },
    }),
    contributeComposerPills(client),
  ];
  return () => { for (const remove of removals) remove(); };
}
