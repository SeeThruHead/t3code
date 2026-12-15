import type { ComponentType } from "react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import type { TimelineRow } from "~/components/chat/timelineRowContext";

export type PluginTimelineMessage = Extract<TimelineRow, { kind: "message" }>["message"];

export type PluginChatHeaderProps = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onOpenThread: (threadId: ThreadId) => void;
};

export type PluginMessageFoldInput = {
  readonly environmentId: EnvironmentId;
  readonly message: PluginTimelineMessage;
};

export type T3Plugin = {
  readonly name: string;
  readonly SidebarThreadList?: ComponentType;
  readonly ChatHeaderStart?: ComponentType<PluginChatHeaderProps>;
  readonly foldMessage?: (input: PluginMessageFoldInput) => boolean | undefined;
  readonly Page?: ComponentType;
};

export const definePlugin = (plugin: T3Plugin): T3Plugin => plugin;
