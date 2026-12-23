# Pi sync

[![Test](https://github.com/andornaut/pi-roam-pi-sync/actions/workflows/test.yml/badge.svg?branch=main&event=push)](https://github.com/andornaut/pi-roam-pi-sync/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/license/MIT)

Mirror Pi Roam's settings into the `pi` CLI, so both start with the same model, offer the same models and compact at the same point.

## What it writes

The plugin reads Pi Roam's settings at its start and every 30 seconds, and changes Pi's `settings.json` only when they differ.

| Pi setting                                                | Source in Pi Roam                                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `defaultProvider`, `defaultModel`, `defaultThinkingLevel` | Global session defaults                                                                    |
| `enabledModels`                                           | The models that [Model filter](https://github.com/andornaut/pi-roam-model-filter) shows    |
| `compaction.modelOverrides`                               | [Context autocompact](https://github.com/andornaut/pi-roam-context-autocompact) thresholds |

- Pi Roam wins: a change of these settings in Pi is replaced at the next check. Every other setting is kept.
- Without the model filter or compaction plugin, its setting in Pi is left as it is.
- Pi compacts only while blocking, so it starts at Pi Roam's **background** target.
- A running `pi` session keeps the settings it started with.
- The file is `settings.json` in `PI_CODING_AGENT_DIR` of the Pi Roam server's environment, else in `~/.pi/agent`. If it is missing, nothing is written. Writes take Pi's own lock.

The sync is one way. Sessions, credentials, MCP servers and instruction files are not touched.

## Requirements

- Pi Roam `^1.11.0` and the `pi` CLI on the same machine and account
- Node.js `26.15.1` or later for development

## Installation

From a local checkout, with Pi Roam running:

```bash
npm install --ignore-scripts
pi-roam plugin install "$PWD"
```

To stop the sync, turn the plugin off or remove it. The last written values stay in Pi's `settings.json`.

## Developing

Requires Make, Bash, Git and Docker. The checks follow the [container check contract](./docs/container-checks.md).

```bash
make check  # Static checks, all tests, markdownlint, ShellCheck and package dry run
make lint   # Static checks, markdownlint and ShellCheck
make test   # Tests
make build  # Package dry run
```

`package.json` pins the two plugins whose rules this one reuses to a commit. Raise both pins when those rules change.
