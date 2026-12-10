# Crafter CLI

[![npm](https://img.shields.io/npm/v/@crafterhq/cli.svg)](https://www.npmjs.com/package/@crafterhq/cli)
[![license](https://img.shields.io/npm/l/@crafterhq/cli.svg)](LICENSE)

Build, check, preview and publish themes for [Crafter](https://crafter.net.tr) stores from your terminal.

- Start from an AI-friendly starter theme for game server stores or digital products.
- Live-preview your work on your real store data, with hot reload, in a private development theme.
- Catch problems before you push with `crafter theme check` (Liquid, schemas, locales, security, size).
- Submit your theme to the Crafter Theme Marketplace and follow its review from the terminal or CI.

Full documentation: [docs.crafter.net.tr/en/developers/themes/cli](https://docs.crafter.net.tr/en/developers/themes/cli)

## Install

```bash
npm install -g @crafterhq/cli
crafter --help
```

Requires Node.js 20.19 or later. You can also run it without installing: `npx @crafterhq/cli <command>`.

> The package moved from `@crafter-cms/cli` to `@crafterhq/cli`; the `crafter` command is unchanged.
> Remove the old package with `npm uninstall -g @crafter-cms/cli`.

## Quickstart

```bash
# 1. Sign in (opens your browser; pick the stores the CLI may access)
crafter login

# 2. Create a theme from a starter
crafter theme init my-theme --template games      # game server store
#   or: --template digital                         # licenses, downloads and digital products
#   or: --template neutral                         # neutral starter that uses every theme v2 feature
cd my-theme

# 3. Preview it live on your store (private development theme, hot reload)
crafter theme dev --open                           # http://127.0.0.1:9292

# 4. Check it before you push or submit
crafter theme check

# 5. Push it to your store, or submit it to the marketplace
crafter theme push --theme development
crafter publish --version 1.0.0 --message "First release" --watch   # uploads the folder, then submits it
```

If you have more than one store, pick the default one with `crafter switch --store <id|name|domain>`.

Messages are available in English and Turkish: the CLI follows your system language, or use `--lang en`.

## AI-friendly starters

`crafter theme init` copies one of three starters. They share the same theme v2 core (sections, blocks, section
groups, JSON templates, 20 locales, design tokens, light/dark mode) and pass `crafter theme check` with no findings.

| Template | For | Highlights |
| --- | --- | --- |
| `games` (`starter-games`) | Game server stores | Player sign-in, server list, ranks and cosmetics, chest, vote, punishments, forum, Discord |
| `digital` (`starter-digital`) | Digital products | Pricing plans, license keys and downloads, release notes, docs links |
| `neutral` (`starter-v2`) | Anything else | Every theme v2 feature in a neutral design |

The `games` and `digital` starters ship with `AGENTS.md`, `CLAUDE.md` and `llms.txt`, so AI coding agents (Claude Code,
Cursor, Codex and others) know the theme structure, the rules `theme check` enforces and the commands to run. Open the
folder in your agent and describe the store you want.

They also include a marketplace store page (`listing/en.md`, `listing/tr.md`, `listing/screenshots/`) and a
`CHANGELOG.md`, ready to fill in before you submit.

## Commands

### Account and stores

| Command | Description |
| --- | --- |
| `crafter login [--store <id>] [--scope ...]` | Sign in with your browser. Default scopes are `themes:read themes:write marketplace:read marketplace:submit marketplace:write`, so a fresh login can push to stores and upload and submit marketplace themes; add `themes:publish` to make themes live or write to the live theme. When a command needs a scope your token lacks, it prints the exact `crafter login --scope ...` line. |
| `crafter logout` | Revoke the session on the server and remove it from this computer. |
| `crafter whoami` | Show the user, scopes and allowed stores. |
| `crafter switch --store <id\|name\|domain>` | Choose the default store. |

Tokens are stored in the operating system keychain (macOS Keychain, Windows Credential Manager, Linux Secret Service),
or in `~/.crafter/credentials.json` (mode 0600) when no keychain is available. Resetting your password, signing out of
all sessions or resetting 2FA ends the CLI session; run `crafter login` again.

### Themes

| Command | Description |
| --- | --- |
| `crafter theme init [dir] [--template games\|digital\|neutral] [--name <name>]` | Create a theme from a starter. |
| `crafter theme check [dir] [--fail-level error\|warning] [--marketplace]` | Check the theme without uploading it. Exits with 1 on errors; use `--json` in CI. Marketplace readiness (CHANGELOG.md mentions the manifest version, `listing/en.md`, screenshots, `marketplaceThemeId`) is reported as warnings; `--marketplace` makes them errors. |
| `crafter theme open --marketplace [--theme <id>]` | Open a signed preview link of your marketplace theme's working copy. |
| `crafter theme pull --marketplace [--theme <id>]` | Download the marketplace working copy. |
| `crafter theme dev --marketplace [--theme <id>]` | Keep your marketplace theme's working copy in step with the folder while you code (see Marketplace). |
| `crafter theme dev [--store] [--port 9292] [--open]` | Live preview of your private development theme with your store's real data. Only changed files are uploaded; CSS changes apply without a reload and changed sections re-render on their own. |
| `crafter theme push --theme <id\|name\|live\|development>` | Upload local files (changed files only). `--create <name>` creates a new theme. `--only`, `--ignore`, `--nodelete`, `--allow-live`. |
| `crafter theme push --marketplace [--theme <marketplaceThemeId>]` | Upload the whole folder to your marketplace theme's working copy (see Marketplace). |
| `crafter theme pull --theme <...>` | Download theme files, for example editor changes: `crafter theme pull --theme development --only "templates/*.json"`. |
| `crafter theme list` | List the store's themes and your development theme. |
| `crafter theme open --theme <...>` | Open the live theme on the store, or another theme in the editor. |
| `crafter theme rename <name> --theme <...>` | Rename a theme. |
| `crafter theme delete --theme <...>` | Delete a theme (the live theme cannot be deleted). |
| `crafter theme publish --theme <...>` | Make a theme live on your own store (needs `themes:publish`). |
| `crafter theme share [--page /products]` | Print a 1-hour preview link of your development theme to share with others. |

**Safety guards.** Pushing to the live theme needs `--allow-live` and a confirmation (`--force` with
`--no-interactive`). `theme push` and `theme dev` only run inside a theme folder. A push that would delete more than
20 files, or more than 30% of the files on the server, asks for confirmation first.

**What `theme check` covers.** Liquid syntax, `{% schema %}` blocks and settings, JSON templates and section groups
(with the same rules and error codes as the theme editor), locale files and `t:` references, missing snippets, sections
and assets, hardcoded visible text, correct use of the Crafter SDK for cart and checkout, output escaping, embedded
secrets, scripts from untrusted sources, requests to non-Crafter hosts and oversized assets. See
[Theme check](https://docs.crafter.net.tr/en/developers/themes/theme-check) for every rule.

### Marketplace

Submit a version of your marketplace theme for review and follow the decision. The marketplace theme id comes from
`--theme <id>` or `marketplaceThemeId` in `crafter-manifest.json`.

| Command | Description |
| --- | --- |
| `crafter publish [--version <x.y.z>] [--message <notes>] [--watch]` | Submit the theme's current development files as a new version for review (also `crafter theme submit`). The version defaults to `themeVersion` in `crafter-manifest.json`. |
| `crafter status [version] [--watch]` | Review status, dates and reviewer comments of a version (the newest one by default). |
| `crafter versions` | Every submitted version with its status and comments; the live version is marked. |
| `crafter listing preview [--locale en] [--out preview.html]` | Render `listing/<locale>.md` with the marketplace renderer and list problems. |

`crafter publish` (marketplace submission) is not `crafter theme publish` (make a theme live on your own store).

**Upload and keep developing.** A marketplace theme has an unapproved working copy that stores never see; versions are
snapshots of it that the reviewers approve. The whole workflow:

```bash
crafter login                                  # once; the default scopes already cover the marketplace
crafter theme check --marketplace              # CHANGELOG.md, listing/en.md, screenshots, marketplaceThemeId
crafter theme push --marketplace               # zip the folder into the working copy (id from crafter-manifest.json)
crafter theme dev --marketplace                # keep coding: changed files are sent as you save
crafter publish --version 1.1.0 --message "New header" --watch   # uploads again, submits, follows the review
```

- `theme push --marketplace` zips the folder with the usual rules (`.crafterignore`, no dotfiles, `node_modules` or
  `.zip`), always includes `listing/`, `CHANGELOG.md` and `crafter-manifest.json`, and replaces the working copy
  (`POST /marketplace/themes/:id/sync`, at most 50 MB). The id comes from `--theme <id>` or `marketplaceThemeId`.
- `theme dev --marketplace` uploads the ZIP once, then sends each changed file (`PUT`/`DELETE
  /marketplace/themes/:id/file`); a big burst of changes is re-sent as one ZIP. It does not start a preview proxy.
- `crafter publish` uploads the folder first (skip with `--no-upload`), then submits the version. It stops before
  uploading when `CHANGELOG.md` or `listing/en.md` is missing.
- Preview: `theme push --marketplace` and `publish` print the 2-hour signed preview link of the working copy (sample
  data) that the server returns; `theme dev --marketplace` prints it at start and renews it a few minutes before it
  expires; `crafter theme open --marketplace [--dataset <name>]` requests a fresh link and opens it. If the preview host
  is not configured the server answers 503 and no link is shown.
- Pull: `crafter theme pull --marketplace [--only ...]` downloads the working copy (5 files at a time); files whose
  content already matches are skipped, and a local `crafter-manifest.json` is kept unless you pass `--force`.

The store page comes from the theme package: `listing/en.md` (required; front matter `tagline`, `games` (game ids, `digital` for digital product stores, or `*` for every store),
`categories`, `features`; sections Overview, Features, Compatibility, Support and optional FAQ), optional
`listing/<locale>.md`, 1-8 screenshots in `listing/screenshots/` (the first one is the cover) and `CHANGELOG.md`.
Versions must be semver and greater than the previous version. See
[Publishing](https://docs.crafter.net.tr/en/developers/themes/publishing).

`--watch` polls until the review is decided (backoff from 10 seconds up to 2 minutes, stops after 60 minutes;
`--interval`, `--timeout`). Exit codes of `crafter status` and `crafter publish --watch`:

| Code | Meaning |
| --- | --- |
| 0 | Approved |
| 10 | Pending review (also when `--watch` times out) |
| 11 | Rejected |
| 12 | Changes requested |
| 13 | Unknown status |
| 1 | Error (for example not logged in, theme or version not found) |

```bash
crafter publish --version 1.2.0 --message "New header" --watch --json --no-interactive
crafter status 1.2.0 --json
```

### Common flags

| Flag | Description |
| --- | --- |
| `--json` | Machine-readable output (tokens are never printed). |
| `--env <name>` | Environment from `crafter.theme.toml`. |
| `--no-interactive` | Never prompt (CI). |
| `--path <dir>` | Theme folder. |
| `--lang en\|tr` | Message language (default: system language). |

### Deprecated commands

`crafter dev` (use `crafter theme dev`) and `crafter pack` still work with a warning. The 1.x `push`, `pull` and
`rollback` commands were removed; use `crafter theme push`, `crafter theme pull` and `crafter theme init`.

## Project files

### `crafter.theme.toml`

Developer settings. It is never uploaded to the store or included in the package.

```toml
[environments.default]
store = "<websiteId>"
theme = "<themeId>"          # default theme for push/pull (optional)

[environments.staging]
api = "https://api.staging.example.com"
site = "https://staging.example.com"   # derived from the API URL when omitted
store = "<websiteId>"
ignore = ["assets/*.map"]
port = 9393
```

Environment selection: `--env` > `CRAFTER_ENV` > the environment named `default` > the only environment.

### `.crafterignore`

One ignore list in `.gitignore` syntax. Dotfiles and dot folders (`.env`, `.git`, ...), `node_modules`, `dist` and
`.zip` files are always excluded.

### `crafter-manifest.json`

The theme's identity. The CLI only reads it and asks before changing it.

## CI

Create a developer token (`crft_pat_...`) under "Developer tokens" in your Crafter account and pass it as
`CRAFTER_TOKEN`; no login is needed:

```bash
CRAFTER_TOKEN=crft_pat_... crafter theme check --fail-level warning
CRAFTER_TOKEN=crft_pat_... crafter theme push --theme <id> --no-interactive --json
```

Writing to the live theme from CI needs the `themes:publish` scope and `--allow-live --force`.

## Links

- Theme docs: [docs.crafter.net.tr/en/developers/themes](https://docs.crafter.net.tr/en/developers/themes)
- CLI reference: [docs.crafter.net.tr/en/developers/themes/cli](https://docs.crafter.net.tr/en/developers/themes/cli)
- Browser SDK: [`@crafterhq/sdk`](https://github.com/crafterhq/sdk) and [docs](https://docs.crafter.net.tr/en/developers/sdk)
- Changelog: [CHANGELOG.md](CHANGELOG.md)
- Issues: [github.com/crafterhq/cli/issues](https://github.com/crafterhq/cli/issues)

## License

[Apache-2.0](LICENSE)
