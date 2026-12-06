import "./src/ui/usage-hud.css";
import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { ComposerUsagePill } from "./src/ui/ComposerUsagePill";
import { SidebarUsageCard } from "./src/ui/SidebarUsageCard";

const SettingsPanel = experimental_lazy(() =>
  import("./src/ui/SettingsPanel.js").then((mod) => ({
    default: mod.SettingsPanel,
  })),
);

export default definePluginApp((app) => {
  app.experimental_sidebarFooter.register({
    kind: "disclosure",
    id: "usage-hud",
    label: "Usage HUD",
    icon: "ChartColumn",
    component: SidebarUsageCard,
  });

  app.composer.customize({
    id: "usage-hud-composer",
    scopes: ["thread", "new-thread"],
    actions: [{ id: "usage-pill", component: ComposerUsagePill }],
  });

  app.slots.settingsSection({
    id: "usage-hud",
    title: "Visible providers & live quotas",
    description:
      "Toggle which providers appear in the Usage HUD sidebar card and the composer 5-hour limit indicator.",
    component: SettingsPanel,
  });
});
