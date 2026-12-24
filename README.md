# Pi sync

[![Test](https://github.com/andornaut/pi-roam-pi-sync/actions/workflows/test.yml/badge.svg?branch=main&event=push)](https://github.com/andornaut/pi-roam-pi-sync/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/license/MIT)

Mirror Pi Roam's settings into the `pi` CLI, so both start with the same model, offer the same models and compact at the same point. The sync is one way, from Pi Roam to Pi.

## Features

The plugin syncs on events, with no timer, and changes Pi's `settings.json` only when it differs:

- **Pi Roam starts**, or the plugin is installed or reloaded.
- **A synced setting or the model catalog changes in Pi Roam.**
- **Pi's `settings.json` changes**, so a value changed in Pi is put back.

Starting `pi` needs no sync of its own: while Pi Roam runs, the file is already current when `pi` reads it. A change made while Pi Roam is stopped is corrected when it next starts. Only a failed sync is retried on a timer, after a minute.

| Pi setting                                                | Source in Pi Roam                                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `defaultProvider`, `defaultModel`, `defaultThinkingLevel` | Installation-wide session defaults                                                         |
| `enabledModels`                                           | The models that [Model filter](https://github.com/andornaut/pi-roam-model-filter) shows    |
| `compaction.modelOverrides`                               | [Context autocompact](https://github.com/andornaut/pi-roam-context-autocompact) thresholds |

- Pi Roam wins: a change of these settings in Pi is put back at once. Every other setting is kept.
- Without the model filter or compaction plugin, its setting in Pi is left as it is. An empty filtered list is not written, because Pi reads it as every model.
- Pi compacts only while blocking, so it starts at Pi Roam's **background** target: `reserveTokens` is the context window minus that target.
- A running `pi` session keeps the settings it started with.

## Requirements

- Pi Roam `^1.11.0`
- The `pi` CLI on the same machine and account
- Node.js `26.15.1` or later for development

## Installation

With Pi Roam running, install the plugin from this repository. The command asks for confirmation; noninteractive use requires `--yes`:

```bash
pi-roam plugin install git:github.com/andornaut/pi-roam-pi-sync
```

Restart Pi Roam if the Plugins page requests it. A foreground server started with `pi-roam server` must be restarted by its operator.

To stop the sync, turn the plugin off or uninstall it. The last written values stay in Pi's `settings.json`.

## Configuration

Open **Installation Settings** and find **Pi sync settings**, or open the seeded thing's **Settings** face, to edit **Pi agent directory**. Leave it blank to use `PI_CODING_AGENT_DIR`, or `~/.pi/agent` when that is unset. A nonblank value takes precedence over the environment variable. The mirrored model, filter and compaction values still come from session defaults, **Model filters** and **Context autocompact**.

The setting chooses where Pi sync writes `settings.json`; it does not reconfigure a running `pi`. Start Pi with `pi --agent-dir <dir>` (or set `PI_CODING_AGENT_DIR`) so it reads the same directory. Use an absolute path or a leading `~/` so Pi and Pi Roam cannot resolve a relative path against different working directories.

If the file is missing, nothing is written; start `pi` once to create it. If its folder is missing when Pi Roam starts, restart Pi Roam afterwards.

## Privacy and safety

The plugin reads the session defaults, the model catalog, the model filters, the compaction thresholds and its configured agent directory. It reads no credentials or message content and makes no network requests of its own. In Pi it reads and writes only `settings.json` in the selected agent directory, under the lock that Pi itself takes; credentials, MCP servers, instruction files and sessions are not touched.

## Developing

Requires Node.js `26.15.1` or later, Make, Bash, Git, GNU coreutils/findutils and Docker. CI uses Docker `29.10.2`. Container checks follow the [container check contract](./docs/container-checks.md).

```bash
make check  # Static checks, all tests, markdownlint, ShellCheck and package dry run
make lint   # Static checks, markdownlint and ShellCheck
make test   # Unit and browser tests
make build  # Package dry run
```

For host-side checks without containers:

```bash
npm install --ignore-scripts
npx husky
npm run format
npm run check
npm test
npm run test:page
```

`package.json` pins the two plugins whose rules this one reuses to a commit. Raise both pins when those rules change.

## License

[MIT](./LICENSE)
