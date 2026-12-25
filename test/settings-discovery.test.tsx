// The Settings part as Plugin Settings finds it: registered in ThingPages, listed at its home workspace and drawn
// by ThingPart, with the access of the person who reads it.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";

import {
  BACKGROUND_CONTEXT as context,
  PI_WORKSPACE,
  PluginError,
  type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
  type PageStandIns,
  pageStandIns,
  type PageStandInsOptions,
  standIn,
  standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import {
  ThingPart,
  useRegistry,
  useRolePlaces,
  useThings,
} from "@earendil-works/pi-roam/v1/web";
import { ThingPages } from "@earendil-works/pi-roam/v1/web/kit";
import { waitFor } from "@testing-library/dom";

import { PiSyncSettingsKind } from "../contract.ts";
import { messages } from "../messages.ts";
import { piSyncPlugin } from "../plugin.ts";
import web from "../web.tsx";

type Tree = NonNullable<PageStandInsOptions["tree"]>;

const child = ids.workspace("child");
const settings = ids.thing("settings", PiSyncSettingsKind);
const childSettings = ids.thing("child-settings", PiSyncSettingsKind);

/** A page wait has no deadline of its own: this ends a stuck case, named, well before the check container's limit. */
const CASE = { timeout: 10_000 };

let page: PageStandIns | undefined;
afterEach(() => page?.close(context));

/** Every visible workspace's own Settings parts, found as Plugin Settings finds them. */
function Discovered({ readOnly = false }: { readonly readOnly?: boolean }) {
  const places = useRolePlaces(PI_WORKSPACE, {});
  return places.kind === "ready"
    ? places.rows.map(({ workspace }) => (
        <Place key={workspace} readOnly={readOnly} workspace={workspace} />
      ))
    : null;
}

function Place({
  readOnly,
  workspace,
}: {
  readonly readOnly: boolean;
  readonly workspace: WorkspaceId;
}) {
  const pages = useRegistry(ThingPages);
  const here = useThings(workspace, { from: "here" });
  const all = useThings(workspace);
  if (pages === undefined || here.kind !== "ready" || all.kind !== "ready") {
    return null;
  }
  return (
    <section
      data-place={workspace}
      data-reachable={all.rows.map(({ thing }) => thing).join(" ")}
    >
      {here.rows
        .filter(({ kind }) => pages.get(kind)?.value.settings !== undefined)
        .map(({ thing }) => (
          <div key={thing} data-found={thing}>
            <ThingPart
              part="Settings"
              readOnly={readOnly}
              thing={thing}
              workspace={workspace}
            />
          </div>
        ))}
    </section>
  );
}

const row = (
  thing: typeof settings,
  ticks: readonly string[] = ["read", "edit"],
) => ({ thing, kind: PiSyncSettingsKind.name, name: "Pi sync", ticks });

const childPlace = (place: Partial<Tree> = {}): Tree => ({
  workspace: child,
  kind: SessionWorkspace.name,
  name: "Child",
  role: "editor",
  showsThings: true,
  ...place,
});

async function opened(
  place: Partial<Tree>,
  { readOnly = false }: { readonly readOnly?: boolean } = {},
) {
  const agentDir = standInValue<string>("/srv/pi");
  page = await pageStandIns(
    {
      builtIns: ["things"],
      tree: {
        workspace: PI_WORKSPACE,
        kind: ids.kind("pi.things.pi"),
        name: "Root",
        role: "admin",
        ...place,
      },
      kinds: [PiSyncSettingsKind],
      workspaceKinds: [SessionWorkspace],
      facets: [{ name: piSyncPlugin.name, facet: web }],
      serve: [
        standIn(PiSyncSettingsKind, ({ self }) => ({
          agentDir: () => agentDir.watch(self),
          configure: async (change) => {
            if (change.agentDir === "relative/agent") {
              throw new PluginError(
                piSyncPlugin.id("relative-agent-dir"),
                "synthetic relative directory refusal",
                { message: messages.message("agentDirRelative") },
              );
            }
            if (change.agentDir !== undefined) {
              agentDir.set(change.agentDir.trim());
            }
            return { agentDir: agentDir.value };
          },
        })),
      ],
    },
    context,
  );
  page.render(<Discovered readOnly={readOnly} />);
  return { agentDir, on: page };
}

const found = () =>
  [...document.querySelectorAll<HTMLElement>("[data-found]")].map(
    ({ dataset }) => dataset.found,
  );
const place = (workspace: WorkspaceId) =>
  document.querySelector<HTMLElement>(`[data-place="${workspace}"]`);
const field = () =>
  document.querySelector<HTMLInputElement>("input[data-agent-dir]");
const saveButton = () =>
  document.querySelector<HTMLButtonElement>("button[data-pi-sync-save]");
/** Whether the input is there: a failed assertion on the element itself prints the whole page. */
const editable = () => field() !== null;
const shown = () =>
  document.querySelector<HTMLElement>("[data-agent-dir]")?.textContent;
const configures = (on: PageStandIns) =>
  on.log.calls
    .filter(({ method }) => method === "configure")
    .map(({ args }) => args);

it(
  "is found at its home workspace and writes through the thing",
  CASE,
  async () => {
    const { agentDir, on } = await opened({ things: [row(settings)] });
    await waitFor(() => assert.equal(field()?.value, "/srv/pi"));
    assert.deepEqual(found(), [settings]);

    await on.user.clear(field()!);
    await on.user.type(field()!, "~/agent");
    await on.user.tab();
    assert.deepEqual(configures(on), []);
    await on.user.click(saveButton()!);
    await waitFor(() => assert.equal(agentDir.value, "~/agent"));
    assert.deepEqual(configures(on), [{ agentDir: "~/agent" }]);
    assert.deepEqual(on.errors, []);
  },
);

it("is shown once although a workspace below inherits it", CASE, async () => {
  const { on } = await opened({
    things: [row(settings)],
    children: [childPlace()],
  });
  await waitFor(() => {
    assert.equal(editable(), true);
    assert.equal(place(child)?.dataset.reachable, settings);
  });
  assert.deepEqual(found(), [settings]);
  assert.deepEqual(on.errors, []);
});

it(
  "shows a refused directory's reason and keeps the draft to correct",
  CASE,
  async () => {
    const { agentDir, on } = await opened({ things: [row(settings)] });
    await waitFor(() => assert.equal(field()?.value, "/srv/pi"));

    await on.user.clear(field()!);
    await on.user.type(field()!, "relative/agent");
    await on.user.tab();
    assert.deepEqual(configures(on), []);
    assert.equal(field()?.value, "relative/agent");
    await on.user.click(saveButton()!);
    await on.screen.findByText("Use an absolute path, ~, or ~/...");
    assert.equal(field()?.value, "relative/agent");
    assert.equal(agentDir.value, "/srv/pi");
    await on.screen.findByText("Not saved");

    await on.user.clear(field()!);
    await on.user.type(field()!, "/srv/other");
    await on.user.tab();
    assert.deepEqual(configures(on), [{ agentDir: "relative/agent" }]);
    await on.user.click(saveButton()!);
    await waitFor(() => assert.equal(agentDir.value, "/srv/other"));
    await waitFor(() =>
      assert.equal(
        on.screen.queryByText("Use an absolute path, ~, or ~/...") === null,
        true,
      ),
    );
    assert.deepEqual(on.errors, []);
  },
);

const READERS = [
  {
    name: "offers no input without the Edit tick",
    thing: row(settings, ["read"]),
    readOnly: false,
  },
  {
    name: "offers no input where the part is read-only",
    thing: row(settings),
    readOnly: true,
  },
  {
    name: "offers no input for a thing a config file keeps",
    thing: {
      ...row(settings),
      kept: {
        keeper: piSyncPlugin.name,
        layer: "pi" as const,
        file: "pi.json",
      },
    },
    readOnly: false,
  },
];

for (const { name, readOnly, thing } of READERS) {
  it(name, CASE, async () => {
    const { on } = await opened({ things: [thing] }, { readOnly });
    await waitFor(() => assert.equal(shown() === undefined, false));
    assert.equal(editable(), false);
    assert.equal(shown(), "/srv/pi");
    assert.deepEqual(configures(on), []);
    assert.deepEqual(on.errors, []);
  });
}

it("omits a workspace the person has no access to", CASE, async () => {
  const { on } = await opened({
    things: [row(settings)],
    children: [childPlace({ ticks: "none", things: [row(childSettings)] })],
  });
  await waitFor(() => assert.equal(editable(), true));
  assert.equal(place(child) === null, true);
  assert.deepEqual(found(), [settings]);
  assert.deepEqual(on.errors, []);
});

it(
  "disappears when the person is no longer let in on the thing",
  CASE,
  async () => {
    const { on } = await opened({ things: [row(settings)] });
    await waitFor(() => assert.equal(editable(), true));
    on.behavior.setTicks(settings, []);
    await waitFor(() => assert.deepEqual(found(), []));
    assert.equal(editable(), false);
    assert.deepEqual(on.errors, []);
  },
);

it("shows why its value can't be read in place of the form", CASE, async () => {
  const { on } = await opened({});
  on.behavior.failHolds(PiSyncSettingsKind.contract, "read failed");
  on.behavior.setThings(PI_WORKSPACE, [row(settings)]);
  await on.screen.findByText("read failed");
  assert.equal(editable(), false);
  assert.deepEqual(on.errors, []);
});
