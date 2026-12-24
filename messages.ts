// Text shown by the Pi sync Settings kind and its form.
import { piSyncPlugin } from "./plugin.ts";

export const messages = piSyncPlugin.messages({
  en: {
    kindTitle: "Pi sync",
    tickRead: "Read Pi sync settings",
    tickEdit: "Edit Pi sync settings",
    settingsNote:
      "Choose the Pi agent directory whose settings.json this plugin mirrors. " +
      "The model, filter and compaction values still come from their own Pi Roam settings.",
    agentDirLabel: "Pi agent directory",
    agentDirHelp:
      "Leave blank to use PI_CODING_AGENT_DIR, or ~/.pi/agent when it is unset. " +
      "A nonblank value takes precedence. Use an absolute path or a leading ~/ so both processes resolve it alike. " +
      "Start Pi with pi --agent-dir <dir> so it reads the same directory.",
    agentDirDefault: "PI_CODING_AGENT_DIR or ~/.pi/agent",
    agentDirPlaceholder: "~/.pi/agent",
  },
});
