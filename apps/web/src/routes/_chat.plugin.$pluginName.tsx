import { createFileRoute, notFound } from "@tanstack/react-router";

import { pluginPageNamed } from "~/plugins/host";

export const Route = createFileRoute("/_chat/plugin/$pluginName")({
  beforeLoad: ({ params }) => {
    if (pluginPageNamed(params.pluginName) === undefined) throw notFound();
  },
  component: function PluginPageRoute() {
    const { pluginName } = Route.useParams();
    const Page = pluginPageNamed(pluginName);
    return Page ? <Page /> : null;
  },
});
