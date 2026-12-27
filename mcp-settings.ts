// Pure MCP merge rules. Values stay in memory: nothing here logs an entry or includes one in an error.
import { isDeepStrictEqual } from "node:util";

import type { McpTransport } from "@earendil-works/pi-roam/v1/mcp";

type JsonObject = Record<string, unknown>;

export type RoamMcpServer = {
  readonly name: string;
  readonly transport: McpTransport;
  readonly needsSignIn: boolean;
};

export type McpNote = {
  readonly name: string;
  readonly reason:
    "sign-in-required" | "transport-conflict" | "query-not-allowed";
};

type McpMerge = {
  readonly text: string | undefined;
  readonly ownedNames: readonly string[];
  readonly notes: readonly McpNote[];
};

/** A value-free parse failure: the original error and text are deliberately not retained. */
export class McpFormatError extends Error {
  constructor() {
    super("MCP settings are malformed");
    this.name = "McpFormatError";
  }
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compareText(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

function setOwn(target: JsonObject, name: string, value: unknown): void {
  Object.defineProperty(target, name, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function parse(text: string | undefined): {
  readonly parsed: JsonObject;
  readonly servers: Record<string, JsonObject>;
} {
  if (text === undefined) {
    return { parsed: {}, servers: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new McpFormatError();
  }
  if (!isObject(parsed)) {
    throw new McpFormatError();
  }
  const rawServers = parsed.mcpServers;
  if (rawServers !== undefined && !isObject(rawServers)) {
    throw new McpFormatError();
  }
  const servers: Record<string, JsonObject> = {};
  for (const [name, entry] of Object.entries(rawServers ?? {})) {
    if (!isObject(entry)) {
      throw new McpFormatError();
    }
    setOwn(servers, name, entry);
  }
  return { parsed, servers };
}

/** Whether a Pi entry has exactly the Roam transport, ignoring Pi-only fields. */
export function transportMatches(
  entry: JsonObject,
  transport: McpTransport,
): boolean {
  if (transport.kind === "http") {
    return (
      entry.url === transport.url &&
      !Object.hasOwn(entry, "command") &&
      (entry.type === undefined ||
        entry.type === "http" ||
        entry.type === "streamable-http")
    );
  }
  return (
    entry.command === transport.command &&
    !Object.hasOwn(entry, "url") &&
    (entry.type === undefined || entry.type === "stdio") &&
    isDeepStrictEqual(entry.args ?? [], transport.args) &&
    (entry.cwd ?? undefined) === (transport.folder ?? undefined)
  );
}

const CREDENTIAL_QUERY_KEYS = new Set([
  "auth",
  "authorization",
  "apikey",
  "credential",
  "credentials",
  "jwt",
  "key",
  "password",
  "passwd",
  "secret",
  "clientsecret",
  "token",
  "accesstoken",
  "refreshtoken",
]);

/** Whether an HTTP transport explicitly carries credentials. Invalid addresses are treated as unsafe too. */
export function transportHasCredentials(transport: McpTransport): boolean {
  if (transport.kind !== "http") {
    return false;
  }
  try {
    const url = new URL(transport.url);
    if (url.username !== "" || url.password !== "" || url.hash !== "") {
      return true;
    }
    for (const [key] of url.searchParams) {
      const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (CREDENTIAL_QUERY_KEYS.has(normalized)) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

/** Query detection ignores invalid URLs so the new-entry credential check can reject them as unsafe. */
function hasQueryParameters(transport: McpTransport): boolean {
  if (transport.kind !== "http") {
    return false;
  }
  try {
    return new URL(transport.url).searchParams.size > 0;
  } catch {
    return false;
  }
}

/** Apply the Roam-owned transport fields and leave every Pi-only field in place. */
function mergedEntry(entry: JsonObject, transport: McpTransport): JsonObject {
  const next: JsonObject = { ...entry, enabled: true };
  if (transport.kind === "http") {
    next.url = transport.url;
    if (
      next.type !== undefined &&
      next.type !== "http" &&
      next.type !== "streamable-http"
    ) {
      delete next.type;
    }
    delete next.command;
    delete next.args;
    delete next.cwd;
  } else {
    next.command = transport.command;
    if (next.type !== undefined && next.type !== "stdio") {
      delete next.type;
    }
    next.args = [...transport.args];
    if (transport.folder === undefined) {
      delete next.cwd;
    } else {
      next.cwd = transport.folder;
    }
    delete next.url;
  }
  return next;
}

/**
 * Merge one complete Roam snapshot into Pi's current file. Existing entries are adopted only on an exact transport
 * match; an entry already owned by the sync can be updated. Other unowned conflicts and Pi-only entries stay alone.
 * New query-bearing HTTP entries are rejected to avoid creating a Pi entry from a URL that may contain credentials;
 * exact existing entries can be adopted because the URL is already present.
 * An empty Roam list is refused unless `allowEmpty` confirms a preceding complete, nonempty owned snapshot.
 */
export function mergeMcpFile(
  text: string | undefined,
  roamServers: readonly RoamMcpServer[],
  previouslyOwned: readonly string[],
  allowEmpty = false,
): McpMerge {
  const { parsed, servers } = parse(text);
  if (roamServers.length === 0 && !allowEmpty && previouslyOwned.length > 0) {
    return {
      text: undefined,
      ownedNames: [...new Set(previouslyOwned)].sort(),
      notes: [],
    };
  }
  const nextServers = { ...servers };
  const owned = new Set(previouslyOwned);
  const nextOwned = new Set<string>();
  const notes: McpNote[] = [];
  const roamNames = new Set(roamServers.map(({ name }) => name));

  for (const server of [...roamServers].sort((a, b) =>
    compareText(a.name, b.name),
  )) {
    const existing = Object.hasOwn(servers, server.name)
      ? servers[server.name]
      : undefined;
    if (existing === undefined) {
      if (hasQueryParameters(server.transport)) {
        notes.push({ name: server.name, reason: "query-not-allowed" });
        owned.delete(server.name);
        continue;
      }
      if (server.needsSignIn || transportHasCredentials(server.transport)) {
        notes.push({ name: server.name, reason: "sign-in-required" });
        owned.delete(server.name);
        continue;
      }
      setOwn(nextServers, server.name, mergedEntry({}, server.transport));
      nextOwned.add(server.name);
      continue;
    }

    const matches = transportMatches(existing, server.transport);
    if (
      owned.has(server.name) &&
      !matches &&
      transportHasCredentials(server.transport)
    ) {
      notes.push({ name: server.name, reason: "transport-conflict" });
      nextOwned.add(server.name);
      continue;
    }
    if (!owned.has(server.name) && !matches) {
      notes.push({ name: server.name, reason: "transport-conflict" });
      continue;
    }
    setOwn(nextServers, server.name, mergedEntry(existing, server.transport));
    nextOwned.add(server.name);
  }

  for (const name of owned) {
    if (!roamNames.has(name)) {
      delete nextServers[name];
    }
  }

  const nextParsed = { ...parsed };
  if (
    Object.hasOwn(parsed, "mcpServers") ||
    Object.keys(nextServers).length > 0
  ) {
    nextParsed.mcpServers = nextServers;
  }
  const changed = !isDeepStrictEqual(parsed, nextParsed);
  notes.sort(
    (a, b) => compareText(a.name, b.name) || compareText(a.reason, b.reason),
  );
  return {
    text: changed ? `${JSON.stringify(nextParsed, null, 2)}\n` : undefined,
    ownedNames: [...nextOwned].sort(),
    notes,
  };
}
