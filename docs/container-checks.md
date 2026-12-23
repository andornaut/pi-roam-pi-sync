# Container checks

The Make/container convention follows `github-config-drift`. Each repository owns its implementation and CI. Native commands may run directly on the host when invoked there, but Make invokes those commands in containers. Test execution remains isolated.

## Commands

`make check` is the required Make target. It runs the complete verification gate in containers and fails when a check fails. Additional targets are project-owned:

| Target       | Checks                                                                              |
| ------------ | ----------------------------------------------------------------------------------- |
| `make check` | Static checks, unit and browser tests, markdownlint, ShellCheck and package dry run |
| `make lint`  | Static checks, markdownlint and ShellCheck                                          |
| `make test`  | Unit, protocol and browser tests                                                    |
| `make build` | Package dry run                                                                     |

## CI

A suitable prebuilt image exists, so CI runs native commands in that image without building a custom image. Make and CI use the same image references and frozen dependency locks. The aggregate gate installs each image/lock combination once for its checks. Separate CI jobs may repeat setup.

| Tool                | Image                         |
| ------------------- | ----------------------------- |
| Node and npm checks | `node:26.15.1`                |
| Markdownlint        | `node:24.24.0`                |
| ShellCheck          | `koalaman/shellcheck:v0.12.0` |
| Docker in CI        | `29.10.2`                     |

## Isolation

The shared [stock helper](../tests/container/stock) copies selected public source into a read-only bind view, with a writable container copy at `/work`. Git metadata and credential-shaped files are excluded.

Checks run as nonroot UID `19001`, with temporary HOME and scratch storage, a read-only root filesystem, dropped capabilities and no privilege escalation. Defaults are four CPUs, 4 GiB memory, bounded processes and `nofile=256:256`. Set `CHECK_CPUS` on runners with fewer than four CPUs. Project resource settings may also adjust memory and scratch sizes. Dependency setup may explicitly enable bridge networking; other invocations default to no network.

Dependency installation uses `npm ci --maxsockets=1` to stay within the default `nofile=256:256` limit. All other isolation settings are unchanged.

Projects write ordinary build outputs. The shared helper also permits an explicit output-directory bind when a project needs files from a container. Artifacts remain in scratch unless an output directory is explicitly supplied.

## References

- [Makefile](../Makefile) and [root helper](../tests/container/check-stock)
- [Project checks](../tests/container/checks)
- [Markdown tool manifest](../tests/container/package.json) and [lockfile](../tests/container/package-lock.json)
