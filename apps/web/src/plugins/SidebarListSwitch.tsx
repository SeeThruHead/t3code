import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";

import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { environmentServerConfigsAtom } from "~/state/server";

import { PluginSidebarThreadList, sidebarPluginName } from "./host";

const SidebarList = Schema.Literals(["plugin", "threads"]);
type SidebarList = typeof SidebarList.Type;

const captainModeAtom = Atom.make((get) =>
  [...get(environmentServerConfigsAtom).values()].some(
    ({ settings }) => settings.captainModeEnabled === true,
  ),
);

const useChosenSidebarList = () =>
  useLocalStorage<SidebarList, SidebarList>("t3code:sidebar-list:v1", "plugin", SidebarList);

export function usePluginListShown(): boolean {
  const captainMode = useAtomValue(captainModeAtom);
  const [chosen] = useChosenSidebarList();
  if (PluginSidebarThreadList === undefined) return false;
  return !captainMode || chosen === "plugin";
}

export function SidebarListSwitch() {
  const gt = useGT();
  const captainMode = useAtomValue(captainModeAtom);
  const [chosen, choose] = useChosenSidebarList();
  if (PluginSidebarThreadList === undefined || !captainMode) return null;
  return (
    <ToggleGroup
      aria-label={gt`Threads`}
      className="mx-2 mt-1"
      value={[chosen]}
      onValueChange={(next) =>
        choose((current) => SidebarList.literals.find((list) => list === next[0]) ?? current)
      }
    >
      <Toggle value="plugin">
        <span className="capitalize">{sidebarPluginName}</span>
      </Toggle>
      <Toggle value="threads">{gt`Threads`}</Toggle>
    </ToggleGroup>
  );
}
