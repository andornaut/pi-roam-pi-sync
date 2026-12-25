// Synthetic MCP facets for the sync's integration tests. No connection or real MCP file is opened.
import {
  bool,
  type Context,
  defineFacet,
  type FollowObserver,
  keyed,
  map,
  method,
  nul,
  obj,
  opt,
  plugin,
  type Static,
  str,
  union,
  unknown,
} from "@earendil-works/pi-roam/v1";
import {
  McpServerKind,
  McpStatus,
  McpTransport,
  type McpTransport as McpTransportValue,
} from "@earendil-works/pi-roam/v1/mcp";
import {
  ConfigFiles,
  defineConfigFile,
  type ServerConfig,
  ServerRuntime,
  thingServer,
} from "@earendil-works/pi-roam/v1/server";
import {
  serveConfigFiles,
  standInConfig,
} from "@earendil-works/pi-roam/v1/testing";

const fixturePlugin = plugin("pi.mcp");
const Value = obj({
  transport: union([McpTransport, nul()]),
  alias: str(),
  signedIn: bool(),
  source: union([str(), nul()]),
  status: McpStatus,
});
type Value = Static<typeof Value>;
export type FixtureValue = Value;

const initial = (): Value => ({
  transport: null,
  alias: "",
  signedIn: false,
  source: null,
  status: { kind: "connected" },
});

const Servers = fixturePlugin.document("fixture-servers", {
  schema: Value,
  version: 1,
  keyed: true,
  persist: true,
  checkpointWhen: () => true,
  initial,
});

/** The synthetic server values, writable by the test as server code. */
export const FixtureMcpStore = fixturePlugin.local("fixture-store", {
  version: 1,
  params: {},
  members: {
    values: keyed(Value),
    set: method(obj({ thing: str(), value: Value })),
    clear: method(obj({ thing: str() })),
  },
});

const FixtureMcpFile = defineConfigFile({
  name: "mcp.json",
  format: "json",
  schema: obj({ mcpServers: opt(map(unknown())) }),
  display: { "/mcpServers/*": "present" },
  // The base reads this synthetic file; no server reporter is needed in this fixture.
  reporters: [],
});

/** A fake pi.mcp facet: real thing/list machinery, no MCP connection implementation. */
export const fixtureMcpFacet = {
  name: "pi.mcp",
  facet: defineFacet((host, self) => {
    host.serve(FixtureMcpStore, (_params, facet) => {
      const values = facet.document(Servers);
      return {
        values,
        set: async ({ thing, value }, ctx) => {
          await values.change(
            thing,
            (draft) => {
              Object.assign(draft, value);
            },
            ctx,
          );
          return null;
        },
        clear: async ({ thing }, ctx) => {
          await values.retire(thing, ctx);
          return null;
        },
      };
    });
    thingServer(host, McpServerKind, {
      implement: ({ self: facet, thing }) => {
        const store = facet.get(FixtureMcpStore, {});
        const current = store.values.at(thing);
        const read = async (ctx: Context) =>
          (await store.values.get(thing, ctx)) ?? initial();
        return {
          transport: () =>
            facet.derive([current], ([value]) => value.transport),
          alias: () => facet.derive([current], ([value]) => value.alias),
          signedIn: () => facet.derive([current], ([value]) => value.signedIn),
          source: () =>
            facet.derive([current], ([value]) => value.source as never),
          status: () => facet.derive([current], ([value]) => value.status),
          tools: () => facet.derive([current], () => []),
          inputSchemas: () => facet.derive([current], () => ({})),
          outputSchemas: () => facet.derive([current], () => ({})),
          instructions: () => facet.derive([current], () => ""),
          setTransport: async ({ transport }, ctx) => {
            const value = await read(ctx);
            await store.set(
              {
                thing,
                value: {
                  ...value,
                  transport: transport as McpTransportValue,
                },
              },
              ctx,
            );
            return null;
          },
          setAlias: async ({ alias }, ctx) => {
            const value = await read(ctx);
            await store.set({ thing, value: { ...value, alias } }, ctx);
            return null;
          },
          reconnect: async () => null,
          startSignIn: async () => {
            throw new Error("fixture sign-in is not used");
          },
          signIn: async () => null,
          signOut: async (_args, ctx) => {
            const value = await read(ctx);
            await store.set(
              { thing, value: { ...value, signedIn: false } },
              ctx,
            );
            return null;
          },
          call: async () => {
            throw new Error("fixture call is not used");
          },
        };
      },
      making: async ({ input, thing }, ctx) => {
        const store = await ctx.get(FixtureMcpStore, {});
        await store.set(
          {
            thing,
            value: {
              ...initial(),
              transport: input.transport as McpTransportValue,
              signedIn: input.source !== undefined,
              source: input.source ?? null,
            },
          },
          ctx,
        );
      },
      deleted: async (thing, ctx) => {
        await (await ctx.get(FixtureMcpStore, {})).clear({ thing }, ctx);
      },
    });
    self.contribute(ConfigFiles, [FixtureMcpFile]);
  }),
};

export type FixtureReport = Awaited<
  ReturnType<ServerConfig["check"]>
>["files"][number];

export function cleanReport(): FixtureReport {
  return {
    name: "mcp.json",
    declaredBy: "pi.mcp",
    layers: [
      {
        layer: "pi",
        state: "absent",
        looked: [],
        sources: [],
        leaves: [],
      },
    ],
    problems: [],
    entries: [],
    pending: [],
  };
}

/** A minimal public-contract runtime with an explicitly controlled MCP config reader. */
export function fixtureRuntime() {
  const base = standInConfig();
  let generation = 1;
  let current = true;
  let attachEnabled = true;
  let result: Awaited<ReturnType<ServerConfig["check"]>> | Error = {
    files: [cleanReport()],
    checked: true,
  };
  const observers = new Set<{
    observer: FollowObserver<unknown>;
    ctx: Context;
  }>();
  const state = () => ({
    name: "mcp.json",
    generation,
    layers: { admin: { kind: "absent" }, pi: { kind: "absent" } },
    problems: [],
  });
  const config = {
    ...base,
    attach:
      (file: { readonly name: string }) =>
      async (observer: FollowObserver<unknown>, ctx: Context) => {
        if (file.name !== "mcp.json") {
          return base.attach(file as never)(observer, ctx);
        }
        if (!attachEnabled) {
          return undefined;
        }
        const entry = { observer, ctx };
        observers.add(entry);
        return {
          value: state() as never,
          detach: () => {
            observers.delete(entry);
          },
        };
      },
    check: async () => {
      if (result instanceof Error) {
        throw result;
      }
      return result;
    },
    current: (name: string, at: number) =>
      name === "mcp.json"
        ? current && at === generation
        : base.current(name, at),
  } as unknown as ServerConfig;
  const fire = () => {
    generation += 1;
    for (const { ctx, observer } of [...observers]) {
      observer.advance(
        { kind: "value", value: state(), ops: [], retired: false } as never,
        ctx,
      );
    }
  };
  return {
    facet: {
      name: "pi.server",
      facet: defineFacet((host) => {
        serveConfigFiles(host);
        host.serve(ServerRuntime, {
          compose: () =>
            ({
              machine: { user: "ann", hostname: "test" },
              home: "/",
              config,
              modelCatalogOrigin: null,
              runner: async () => undefined,
              host: undefined,
            }) as unknown as ServerRuntime,
        });
      }),
    },
    fire,
    setAttach: (value: boolean) => {
      attachEnabled = value;
      fire();
    },
    setCurrent: (value: boolean) => {
      current = value;
      fire();
    },
    setCheck: (next: Awaited<ReturnType<ServerConfig["check"]>> | Error) => {
      result = next;
      fire();
    },
  };
}
