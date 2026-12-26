// Text shown by the Pi sync Settings kind and its form.
import { piSyncPlugin } from "./plugin.ts";

export const messages = piSyncPlugin.messages({
  en: {
    kindTitle: "Pi sync",
    tickRead: "Read Pi sync",
    tickEdit: "Edit Pi sync",
    settingsNote:
      "The Pi agent directory selects where Pi sync writes both settings.json (models, filters and compaction) " +
      "and mcp.json (enabled Pi-wide MCP servers).",
    readOnlyNote: "Read-only here. Edit at the Pi-root Settings thing.",
    configKeptReadOnlyNote:
      "Read-only here. The Pi agent directory comes from configuration; edit the configuration to change it.",
    agentDirLabel: "Pi agent directory",
    agentDirHelp:
      "Overrides PI_CODING_AGENT_DIR; blank uses it, then ~/.pi/agent. " +
      "Start Pi with pi --agent-dir <dir> to read these files. " +
      "Use an absolute path, ~, or ~/... (for example, ~/agent).",
    agentDirRelative: "Use an absolute path, ~, or ~/...",
    agentDirDefault: "PI_CODING_AGENT_DIR or ~/.pi/agent",
    agentDirPlaceholder: "~/.pi/agent",
  },
});
