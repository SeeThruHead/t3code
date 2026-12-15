import type { T3Plugin } from "./api";

const discovered = import.meta.glob<{ readonly default: T3Plugin }>("../../plugins/*/index.tsx", {
  eager: true,
});

const installedPlugins: ReadonlyArray<T3Plugin> = Object.values(discovered).map(
  (module) => module.default,
);

const firstProvided = <K extends keyof T3Plugin>(key: K): T3Plugin[K] | undefined =>
  installedPlugins.find((plugin) => plugin[key] !== undefined)?.[key];

export const PluginSidebarThreadList = firstProvided("SidebarThreadList");

export const PluginChatHeaderStart = firstProvided("ChatHeaderStart");

export const pluginFoldsMessage = (
  input: Parameters<NonNullable<T3Plugin["foldMessage"]>>[0],
): boolean | undefined =>
  installedPlugins
    .map((plugin) => plugin.foldMessage?.(input))
    .find((verdict) => verdict !== undefined);

export const pluginPageNamed = (name: string): T3Plugin["Page"] =>
  installedPlugins.find((plugin) => plugin.name === name)?.Page;
