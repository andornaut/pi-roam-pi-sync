// Which configured Pi agent directories are accepted.
import assert from "node:assert/strict";
import { it } from "node:test";

import { checkedAgentDir } from "../agent-dir.ts";

it("accepts a blank, absolute or home directory, trimmed", () => {
  for (const [given, kept] of [
    ["", ""],
    ["   ", ""],
    [" /srv/pi ", "/srv/pi"],
    ["~", "~"],
    ["~/agent", "~/agent"],
  ] as const) {
    assert.equal(checkedAgentDir(given), kept);
  }
});

it("refuses a directory that depends on the working directory", () => {
  for (const given of ["agent", "./agent", "../agent", "~other/agent"]) {
    assert.throws(() => checkedAgentDir(given), {
      code: "andornaut.pi-sync.relative-agent-dir",
    });
  }
});
