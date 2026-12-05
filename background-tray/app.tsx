// bb-plugin-background-tray — frontend entry.
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import "./src/ui/tray.css";
import { mountHideNative } from "./src/ui/hide-native";
import { BackgroundTrayBanner } from "./src/ui/tray";

const SETTINGS_URL = "/api/v1/plugins/background-tray/http/settings";

export default definePluginApp((app) => {
  app.composer.customize({
    id: "background-tray",
    scopes: ["thread"],
    banners: [
      {
        id: "background-tray",
        chrome: "bare",
        component: BackgroundTrayBanner,
      },
    ],
  });

  app.contentScripts.register({
    id: "hide-native-background-tray",
    mount({ signal }) {
      return mountHideNative({
        signal,
        enabled: async () => {
          const response = await fetch(SETTINGS_URL, { signal });
          if (!response.ok) return true;
          const data = (await response.json()) as { hideNativeTray?: unknown };
          return data.hideNativeTray !== false;
        },
      });
    },
  });
});
