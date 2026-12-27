// Durable ownership of the Pi entries the sync wrote or adopted, keyed by agent directory. Only directory keys,
// server names and a revision are stored, never entries or credentials.
import {
  arr,
  type FacetHost,
  map,
  method,
  nul,
  num,
  obj,
  type PiRoamPrincipal,
  str,
} from "@earendil-works/pi-roam/v1";

import { piSyncPlugin } from "./plugin.ts";

const McpOwnershipValue = obj({
  revision: num(),
  records: map(arr(str())),
});

/** The sync-owned Pi entry names by agent directory, with a revision to follow and explicit reads and writes. */
export const McpOwnershipStore = piSyncPlugin.local("mcp-ownership", {
  version: 1,
  params: {},
  members: {
    revision: num(),
    names: method(obj({ agentDir: str() }), arr(str())),
    replace: method(obj({ agentDir: str(), names: arr(str()) }), nul()),
  },
});

const McpOwnershipDocument = piSyncPlugin.document("mcp-ownership-document", {
  schema: McpOwnershipValue,
  version: 1,
  persist: true,
  checkpointWhen: () => true,
  initial: () => ({ revision: 0, records: {} }),
});

export function serveMcpOwnership(host: FacetHost<PiRoamPrincipal>): void {
  host.serve(McpOwnershipStore, (_params, self) => {
    const stored = self.document(McpOwnershipDocument);
    return {
      revision: self.derive([stored], ([value]) => value.revision),
      names: async ({ agentDir }) => [
        ...(stored.value.records[agentDir] ?? []),
      ],
      replace: async ({ agentDir, names }, ctx) => {
        const next = [...new Set(names)].sort();
        const existing = stored.value.records[agentDir] ?? [];
        if (
          existing.length === next.length &&
          existing.every((name, index) => name === next[index])
        ) {
          return null;
        }
        await stored.change((draft) => {
          draft.records = { ...draft.records, [agentDir]: next };
          draft.revision += 1;
        }, ctx);
        return null;
      },
    };
  });
}
