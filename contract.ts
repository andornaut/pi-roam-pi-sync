// The install-wide Pi sync Settings kind. An empty agentDir keeps Pi's environment/default location.
import {
  editor,
  method,
  obj,
  opt,
  type Static,
  str,
  viewer,
} from "@earendil-works/pi-roam/v1";

import { messages } from "./messages.ts";
import { piSyncPlugin } from "./plugin.ts";

/** The Settings thing's display name in Installation Settings. */
export const SETTINGS_NAME = "Pi sync";

/** The Pi agent directory, or empty to use PI_CODING_AGENT_DIR and then ~/.pi/agent. */
export const AgentDir = str({ max: 4096 });

/** The complete stored settings value. */
export const PiSyncSettingsValue = obj({ agentDir: AgentDir });
export type PiSyncSettingsValue = Static<typeof PiSyncSettingsValue>;

/** A partial settings change; omitted fields keep their current values. */
export const PiSyncSettingsChange = obj({ agentDir: opt(AgentDir) });

/** One install-wide Pi agent directory, fixed at Pi and editable by people at Editor. */
export const PiSyncSettingsKind = piSyncPlugin.thing("settings", {
  version: 1,
  state: { agentDir: AgentDir },
  methods: {
    configure: method(PiSyncSettingsChange, PiSyncSettingsValue),
  },
  ticks: {
    read: {
      label: messages.message("tickRead"),
      gives: ["agentDir"],
      atLeast: viewer,
    },
    edit: {
      label: messages.message("tickEdit"),
      for: "people",
      gives: ["read", "configure"],
      atLeast: editor,
    },
  },
  input: obj({ agentDir: opt(AgentDir) }),
  seed: { name: SETTINGS_NAME, input: {} },
});
