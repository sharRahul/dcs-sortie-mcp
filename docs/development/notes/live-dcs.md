# Running DCS: hook, telemetry, flown results

Contributor notes, moved unchanged from `CLAUDE.md`. "This file" means these notes.

## Getting from a built .miz to a running mission

`dcs_load_mission` (hook `loadmission`) calls `net.load_mission`, which **swaps the mission
on an already-running session** — it is the server mission-rotation call (DCS's own
`common.lua` gates it behind `DCS.isServer()`). It does NOT start a mission from a cold
menu: verified on this install (DCS multithreaded), from a cold menu `net.load_mission`
returns nil and does nothing — no `onMissionLoadBegin`, no load — from BOTH the GUI render
tick and an `onSimulationFrame` tick (`onSimulationFrame` does fire at this install's menu,
so `simTicking` is true there; it still no-ops). There is no menu→mission API a Lua hook
can drive; a true cold start would need `net.start_server(settings)`, which hosts an MP
server and changes single-player semantics, so it is deliberately not used.

The hook therefore **refuses `loadmission` unless `phase == "running"`**, with a clear "no
mission is running" error, instead of reporting a phantom success. To go from a built `.miz`
to flying: start any mission once (fly it), then `dcs_load_mission` swaps in the authored
one. `net.load_mission` only takes effect on the simulation thread, so `loadmission` is held
for an `onSimulationFrame` tick like the mission-env commands (`needsSimThread`).

Loading is **asynchronous**: it returns before the mission is up, and a mission that fails
to open reports it in dcs.log and nowhere else. Poll `dcs_bridge_status` for
`phase: running -> loading -> running`, then read the log.

`dcs_bridge_status` sends the hook's `status` command, not `ping`, so it surfaces `phase`,
`missionEnv`, `simTicking` and `mission` — check `phase` BEFORE any mission-environment tool
or `dcs_load_mission`. It falls back to `ping` if `status` is rejected, so an older installed
hook still reports connectivity. `ping` alone only proves the socket answers: it returns
`{pong, time}` from the menu just as happily as from a running mission, which is exactly the
false positive that made mission-env tools fail with `attempt to index global 'timer'`.

## Live telemetry

`runtime/dcs/dcs-mcp-telemetry.lua` runs in the mission environment (load it last, after the
frameworks) and writes `[DCSMCP] <KIND> key=value ...` lines to dcs.log: framework presence,
the terrain audit, world events, player state, per-site IADS status, and `DCSMCP.trig(name)`
for triggers to call from a `do_script` action. That last one matters — a trigger that never
fired and a trigger that fired into a broken action are otherwise indistinguishable.

The log is the transport on purpose: it is the one channel that still works while the
mission is loading and after a script has blown up. `scripts/dev/monitor-flight.mjs` tails it
incrementally alongside a bridge poll and maintains a small `digest.json`.

`scripts/dev/build-e2e-mission.mjs` builds a full Persian Gulf test mission through these APIs;
`scripts/verify/verify-mission.mjs` runs the offline acceptance checks (validator, ED's own
`fixUnitsPos`, compiled-trigger syntax, unit geometry) against any `.miz`.

## What DCS needs before a flight spawns (verified live, DCS 2.9.31, 2026-11-16/17)

- A flight starting at an airfield only spawns if its side OWNS the airfield
  (`warehouses.airports[id].coalition`); a ship/FARP start needs the base's
  `warehouses.warehouses[unitId]` entry. Missing → no player slot, spectator only,
  no error anywhere. `claimStartAirfields` (logistics.ts) fixes both; it never flips
  an enemy-owned airfield. Air starts are unaffected. A finite EMPTY aircraft stock
  also denies the spawn (that is the logistics feature working).
- The briefing (`DCS.getPlayerBriefing()`) returns nil unless the mission has
  `pictureFileNameB/R/N` + `descriptionNeutralsTask` AND the units carry
  `callsign`/`onboard_num`/`livery_id`/`psi` — bisected live; keep both.
- Ship groups need ~1 km spacing: at 120 m a Moskva's escorts collided and died at t=0.
- To test unattended: `DCS.exe --force_disable_VR --no-launcher <miz>` starts straight
  into the mission; the sim waits on the briefing until FLY is clicked. The display
  is 150 % scaled — use DPI-aware coordinates. Synthetic keys do not reach DCS.

## The live hook
`runtime/dcs/Hooks/dcs-mcp-hook.lua` runs in DCS's GUI environment, which is **Lua 5.1**:
`load(string)` is invalid there (`loadstring` is the 5.1 API), and DCS reports the failure
as a single dcs.log line while the bridge silently never listens. Parsing the hook is not
enough to catch that class of bug — `tests/hook.test.ts` LOADS it under `luae.exe` with the
DCS globals stubbed and drives its callbacks. Keep that test passing.

The hook opens its socket when it LOADS, and services requests from two tick sources:
`onSimulationFrame` (mission only) and `Gui.AddUpdateCallback` (the GUI updater
UserHooks.lua drives the menus with — confirmed present in the hook environment on this
install). So the bridge answers in the menu and the Mission Editor. The GUI updater is not
a documented hook API: keep it defensive — registered only if present, pcall'd, and
dropped after repeated failures rather than risking the user's UI.

### `net.dostring_in('mission', ...)` only works on the simulation thread

**Verified on this install, DCS multithreaded.** Called from the GUI updater it does not
reach the mission scripting state — and it does not fail loudly. The snippet runs somewhere
that has no `coalition`, `timer`, `land` or `coord`, so with a mission demonstrably running
every mission-env command came back:

```
attempt to index global 'coalition' (a nil value)
```

**DCS 2.9.31 moved it again (verified 2026-11-16 with the hook's state probe):** the
scripting globals (`timer`, `coalition`, `env`, `trigger`) are in state **`server`**;
`mission` is now the trigger state (`a_do_script` exists, `timer` is nil). Even on the
simulation thread `mission` fails with `index global 'timer'`. `runIn("mission", …)`
therefore resolves the real state (`server`, then `mission`) per mission and logs it.
Note `getValueResourceByKey` lives in the trigger state, not the scripting state.

`MISSION_ENV_COMMANDS` in the hook lists the affected commands; `service(source)` holds
such a request until an `onSimulationFrame` tick dispatches it. Do not "simplify" that
away. Corroboration: DCS-gRPC never calls `net.dostring_in` at all — it enters the mission
environment through its native DLL.

A paused mission produces no frames, so a held request is answered with that reason after
`SIM_STALL_S` rather than left to time out.

`status` reports `phase` (menu/loading/loaded/running), `simTicking` and `missionEnv`.
**`missionEnv` is derived from simulation frames, never from a dostring probe** — the old
`net.dostring_in("mission", "return 'ok'")` probe returned `"ok"` from the wrong state and
reported a reachable environment for commands that then failed on a nil global.

`tests/fixtures/hook-load.lua` drives both tick sources under `luae.exe` and asserts
`GUI_HELD` / `SIM_ANSWERED` / `GUI_PING_ANSWERED`, so the routing is a tested invariant.

Install with a copy into `Saved Games/DCS/Scripts/Hooks/`; DCS must be restarted to pick it
up. Confirm via `Saved Games/DCS/Logs/dcs.log` — look for `Loaded ...dcs-mcp-hook.lua` with
no adjacent ERROR line.

## Flying Operation Black Dagger (0.1.0 follow-up, 2026-11-20/21) — see docs/development/verification.md

A full combined-arms mission built only through MCP calls and flown found nine server bugs; all are fixed
with tests. The rules they leave behind:
- Install-dependent scans (`payloads.ts`, `mods.ts`) must use `findInstallDirs` (env, then the root DCS
  logged, then defaults). Program Files alone silently drops every non-default install.
- A tool handler must not pass `sessionId` into a function that re-parses its args with a strict schema
  (troop transport rejected every call that way). `tests/troop-transport-server.test.ts` goes through MCP.
- `createFlight` with a targetGroup adds a target leg (helicopters fly it as `RADIO`); its warnings now
  say the flight is unarmed, has no landing, or starts a helicopter too low. Keep those warnings honest.
- `makeTroopTransport` rallies troops at THEIR waypoint, never on the landing point (editor-saved missions:
  20-423 m apart). Boarding is still not verified live.
- `addTrigger` refuses a trigger it cannot compile; `compileTrig` still preserves imported ones untouched.
- Scenery/unit text scans: ED's Supercarrier declares types through a local `support_unit(name, ...)`
  helper that calls `add_surface_unit`. Recognise the shape, never execute it.
- Stock payload Lua under the install is ED's file: read it at call time, never vendor it into this repo
  (same rule as the ME template library).

## Acceptance matrix, client checks, mission guides (2026-11-21/22)

- `docs/testing/live-acceptance/acceptance-matrix.md` is the CURRENT live status (PASS / PARTIAL / OPEN /
  SUPERSEDED, each row citing verification.md). Older result files are historical; update the matrix, not them.
- `scripts/dev/client-install-smoke.mjs` starts the server exactly as each INSTALLED client stores it (Claude
  Desktop config + `.mcpb`, Codex `config.toml`, ChatGPT plugin cache) and runs a 50-call session. It proves the
  launch entry, not the app's UI. After rebuilding (`bundle:build`, `plugin:build`) the installed copies must be
  replaced and the apps restarted: an old copy reports server name `dcs-mcp-server`.
- Model-driven checks: `codex exec --json` and `claude -p --output-format stream-json` with a plain request (no
  tool names) show which tools a real model picks. Both found the guides unprompted and built missions that pass
  `verify-mission.mjs`. Desktop app chats live on vendor servers: watch the server side (session snapshots, output
  folder) and ask the user for the tool list.
- `dcs_tool_catalogue guide=archetypes|checklist|scenario [topic]` serves the mission-production guides through a
  TOOL, because some clients never let the model read a resource. `skills/dcs-mission-production/references/
  mission-archetypes.md` holds 14 recipes (themes only; no channel names, no real order of battle).
- The checklist starts with the mission execution order and assigns every registered tool one primary
  toolset. `guide=checklist topic=<id>` retrieves one set (e.g. `terrain-placement`, `mission-scripting`,
  `voice-comms`) with prerequisites and calling order. Add new tools to the complete toolset inventory;
  `mission-checklist.test.ts` checks coverage and unique assignment, and `catalogue-guide.test.ts` checks
  topic routing. Keep build_mission, server instructions and the production skill aligned with that order.
- `atc.replace=true` (create/configure_flight) removes the flight's own `ATC <group>:` triggers, zones and
  `atc_<group>_*.ogg` voice files, then writes the new script (restored if voicing fails). Without it a second
  script is still refused. Found by a model deleting 12 triggers and 17 files one call at a time.
- Hook `runtime` refuses unless `phase == "running"` (verified live from the menu; it used to hit `env.mission` nil).
- FARP: authored FARPs are DCS airbases (`Airbase.getByName` -> helipad); AI lands on them via linked or plain
  `Land` points. Keep FARPs away from airfields: one 3 km from Kutaisi made AI return landings hover near Kutaisi.
  AI parked by the support group is NOT refuelled (10 min observed). `UH-1H` has no internal gun.
- Bridge replies: `client.ts` searches only the newest chunk for the newline and joins the chunks once. Do not go back to
  appending to a string and searching all of it: that is quadratic, and showed on replies of a few MB (offline benchmark).
