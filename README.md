<h1 align="center">
  <img src="assets/branding/chart/wordmark.svg" width="640" alt="DCS Sortie MCP">
</h1>

> DCS Sortie MCP is an independent open-source project for DCS World. It is not affiliated with or endorsed by Eagle Dynamics.

**Describe a mission in chat. Open the finished `.miz` in DCS World.**

DCS Sortie MCP connects your AI assistant to a local mission builder. Start with a short brief, refine an existing mission, or rebuild one to see how it works. You can create and validate missions with DCS closed.

[Download the latest release](https://github.com/sharRahul/dcs-sortie-mcp/releases/latest) · [Client setup](docs/user/clients.md) · [Example scenarios](examples/scenarios/README.md) · [Tool guide](docs/user/tools.md)

> Build a Caucasus training mission with an airborne Su-25T near Kutaisi. Give me clear weather, a short navigation route and a briefing. Validate it, save it as First_Sortie.miz and tell me where to find it.

## Quick start

**1. Connect your assistant**

Choose your app below. Download its file from the [release assets](https://github.com/sharRahul/dcs-sortie-mcp/releases/latest) and follow the setup guide.

| Setup guide | Download | Installation |
| --- | --- | --- |
| [Claude Desktop](docs/user/clients.md#claude-desktop) | `dcs-claude-desktop-<version>.mcpb` | Open the extension directly. |
| [ChatGPT Desktop](docs/user/clients.md#chatgpt-desktop) | `dcs-chatgpt-plugin-<version>.zip` | Extract into a repository clone and install through the local marketplace. |
| [Codex](docs/user/clients.md#codex) | `dcs-others-<version>.zip` | Extract the archive, install the enclosed `.tgz` and register the server. |
| [Other MCP clients](docs/user/clients.md#others) | `dcs-others-<version>.zip` | Install the enclosed `.tgz` and configure a local MCP server. |

The `.tgz` requires **Node.js 20+**. Claude Desktop uses its own Node runtime. ChatGPT plugin availability depends on your desktop app and account. Browser chat cannot connect through these downloads.

**Use GitHub Releases only.** The package is distributed directly through GitHub. Avoid `npx dcs-sortie-mcp`, which could run an unrelated package.

**2. Build your first mission**

Try the prompt above. Caucasus and the Su-25T are included with DCS World. For other missions, ask your assistant to list the required maps and aircraft. It can choose missing details from your flying history and explain what it picked.

**3. Fly and refine**

Open the returned file in the Mission Editor. Check the briefing and player slot, then fly. Validation checks file structure. A flight test confirms how the AI, audio and objectives behave.

To revise the mission, stay in the same chat and ask for a new copy.

> Move the start farther from Kutaisi, add a wingman and change the time to sunset. Save a new copy and keep the original.

## What you can build

| Goal | Try asking |
| --- | --- |
| A complete sortie | “Build a Hornet strike mission on the Persian Gulf map. Choose a target and explain the route.” |
| A defended area | “Add a depot with air defences, reserves and friendly ground forces nearby.” |
| A terrain check | “Check whether the ridge blocks line of sight along my route. Flag gaps in the elevation data.” |
| A mission comparison | “Rebuild this mission as a separate file and tell me which details changed.” |
| Radio traffic | “Play my recorded radio message when the lead aircraft enters the approach zone.” |

You can also edit payloads, weather, routes and triggers, or add the bundled MIST, MOOSE, Skynet-IADS and Splash Damage scripts. [Browse more scenarios](examples/scenarios/README.md).

### Terrain and placement

Run a mission on the map you want to scan, then ask your assistant to scan known ground positions for buildings, slope and water. Scans can resume later. The builder reuses the results offline when placing air defences. [Set up the optional DCS bridge](docs/reference/technical-reference.md#live-bridge-setup).

### Working with your files

Give your assistant the full path to an existing mission. Rebuilds preserve the source, and replacing an existing output requires explicit approval. You can [change the save folder](docs/user/clients.md#mission-save-folder).

By default, the server reads local missions and recorded flights to learn common aircraft, maps and ground positions. Set `DCS_MCP_BACKGROUND_LEARNING=false` to read them only when needed. [How local learning works](docs/user/clients.md#what-is-read-from-your-missions).

## Updates

Ask **“Check for DCS Sortie MCP updates.”** In clients that display MCP Apps, a newer release brings up an **Update server** or **Download update** button. In any text-only client, say **“Update DCS Sortie MCP”** and confirm when prompted.

The npm package updates in place. Claude Desktop and ChatGPT plugin users finish installation in their app. Source checkouts get instructions. [Update and restart guide](docs/user/clients.md#updates)

## Help and reference

<details>
<summary><strong>Connection, audio and mission troubleshooting</strong></summary>

- **Not sure what is wrong?** Ask your assistant to "check my DCS setup", or run the [setup check](docs/user/clients.md#check-any-connection).
- **No DCS tools in your chat?** Follow the setup for your app, restart it and open a new chat.
- **DCS is not connected?** File creation still works. Live controls need the optional DCS connection script and a running simulator. [Setup](docs/reference/technical-reference.md#live-bridge-setup)
- **Audio conversion fails?** It needs optional FFmpeg. [Audio setup](docs/user/mission-audio.md)
- **No spoken ATC?** Voices need FFmpeg plus an ElevenLabs key (`ELEVENLABS_API_KEY`) or installed Windows voices; without one, missions keep DCS's own ATC. [Speech](docs/user/mission-audio.md#speech-text-to-audio)
- **A mission will not open?** Ask your assistant to validate it and check the DCS error log.

</details>

<details>
<summary><strong>Finding tools and planning a mission</strong></summary>

The server starts with everyday tools. Search with `dcs_tool_catalogue` and enable the toolsets you need. If your client cannot refresh its tool list, call a tool by name through `dcs_run_tool`.

The [mission build order and toolsets](skills/dcs-mission-production/references/mission-content.md#agent-routing-and-mission-build-order)
cover placement, ordered Lua scripts, payloads, terrain, scenery, routes, controller voices and verification.
Agents can read the same guide with `dcs_tool_catalogue guide=checklist`; add `topic=terrain-placement`,
`topic=mission-scripting` or `topic=voice-comms` to retrieve one toolset with its prerequisites and calling order.

</details>

<details>
<summary><strong>Building from source</strong></summary>

Install [Node.js 20+](https://nodejs.org/) and [Git](https://git-scm.com/downloads), then run each line in a terminal, stopping if any command fails:

```powershell
git clone https://github.com/sharRahul/dcs-sortie-mcp.git
cd dcs-sortie-mcp
npm ci
npm run package:build
npm run package:verify
```

This creates and tests the npm tarball locally. The [connection guide](docs/user/clients.md) also explains how to use the built clone directly. Building does not publish anything to npm.

</details>

[Technical reference](docs/reference/technical-reference.md) · [Tested features and limits](docs/development/verification.md) · [Report a problem](https://github.com/sharRahul/dcs-sortie-mcp/issues) · [Security](SECURITY.md)

## Contributing

[Contributor guide](CONTRIBUTING.md) · [Documentation](docs/README.md) · [Project scripts](scripts/README.md) · [Release process](docs/development/releasing.md)

DCS Sortie MCP is licensed under [Apache 2.0](LICENSE) © [github.com/sharRahul](https://github.com/sharRahul). Included community Lua frameworks retain [their own licenses and credits](vendor/lua/README.md).

DCS Sortie MCP is an independent open-source project for DCS World. It is not affiliated with or endorsed by Eagle Dynamics.
