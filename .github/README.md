# Orca: unofficial fork with lab releases

This is an **unofficial fork** of [stablyai/orca](https://github.com/stablyai/orca). It carries patches that are open as upstream pull requests but are not merged yet, and it publishes **lab builds** that include them.

> [!WARNING]
> Lab builds are not made or supported by the Orca team.
> - They install **over the official Orca**: same app name and bundle id (`com.stablyai.orca`), and they use the same settings and data.
> - **Auto-update is off.** To go back, reinstall the official Orca from [its releases](https://github.com/stablyai/orca/releases).
> - **macOS on Apple Silicon only.** No Intel, Windows or Linux builds.

## Download

**[Lab releases](https://github.com/rimusz/orca/releases)**: one pre-release per week, built on the newest upstream Orca release. Builds are signed with a Developer ID and notarized by Apple. Each release lists its upstream base, the pull requests it includes, and a SHA-256.

## What the lab builds add

- **Prompt caching**: stable prompt prefixes and prompt cache hit rates for workers, bots and automations. See [#70333](https://github.com/stablyai/orca/pull/70333), [#70327](https://github.com/stablyai/orca/pull/70327), [#70375](https://github.com/stablyai/orca/pull/70375), [#70380](https://github.com/stablyai/orca/pull/70380), [#70401](https://github.com/stablyai/orca/pull/70401) and [#77156](https://github.com/stablyai/orca/pull/77156), tracked in [#50919](https://github.com/stablyai/orca/issues/50919).
- **Agent fallback**: an ordered list of fallback agents that takes over a bot chat or an unattended worker when its agent hits a usage limit. See [#75866](https://github.com/stablyai/orca/pull/75866) and [#75867](https://github.com/stablyai/orca/pull/75867).

When these land upstream, the lab builds drop them, and the official Orca is the one to use.

## Branches

- `main`: upstream `main` plus this page.
- `lab/release-vX.Y.Z`: the source of each lab release (upstream release tag + the pull requests + a few lab-only commits, for example auto-update off).
- `lab/next`: upstream `main` with all the open pull requests merged, used to catch conflicts early.

## About Orca

Orca lets you run a fleet of bots with your own subscription (for example Claude Code, Grok, Agy, Codex), on desktop, mobile and a remote runtime. Orca's own documentation is in its [README](../README.md) and on [stablyai/orca](https://github.com/stablyai/orca).

Orca is MIT licensed. Copyright (c) 2026 Lovecast Inc.
