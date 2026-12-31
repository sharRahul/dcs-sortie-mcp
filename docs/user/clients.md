# Connect your AI app

One DCS Sortie MCP server works with different apps over a local MCP connection. You do not need a separate npm package for each app. DCS can stay closed while you create mission files.

## Install the package

Install Node.js 20+ first. Download **Others** (also used by Codex) from the [latest GitHub release](https://github.com/sharRahul/dcs-sortie-mcp/releases/latest). Unzip it to find `dcs-sortie-mcp-<version>.tgz`. No npm registry account is needed.

Open a terminal in a permanent folder you want to keep, and run this with the actual tarball path:

```powershell
npm install --prefix ./dcs-tools --ignore-scripts "C:\Downloads\dcs-sortie-mcp-0.1.2.tgz"
node ./dcs-tools/node_modules/dcs-sortie-mcp/dist/index.js --version
```

No npm login is needed. npm may download the package's dependencies. Keep `dcs-tools` after setup: your app starts the server from there. See [Updates](#updates) for newer versions.

The package and desktop bundles include optional MIST, MOOSE, Skynet-IADS and Splash Damage Lua sources. They are used only when requested, as a fallback to local DCS script installations. [Included versions and upstream notices](../../vendor/lua/README.md).

In the examples below, replace `F:/DCS/dcs-tools/node_modules/dcs-sortie-mcp/dist/index.js` with your installed file's **absolute path**. A built GitHub clone's `dist/index.js` works too. Use `(Get-Command node).Source` in PowerShell to find Node's absolute path. Configuration examples must be merged with existing settings, not pasted over them.

## Claude Desktop

For the simplest install, download the Claude Desktop `.mcpb` from the same release and open it in Claude Desktop. Review its settings, install it, restart the app and ask for the DCS tools. This bundle contains its server and dependencies.

For an installed npm tarball, run:

```powershell
node "F:/DCS/dcs-tools/node_modules/dcs-sortie-mcp/dist/index.js" install-claude-desktop --local
```

The installer records absolute paths, keeps a backup and preserves other app settings. Quit and restart Claude Desktop. See [the full setup guide](claude-desktop.md) for custom folders and extension verification limits.

## ChatGPT Desktop

Use the local desktop plugin, not the npm tarball as a file attachment to a chat. Download the ChatGPT plugin ZIP from the same release and unzip it into `plugins/dcs-chatgpt/` in your repository clone, replacing its generated bundle. The repository marketplace then points to the complete plugin; follow [local plugin installation](../../plugins/dcs-chatgpt/README.md#install-locally).

OpenAI documents bundled MCP servers and repository marketplaces for local desktop plugins. Availability depends on your app and account. This package does not create a ChatGPT web endpoint or establish account access. [OpenAI packaging documentation](https://developers.openai.com/plugins/build/plugins).

## Codex

Register the installed server, then start a new chat:

```powershell
codex mcp add dcs -- node "F:/DCS/dcs-tools/node_modules/dcs-sortie-mcp/dist/index.js"
```

The same command works with a built clone's absolute `dist/index.js` path. [Codex MCP documentation](https://developers.openai.com/codex/mcp/).

## Others

Use the **Others** download for any app that supports a local MCP server over stdio. Follow the package installation above, then open your app's MCP settings.

Set the command to the absolute path of Node.js and add the installed server entry as its argument:

```json
{
  "mcpServers": {
    "dcs": {
      "command": "C:/Program Files/nodejs/node.exe",
      "args": ["F:/DCS/dcs-tools/node_modules/dcs-sortie-mcp/dist/index.js"]
    }
  }
}
```

Replace both paths with the actual locations on your computer. Your app may use a different configuration format; use the same command and argument in its local MCP settings. Restart the connection and open a new chat.

The server lists about 40 everyday tools at first, which leaves more room in the conversation. Nothing is lost: the assistant finds the others with `dcs_tool_catalogue` and turns them on when needed. If your app does not show tools turned on during a chat, the assistant runs them through `dcs_run_tool`; your app then asks about `dcs_run_tool` instead of the tool behind it, so don't set that one to "always allow".

These options change the list, and the last two add up:

- `--toolsets all` lists every tool from the start. In the Claude Desktop extension, switch off **Start with fewer tools**; elsewhere you can also set `DCS_MCP_CORE_TOOLS=false`.
- `--toolsets mission-session,terrain-placement` exposes only those purpose groups. The group names are the toolset ids in the [mission checklist](../../skills/dcs-mission-production/references/mission-content.md). `dcs_tool_catalogue` is always included.
- `--tools name1,name2` exposes only those tools.

 Keep session persistence enabled if your app starts a new server process for each request.

The server must run on the computer that owns the mission files and optional DCS connection. An app that only supports remote HTTP MCP connections needs a separate transport setup.

## Check any connection

Something missing or not working? Run the setup check, or ask your assistant to "check my DCS setup":

```powershell
node "F:/DCS/dcs-tools/node_modules/dcs-sortie-mcp/dist/index.js" doctor
```

It lists the DCS folders, mission folder, live link, FFmpeg and voices, and finds copies of this server that are outdated or loaded twice by one app. Each problem comes with its fix, and nothing is changed. Add `--check-updates` to ask GitHub for a newer release; without it the check itself does not go online.

## Updates

The server asks GitHub at most once a day whether a newer release exists, and your assistant tells you at the start of a later chat. Only a plain request to GitHub is made: nothing about you or your missions is sent. Nothing is installed until you ask.

Ask **“Check for DCS Sortie MCP updates”** to run `dcs_check_update`. This reads release metadata without downloading or installing software. Clients that render MCP Apps show the installed and available versions and an action for your installation when an update is available. Click the button and approve any confirmation your client displays.

If the card is unavailable, say **“Update DCS Sortie MCP”** in chat to use `dcs_update_server`. The client may ask for confirmation in a dialog or in chat. You can also run the update directly from a terminal.

```powershell
node "F:/DCS/dcs-tools/node_modules/dcs-sortie-mcp/dist/index.js" update
```

| How you installed it | What happens |
|---|---|
| Others download (npm folder) | The new version is installed over the old one. Restart your apps. |
| Claude Desktop extension | The new `.mcpb` is downloaded and shown in File Explorer. In Claude Desktop open **Settings > Desktop app**, choose **Manage** next to **Extensions**, drag the file onto that page, choose **Install** and restart the app. |
| ChatGPT plugin | **Download ChatGPT update** saves a verified ZIP to Downloads. Extract it into `plugins/dcs-chatgpt` in your repository clone, reinstall from the local marketplace and restart your app. |
| Source checkout | The server shows manual update instructions and leaves your working tree untouched. |

Restart the app and ask it to check again to confirm the running version. The button requires a server build that includes `dcs_check_update`. On v0.1.3 use the chat command first. If your client restricts tools, enable both update tools.

Every download is checked against the checksum GitHub publishes. To stop the daily check, set `DCS_MCP_UPDATE_CHECK=false`, or turn off **Look for updates** in the extension's settings. Versions 0.1.2 and older cannot do this: update them by hand once.

Ask your app:

> List the DCS tools. Create a simple Caucasus training mission with an airborne player F-16. Validate it and save a new .miz file. Tell me the full path.

Supply a mission filename and use the returned full path, which points into the configured mission save folder. Open that file in DCS to check flight behavior. For live DCS controls, ask the connected assistant to install the hook using `dcs_install_hook`, or run the installed entry script with `install-hook`, then restart DCS. A smaller tool selection may not include the hook installer.

## What has been verified

`npm run package:verify` installs the built tarball outside the checkout, checks its CLI and resources, tests the Claude config installer against a temporary config, installs the hook into a temporary profile, and creates, validates, saves and reopens a mission over MCP with both the full and starter selections. Plugin and MCPB verification run separately. Client configuration was checked against the linked primary documentation; actual app screens, account access and in-flight behavior are separate checks.

## Mission save folder

All MCP mission saves go to `%USERPROFILE%\Saved Games\DCS\Missions\My Mission` by default. The server resolves the current user's profile and creates the folder when saving. `dcs_miz_save_as` keeps the filename from `outPath` and ignores its directory, so always use the returned `outPath` to reopen or load the mission.

To choose a different enforced folder, set `DCS_MISSION_OUTPUT_DIR` to an absolute directory in your MCP server environment and restart the connection. For example: `"DCS_MISSION_OUTPUT_DIR": "C:/Users/your-name/Saved Games/DCS/Missions/My Mission"`. An empty setting uses the default. Claude Desktop bundles expose this as **Mission output folder**.

Production projects and acceptance kits are created as subdirectories beneath this folder to preserve their revision and evidence structure. Mission generation in older production projects outside the configured folder is refused; create a new project in the folder or open and export its mission with `dcs_miz_save_as`. Existing-file and source-file overwrite protections still apply. Standalone developer scripts and low-level archive utilities retain their explicit output paths.

## What is read from your missions

To place forces on real ground and to pick the aircraft and map you usually fly, the server reads the missions and recorded flights in your DCS folders. This starts shortly after your app connects and runs in small steps. Positions, counts and aircraft types are kept in your user data folder and are not sent anywhere; the assistant sees only what a tool returns. To read them only when a tool needs them, set `DCS_MCP_BACKGROUND_LEARNING=false`.
