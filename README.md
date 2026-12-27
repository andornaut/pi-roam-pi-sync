# Pi sync

[![Test](https://github.com/andornaut/pi-roam-pi-sync/actions/workflows/test.yml/badge.svg?branch=main&event=push)](https://github.com/andornaut/pi-roam-pi-sync/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/license/MIT)

Pi Roam plugin that mirrors model, filter, compaction and MCP server settings into the pi CLI.

## Features

The sync is one way, from Pi Roam to Pi. It does not make Pi Roam plugins and Pi CLI extensions, or their full abilities, identical.

The plugin syncs on events, with no polling timer, and changes Pi's files only when they differ:

- **Pi Roam starts**, or the plugin is installed or reloaded.
- **A synced setting, the model catalog, an MCP thing or its runtime config changes in Pi Roam.**
- **Pi's `settings.json` or `mcp.json` changes**, so a synced value changed in Pi is put back.

Starting `pi` needs no sync of its own: while Pi Roam runs, the files are already current when `pi` reads them. A change made while Pi Roam is stopped is corrected when it next starts. Settings snapshot read failures, watcher failures, and other errors that escape the round are retried after a minute. Settings file write failures are caught and reported inside the round and wait for the next relevant event; MCP sync waits for the next relevant event.

| Pi setting                                                | Source in Pi Roam                                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `defaultProvider`, `defaultModel`, `defaultThinkingLevel` | Installation-wide session defaults                                                         |
| `enabledModels`                                           | The models that [Model filter](https://github.com/andornaut/pi-roam-model-filter) shows    |
| `compaction.modelOverrides`                               | [Context autocompact](https://github.com/andornaut/pi-roam-context-autocompact) thresholds |
| `mcp.json` `mcpServers`                                   | Enabled Pi-wide `pi.mcp.server` things, including kept This Pi/admin file entries          |

- Pi Roam wins: a change of these settings in Pi is put back at once. Every other setting is kept.
- Existing MCP entries are adopted only when both name and transport match. Later removals delete only entries the sync owns; Pi-only servers and fields, including timeouts and auth fields, are preserved.
- MCP writes are atomic and preserve the file mode (`0600` for a new file). A new sign-in-dependent server is skipped with a value-free report rather than exporting Pi Roam's credentials.
- Without the model filter or compaction plugin, its setting in Pi is left as it is. An empty filtered list is not written, because Pi reads it as every model.
- Pi compacts only while blocking, so it starts at Pi Roam's **background** target: `reserveTokens` is the context window minus that target.

## Requirements

- Pi Roam `^1.11.0`, including its `pi.mcp` plugin
- The `pi` CLI on the same machine and account
- Node.js `26.15.1` or later for development

## Installation

With Pi Roam running, install the plugin. The command asks for confirmation; noninteractive use requires `--yes`:

```bash
pi-roam plugin install npm:@andornaut/pi-roam-pi-sync
```

Restart Pi Roam if the Plugins page requests it. A foreground server started with `pi-roam server` must be restarted by its operator.

This is a Pi Roam plugin. `pi install` does not load it into the `pi` CLI.

## Configuration

Open **Plugin Settings** and find **Pi sync**, or open the seeded thing's **Settings** face. **Pi agent directory** chooses where Pi sync writes Pi Roam's model, filter and compaction settings to Pi's `settings.json`, and its Pi-wide MCP servers to Pi's `mcp.json`.

A nonblank directory overrides `PI_CODING_AGENT_DIR`; blank uses that variable, then `~/.pi/agent`. The setting does not reconfigure a running `pi`. Start Pi with `pi --agent-dir <dir>` (or set `PI_CODING_AGENT_DIR`) so it reads the same file. Use an absolute path, `~`, or `~/...` so Pi and Pi Roam cannot resolve a relative path against different working directories.

Changing **Pi agent directory** does not migrate or remove the previous directory's files or sync ownership records.

For `settings.json`, if the file is missing, nothing is written; start `pi` once to create it. A missing `mcp.json` is created only when there is a complete server snapshot to write, with mode `0600`; its folder must already exist. An unconfirmed empty source snapshot never creates, overwrites or deletes an MCP file.

## Usage

To stop the sync, turn the plugin off or uninstall it. The last written values stay in Pi's `settings.json` and `mcp.json`.

A running `pi` session keeps the settings and connections it started with; restart it to pick up changes.

## Privacy and safety

The plugin reads the session defaults, the model catalog, the model filters, the compaction thresholds, its configured agent directory, and the public names, aliases, transports and sign-in state of Pi-wide MCP things. It does not read `auth.json`, `mcp-auth.json` or Pi Roam's credential stores, read message content, or make network requests of its own. Transport values stay in memory and are never included in reports or errors; reports use fixed reasons and server names only.

In Pi it reads and writes only `settings.json` and `mcp.json` in the selected agent directory, under the lock that Pi itself takes. MCP changes are re-read under that lock and written through a same-directory temporary file and rename, preserving the existing mode. The sync rejects a final-component `mcp.json` symlink without reading or replacing it. A completed file write followed by an ownership-store failure is reported as ownership unconfirmed. Instruction files, sessions and auth files are not touched. Pi-only MCP servers and fields are retained opaquely, and Pi Roam-held credentials are not exported. Durable ownership records contain only a non-secret revision, agent-directory keys and server names, never entry values; ownership in one directory never authorizes deletion in another.

## Limitations

- Option A syncs enabled Pi-wide `pi.mcp.server` things, including enabled This Pi/admin file entries kept as things. It does **not** sync Pi Roam's separate machine or project worker-file servers, Pi CLI project overrides, or servers registered by Pi CLI extensions, or claim to reproduce a complete effective MCP configuration.
- Kept-file disabling is not the same as Pi CLI's `enabled: false`: Pi Roam removes a kept thing when its file entry is disabled, and the sync can then remove the sync-owned Pi entry too. A disabled entry in Pi's `mcp.json` that matches an enabled Pi-wide server by exact name, exact transport and compatible `type` (omitted, or `stdio` for a command, or `http` or `streamable-http` for a URL) is adopted and enabled; other disabled entries that the sync does not own, and all project overrides, are left alone.
- Pi Roam's MCP thing has no configurable timeout. Pi-only `timeout`, `protocol`, `description`, `exposure`, `toolExposure`, header, environment and auth fields are preserved, not imported from Pi Roam.
- Pi Roam plugins and Pi CLI extensions are different plugin systems with different APIs and trust boundaries. This plugin does not install, remove, enable, disable or mirror either ecosystem; matching MCP names and connection states do not imply matching plugin abilities.
- A name/transport conflict for an entry the sync does not own is left unchanged and reported. Ownership is tracked separately for each agent directory. An initial or otherwise unconfirmed empty source list is not a deletion signal; a complete empty list after a confirmed nonempty, owned snapshot can retire the last sync-owned entry.
- A newly discovered sign-in-dependent server is skipped. An exact existing Pi entry can be adopted without reading its auth files, preserving its Pi-side fields.
- If Pi has no existing entry, a new HTTP MCP entry with any URL query parameters is rejected with a fixed, value-free report. An existing entry with the exact same name and transport can still be adopted when its URL has query parameters, with Pi-only fields preserved.
- When two aliases normalize to the same MCP destination namespace, a fixed, value-free report names both validated aliases. The whole snapshot is rejected without writes, and sync recovers after an alias change.

## Developing

Requires Node.js `26.15.1` or later, GNU Make, Bash, Git, GNU coreutils/findutils, POSIX awk and Docker. CI uses Docker `29.10.2`. Container checks follow the [container check contract](./docs/container-checks.md).

```bash
make check  # Static checks, all tests, markdownlint, ShellCheck and package dry run
make lint   # Static checks, markdownlint and ShellCheck
make test   # Unit and browser tests
make build  # Package dry run
```

To install from a local checkout:

```bash
npm install --ignore-scripts
pi-roam plugin install .
```

`package.json` pins the two plugins whose rules this one reuses to an exact version. Raise both pins when those rules change.

### Releasing

Set the new version in `package.json`, `package-lock.json` and `plugin.json`, commit it to `main` and wait for its checks. Then push a tag named after the version, which publishes to npm through [trusted publishing](https://docs.npmjs.com/trusted-publishers):

```bash
git tag -a v1.2.3 -m v1.2.3
git push origin v1.2.3
```

## License

[MIT](./LICENSE)
