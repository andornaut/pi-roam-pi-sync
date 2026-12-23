// The maker of the plugin's names. It imports nothing of the plugin's, so every file can import it without a cycle.

import { plugin } from "@earendil-works/pi-roam/v1";

export const piSyncPlugin = plugin("andornaut.pi-sync");
