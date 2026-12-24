// The Pi sync Settings kind's page, discovered by the Installation Settings plugin, plus the plugin's texts.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { ComputerIcon, thingPage } from "@earendil-works/pi-roam/v1/web";

import { PiSyncSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { PiSyncSettingsForm, SETTINGS_READ } from "./pi-sync-settings.tsx";

export default defineFacet((_host, self) => {
  thingPage(self, PiSyncSettingsKind, {
    title: messages.message("kindTitle"),
    icon: ComputerIcon,
    views: [],
    settings: { component: PiSyncSettingsForm, read: SETTINGS_READ },
  });
  self.contribute(Translations, messages.translations);
});
