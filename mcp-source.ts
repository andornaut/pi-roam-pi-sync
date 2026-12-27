// Read a complete Pi-wide MCP snapshot through public APIs. No value is logged, and an incomplete read answers none.
import {
  type Ctx,
  idOf,
  type KindName,
  type NativeWatchable,
  type PiRoamPrincipal,
  type RegistryValue,
  ThingsList,
  withTicks,
} from "@earendil-works/pi-roam/v1";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import {
  type ConfigCandidates,
  type ConfigFileDef,
  mcpNamespace,
  type ServerRuntime,
  Things,
} from "@earendil-works/pi-roam/v1/server";

import { readAgentDir } from "./agent-dir.ts";
import type { Follow } from "./changes.ts";
import { type RoamMcpServer, transportHasCredentials } from "./mcp-settings.ts";

type McpSnapshot = {
  readonly servers: readonly RoamMcpServer[];
  readonly agentDir: string | undefined;
  readonly generation: number;
};

export type McpReading = {
  readonly runtime: RegistryValue<ServerRuntime>;
  readonly configFiles: NativeWatchable<ConfigCandidates>;
  readonly kinds: NativeWatchable<ReadonlyMap<KindName, unknown>>;
  readonly follow: Follow;
  readonly notify: () => void;
  readonly onAttach: (detach: () => void) => void;
  readonly changedSinceStart: () => boolean;
  readonly ctx: Ctx<PiRoamPrincipal>;
};

type FileReport = Awaited<
  ReturnType<ServerRuntime["config"]["check"]>
>["files"][number];

/** Pi's mcp.json server-key alphabet; an invalid alias fails the whole snapshot closed. */
const SERVER_NAME = /^[A-Za-z0-9_-]+$/;

/** An invalid destination name, retained only as a server name for a fixed-reason report. */
export class InvalidMcpNameError extends Error {
  readonly serverName: string;

  constructor(serverName: string) {
    super("invalid MCP destination name");
    this.name = "InvalidMcpNameError";
    this.serverName = serverName;
  }
}

/** A duplicate destination namespace fails the snapshot closed; only validated aliases are retained for its report. */
export class McpNamespaceConflictError extends Error {
  readonly aliases: readonly [string, string];

  constructor(firstAlias: string, secondAlias: string) {
    super("duplicate MCP destination namespace");
    this.name = "McpNamespaceConflictError";
    this.aliases = [firstAlias, secondAlias].sort() as [string, string];
  }
}

/** A value-free read failure. The original error is dropped because it can carry server values. */
class McpReadError extends Error {
  constructor() {
    super("MCP read failed");
    this.name = "McpReadError";
  }
}

function completeReport(report: FileReport | undefined): boolean {
  return (
    report !== undefined &&
    report.pending.length === 0 &&
    report.problems.length === 0 &&
    report.unchecked === undefined &&
    report.layers.every(
      (layer) =>
        layer.state !== "unreadable" &&
        layer.sources.every((source) => source.state === "read"),
    ) &&
    report.entries.every((entry) => entry.status === "applied")
  );
}

async function readMcpConfigGeneration({
  configFiles,
  ctx,
  follow,
  kinds,
  notify,
  onAttach,
  runtime,
}: McpReading): Promise<number | undefined> {
  await follow(runtime, ctx);
  await follow(configFiles, ctx);
  await follow(kinds, ctx);
  const token = configFiles.value.get("mcp.json")?.[0]?.token;
  if (token === undefined || !kinds.value.has(McpServerKind.name)) {
    return undefined;
  }
  const attached = await runtime.value.config.attach(
    token as ConfigFileDef<unknown, unknown>,
  )(
    {
      advance: notify,
      end: notify,
    },
    ctx,
  );
  if (attached === undefined) {
    return undefined;
  }
  onAttach(attached.detach);
  const generation = attached.value.generation;

  const checked = await runtime.value.config.check(ctx);
  const report = checked.files.find((file) => file.name === "mcp.json");
  if (!checked.checked || !completeReport(report)) {
    return undefined;
  }
  return generation;
}

/* eslint-disable no-await-in-loop -- each source is read in order so a partial snapshot is never written. */
/** A complete snapshot, or undefined when any source is absent, partial, unreadable or changing. */
export async function readMcpSnapshot(
  reading: McpReading,
): Promise<McpSnapshot | undefined> {
  const { changedSinceStart, ctx, follow, runtime } = reading;
  try {
    const generation = await readMcpConfigGeneration(reading);
    if (generation === undefined) {
      return undefined;
    }

    const things = await ctx.get(Things, {});
    const pi = await things.pi({}, ctx);
    const agentDir = await readAgentDir(pi, follow, ctx);
    const listed = await ctx.get(ThingsList, {
      workspace: pi,
      kind: McpServerKind.name,
      from: "here",
    });
    const { moreAfter, rows } = await follow(listed.list, ctx);
    if (
      moreAfter ||
      rows.some(
        (row) =>
          row.from !== null ||
          !row.available ||
          !row.letIn ||
          row.blocked !== null,
      )
    ) {
      return undefined;
    }

    const servers: RoamMcpServer[] = [];
    const namespaces = new Map<string, string>();
    for (const row of rows) {
      if (row.hidden) {
        continue;
      }
      const thing = idOf(McpServerKind, row);
      if (thing === undefined) {
        return undefined;
      }
      const read = withTicks(
        await ctx.get(McpServerKind.contract, { workspace: pi, thing }),
        "edit",
      );
      if (read === undefined) {
        return undefined;
      }
      const transport = await follow(read.transport, ctx);
      if (transport === null) {
        return undefined;
      }
      const alias = await follow(read.alias, ctx);
      const signedIn = await follow(read.signedIn, ctx);
      const status = await follow(read.status, ctx);
      const source = await follow(read.source, ctx);
      const name = alias || row.name;
      if (!SERVER_NAME.test(name)) {
        throw new InvalidMcpNameError(name);
      }
      const namespace = mcpNamespace(name);
      const firstAlias = namespaces.get(namespace);
      if (firstAlias !== undefined) {
        throw new McpNamespaceConflictError(firstAlias, name);
      }
      namespaces.set(namespace, name);
      servers.push({
        name,
        transport,
        needsSignIn:
          signedIn ||
          source !== null ||
          status.kind === "signIn" ||
          transportHasCredentials(transport),
      });
    }

    if (
      changedSinceStart() ||
      !runtime.value.config.current("mcp.json", generation)
    ) {
      return undefined;
    }
    return { servers, agentDir, generation };
  } catch (error) {
    if (ctx.abortSignal?.aborted === true) {
      return undefined;
    }
    if (
      error instanceof InvalidMcpNameError ||
      error instanceof McpNamespaceConflictError
    ) {
      throw error;
    }
    throw new McpReadError();
  }
}
/* eslint-enable no-await-in-loop */
