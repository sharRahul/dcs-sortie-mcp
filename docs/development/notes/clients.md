# Claude Desktop, packages and user experience

Contributor notes, moved unchanged from `CLAUDE.md`. "This file" means these notes.

## Claude Desktop: config merge and the MCPB extension (0.6.4) — offline only

Two routes, both tested without the app: `dcs-sortie-mcp install-claude-desktop` and
`npm run bundle:build` / `bundle:verify` (a `.mcpb`). `docs/user/claude-desktop.md` is the
user-facing page.

- **That config file is not ours.** `claude_desktop_config.json` also holds the app's own
  `preferences` tree (sidebar state, folder grants, per-account flags). `configureClaudeDesktop`
  therefore parses, merges one key under `mcpServers` and writes the whole object back, copying
  the old file to `<config>.bak-<timestamp>` first. It REFUSES a file it cannot parse, an
  `mcpServers` that is not an object, and an existing entry of that name that differs (until
  `--force`). A rewrite would silently cost the user their app settings.
- **`--local` refuses an npx cache path** (`_npx`, `.npm-cache`, `_cacache`): pinning the app
  to a directory npx may clear produces a server that works today and is gone later.
- **MCPB facts** (spec `modelcontextprotocol/mcpb` MANIFEST.md, plus Anthropic's own
  `mcp-server-dev:build-mcpb` skill, which is where to start — it was missed the first time
  and the three corrections below all came out of it): `manifest_version` **`0.4`** with the
  matching `$schema`; the 0.4 schema sets `additionalProperties: false`, so an unknown key is
  rejected. Required top-level fields are `manifest_version`, `name`, `version`,
  `description`, `author` (with `author.name`), `server`; `server.mcp_config` expands
  `${__dirname}`, `${HOME}` and `${user_config.<key>}` in `args` and `env` ONLY; `user_config`
  types are string/number/boolean/directory/file. Claude Desktop ships its own Node, so
  `"command": "node"` needs nothing installed. The manifest is GENERATED from package.json
  (`scripts/build/claude-bundle-manifest.mjs`) so the version cannot drift;
  `tests/claude-desktop.test.ts` checks it against that field list.
  No `compatibility.claude_desktop` range and no `platforms` list are claimed — a constraint we
  cannot check could only block an install. No `icon`: this repo ships no PNG.
- **Validate with Anthropic's own CLI, not by reading the schema.**
  `@anthropic-ai/mcpb` is a dev dependency and `npm run bundle:validate` runs
  `mcpb validate`. It passes, and it also passed the earlier hand-written `0.3` manifest, so
  the bump is to the current schema rather than a fix for something broken.
- **`mcpb pack` drops files our zip kept.** Packing the same staging directory with the
  official CLI gave 2609 files / 5.0 MB against our 4842 / 6.7 MB, and every CLI entry was
  already in ours — the difference is `.d.ts`, `.d.ts.map` and `.js.map`, which the npm
  package publishes and an extension has no use for. `PRUNE` in `build-claude-bundle.mjs`
  removes them from the staging tree (1579 files), so staging equals what ships: 3264 entries,
  5.1 MB. adm-zip still does the zipping, which keeps the build offline.
- **There is no `--published` mode.** The npm name is unowned, so an `npx` entry could run a stranger's
  package. The installer always writes local Node + `dist/index.js`; `--published` is refused and
  `server.json` lists no packages while package.json is private (tests/release-gates.test.ts).
- **Every `user_config` field is optional and must stay that way.** An unanswered field expands
  to an empty string, and the server's env reads (`?.trim() || default`, `if (explicit)`) treat
  that as unset. `bundle:verify` launches the unpacked bundle with all five empty for exactly
  this reason. A `required: true` field would make the extension unstartable until answered.
- The bundle is ~5.1 MB and 3264 entries (dist + data + production node_modules), and the
  server registers **198 tools** through it.

**Distribution is GitHub-only.** Publish accepted packages through the controlled GitHub draft-release process in `docs/development/releasing.md`. `package.json` is private to prevent accidental npm registry publication. Users install a release tarball or a permanent clone without an npm account. Never switch to a registry-based fallback or present `npx dcs-sortie-mcp` / `--published` as supported. CI and package acceptance must pass on the exact release commit, and all downloaded assets must pass the release checksum review before publishing the draft.

Preflight that IS done for 0.6.4: `npm pack` (542 files, 1.3 MB), the tarball installed into a
scratch project, its own `bin` resolving, `--version` and `install-claude-desktop --dry-run`
run from it. `prepublishOnly` deletes `dist/` before rebuilding, which breaks a `--local`
Claude Desktop entry for the length of the publish.

To verify in Claude Desktop next: the app accepting the `.mcpb`, rendering the five settings
prompts and listing the tools; whether ~200 tools in one client is usable, which nothing here
measures; a mission authored end to end from an app chat; `install-claude-desktop` against a
real `%APPDATA%\Claude` config followed by a restart.

## User experience layer (2026-12-22) — offline only

- `src/request.ts`: `reportProgress` and `askChoice` work anywhere below a handler (AsyncLocalStorage set in
  `captureCatalogue`). `askChoice` returns undefined when the client has no dialogs, so always have a fallback.
- `dcs_status setup=true` and `dcs-sortie-mcp doctor` share `src/dcs/setup-check.ts`. `installed-copies.ts` reads other
  apps' settings: return only names, paths and versions, never `env` (API keys).
- `src/dcs/update.ts`: at most one GitHub request a day (off: `DCS_MCP_UPDATE_CHECK=false` or state dir `off`), cached for
  the NEXT start's instructions line. Installing is always the user's request (`dcs_update_server`, CLI
  `update`), and a download must match GitHub's SHA-256. Never install silently. Release asset names are fixed in
  `prepare-github-release.mjs`; changing them breaks updating for installed copies.
- The DEFAULT list is the core toolset (`CORE_TOOLS` in toolsets.ts); `--toolsets all` / `DCS_MCP_CORE_TOOLS=false` lists
  everything. Hidden tools stay reachable three ways: `dcs_tool_catalogue enable=[...]` (`tools/list_changed`), a direct
  call (`beforeCall` turns the tool on first, for clients that never list), and `dcs_run_tool` for apps that do not
  refresh. Checked 2026-12-22: Claude Code picks up enabled tools mid-chat; `codex exec` 0.167.0 does not and
  used `dcs_run_tool`. Claude Desktop and ChatGPT have not been checked. `--tools` and other toolsets stay a hard limit. Tests and scripts that need the full list pass the env.
- `confirmFirst` (request.ts) guards updating the server and starting DCS: the client's dialog, else ask in chat and call
  again with `confirm=true`. `throwIfCancelled` belongs between steps where stopping leaves nothing half-written.
- Never start a program through a shell: `execFile`/`spawn` with an argument array (npm runs as `node npm-cli.js`).
- `dcs_load_mission start=true` (`src/dcs/launch.ts`) starts DCS into a mission and refuses while DCS runs. Never make it
  close DCS. The arguments match the hand-run launch in verification.md, but the tool itself has not started DCS yet.
- `dcs_miz_save_as` answers with `saveSummary` (`src/miz/save-summary.ts`), read from the mission, never inferred.
