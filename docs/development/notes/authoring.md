# Authoring: editing, statics, drawings, radios, goals, fuel, scenarios

Contributor notes, moved unchanged from `CLAUDE.md`. "This file" means these notes.

## Editing existing content (0.2.0) — offline-verified, NOT yet ME/flight-verified

- Removal checks trigger references (by id, via `document.triggers`) and refuses unless `force`.
- `removeTrigger` shifts every `trig.*[k>i]` down and recompiles. It REFUSES when a later trigger
  has a predicate with no compiler, or later `custom`/`customStartup`/`events` entries — their
  compiled Lua names its own index and we will not rewrite it from a guess.
- Renames never rewrite Lua; they report where the old name still appears.
- `moveGroup` translates units + group x/y + route point 1; rotates offsets about the lead.
- Waypoint 1 can never be removed (see the `fixUnitsPos` invariant below).

## Reference data, starts, statics

- `countryId` throws on an unknown name (it used to default to USA silently). `ensureCountry`
  refuses a country already on another side and keeps `mission.coalitions.<side>` in step.
- Aircraft `start`: point type/action and `airdromeId` / `linkUnit`+`helipadId` (ship) follow pydcs
  `Mission._flying_group_from_airport` / `flight_group_from_unit`. Parking choice mirrors pydcs's v2 rule
  (width/length/height fit + heli/aeroplane flag), skipping slots already used in the mission.
- New aircraft get `payload.fuel = String(fuelMax)` — string, as the flown e2e mission used.
- Statics follow pydcs `static_group`: one-unit group under `country.static`, `category` and
  `shape_name` from the catalogue, one empty route point.
- Forced-option keys/values: `FORCED_OPTIONS` in `editing.ts`, from pydcs `ForcedOptions`.
- Projection: Krüger 6th order; `tests/editing.test.ts` pins it to pyproj output (1 mm) and real
  airfield coordinates. If DCS moves a theatre origin, regenerate `data/` and re-check.
- SAM templates carry `provenance` (`engaged`/`me-saved`/`loaded`/`catalogue`). Only promote a
  template after it is actually flown; never upgrade provenance on reasoning alone.

Scene building (`src/miz/dressing.ts`): FARP statics follow pydcs `unit.py` (`category="Heliports"`,
`shape_name` FARPS/FARP/invisiblefarp, `heliport_frequency|modulation|callsign_id`); FARP starts link
`linkUnit`/`helipadId` to the pad like pydcs `flight_group_from_unit`. `occupiedParking` treats a
static within half a slot's width as occupying it, in BOTH directions (flights avoid statics,
`populateAirfield` avoids flights). Target grids, FARP support offsets and naval stations are our
conventions — do not describe them as editor-derived. `verify-mission.mjs` checks the trailing
column only for vehicle groups; ship groups may be formations.

To verify in DCS next: a parking/hot/runway/carrier start opening in the ME and spawning on the
ramp; a static of each category; forced options shown in the ME; one `catalogue` SAM (SA-10/SA-11)
engaging under Skynet; a helicopter cold start from a FARP and rearming from its support group;
statics parked by populateAirfield sitting on their slots with no spawn collisions; removing a trigger from an ME-saved mission and flying it.

## Advanced authoring additions (offline only)

- Read docs/reference/authoring.md, capability_gap_analysis.md and verification.md for scope/evidence.
- src/miz/flight.ts: strict role templates and typed tasks; aliases never invent DCS main tasks.
- src/terrain/: explicit sourced grids or structured live bridge. Missing data is unavailable,
  unknown surface is indeterminate. Never add a flat fallback or call geometry authoritative radar.
- src/miz/operations.ts: layout conventions, surface tasking, standard-layer F10 circles.
- src/miz/logistics.ts + sessions.ts: warehouses remain opaque until edited, then snapshot/save
  their raw table. Existing wsType data is preserved; new stock identifiers are refused.
- scripts/data/gen-authoring-data.py reads pinned pydcs 1.0.0 as AST data, no imports/execution.
  Do not hand-edit data/authoring.json; hashes in its metadata identify the source files.
- IADS setup registers in DCSMCP_IADS; telemetry samples it alongside redIADS/blueIADS,
  deduplicating objects. Iterate Skynet collections with ipairs as before.
- validateMission optionally takes raw mission data for payload/parking/reference checks.
  Only known task ids are interpreted: EPLRS.groupId is a network number, not a mission group.
- npm run verify:capabilities produces an offline proof artifact. verify:lua51 uses LUA51
  with mocked DCS APIs, never DCS_LUA and never a DCS-verification claim.
- No new feature's DCS runtime status or existing SAM provenance has been promoted.

## Mission design, scenarios and director (Phases 4–6)

- Read docs/reference/mission_design.md for native contracts and limits; no comparison/site information belongs in repo docs.
- src/scenario/engine.ts independently validates structured specifications. Never silently replace units or invent terrain/loadouts.
- The scenario report/spec are generation snapshots; miz/report.ts recomputes current state after edits.
- Goal definitions need BOTH goals and result tables. Conditions reuse the existing oracle-backed trigger compiler.
- Director phases do not authenticate radio procedures. Missing audio must emit no radio/sound action; use placeholders/subtitles.
- World cues use guarded public world event handlers, with explicit initiator unit matching.
- Outcome arbitration uses public flag/timer APIs with a one-second failure-priority window; no new DCS predicates.
- DCS group activation is group-scoped. Refuse independent-unit activation for multi-unit groups.
- Assets use l10n/DEFAULT/mapResource or KNEEBOARD/<type>/IMAGES. Track deletions and extra archive files through snapshots/save.
- Snapshot resource pruning prevents deleted assets from reappearing. Never execute supplied Lua on the server; syntax parsing is allowed.
- verify:design writes an offline proof mission/report. Optional LUA51 checks use mocks, not DCS_LUA or a DCS-verification claim.
- CSAR pickup, .cmp/cross-mission persistence, full DCS predicate coverage and moving-deck recovery remain explicitly unsupported.

## Drawings, radios, groups, weather, liveries, terrain packs (0.3.0) — offline only

- `src/miz/drawings.ts`: every pydcs drawing primitive (`dcs/drawing/*.py`): Line modes segment/segments/free,
  Polygon modes circle/oval/rect/free/arrow, TextBox, Icon (pydcs `StandardIcon` only — no other icon files are
  known), LineStyle values. Oblong = pydcs `add_oblong` free polygon. Text font is pydcs's
  `DejaVuLGCSansCondensed.ttf`. None of the new shapes has been opened in the ME.
- `src/miz/radios.ts`: `unit.Radio` = deep copy of pydcs `panel_radio`; `group.frequency`/`radioSet` like
  `FlyingGroup.set_frequency`. pydcs has NO band data: never claim a frequency is band-valid.
- `src/miz/groups.ts`: clone refuses parking/ship/FARP starts (slot reuse) and drops `datalinks` (they name the
  source unit ids). `setRoute` always keeps point 1. `assertNamesFree` (authoring.ts) guards every new group,
  unit, static and zone name.
- `src/miz/weather.ts`: cloud presets from pydcs `cloud_presets.py`, `_make_cloud_dict`, `validate_base`.
- `scripts/data/gen-authoring-data.py` now also emits `radioFrequency`, `panelRadio`, `liveryName` and `cloudPresets`;
  source hashes for the old files are unchanged. Regenerate, never hand-edit.
- `src/dcs/liveries.ts`: pydcs `LiveryScanner` paths, description.lua read as TEXT, never throws; no roots
  found = `unknown`, not `not_installed`.
- `src/terrain/packs.ts`: packs are sampled from the live `land` command only (`dcs_terrain_build_pack`);
  nothing else may write one. Offline `dcs_terrain_analyze` with no grid uses packs; outside coverage = null.
- Overlapping packs: height and surface each come from the finest pack that knows them at that point. `status` must describe
  that combined answer, not the packs one by one. Parsed packs are cached per file (size, times, inode; `MAX_CACHED_NODES`),
  so treat what `loadPacks` returns as read-only. A damaged pack is skipped. tests/terrain-tools.test.ts covers all of this.
- Checked in DCS (Persian Gulf coast, 2026-12-30): pack nodes match the game within 0.005 m, with no surface mismatches; the pack
  sampled on 2026-11-17 still matches. Between nodes, a surface borrowed from a 250 m pack called 18 of 80 water points land
  (4 of 80 with the 50 m pack's own surfaces), so do not trust a coarse surface close to a shoreline.
- Same check in Caucasus, Syria and Kola (2026-12-30): 218,166 pack nodes, all within 0.005 m, no surface mismatches. Between nodes
  a 250 m pack was up to 124 m off (Kola), put 9 vehicles by a fjord on water, and called spots level that the game has at
  12-19 degrees (Syria).
- Every terrain answer names the coarsest spacing it rests on (`resolutionMetres`, and `surfaceResolutionMetres` when land/water came
  from another pack) and only the packs that answered. `metadata(provider, needs)` adds `warnings` when that is coarser than what
  the check looks at: call it after sampling, and give a new check its `needs`.
- `dcs_bridge_status` can say `running` while the simulation clock stands still: compare two `runtime` times before judging AI.
- `tests/fixtures/mcp-schema-sha256.json`: after a deliberate schema change run
  `node --import tsx scripts/dev/update-schema-fixture.mjs` and review the +/~/- list it prints.
- To verify in DCS next: each new drawing primitive in the ME/F10; presets showing in a Client cockpit; a cloned
  group and a set_route group opening in the ME; a cloud preset in the ME weather panel; one terrain pack
  built from a running mission and compared against `dcs_check_terrain`.

## Inspect/edit, goals, quad zones, imported templates, payload library (0.4.0) — offline only

- `src/miz/route-edit.ts`: task modify identifies the stored task as a catalogue entry (task id / WrappedAction
  command / Option by numeric id per domain), re-validates through `buildWaypointAction`, and keeps stored fields
  the catalogue does not document. Unidentifiable tasks (ControlledTask etc.) are refused for modify; remove works.
- `src/miz/goals.ts`: a side's k-th goal (goal-index order) is result index k (pydcs goals.py). Remove/modify
  rebuild that side's actions/func in pydcs's exact format and REFUSE if an existing entry is not in that format.
- `src/miz/zones.ts`: quad zones = pydcs TriggerZoneQuadPoint (type 2, absolute `verticies`, radius 0), exactly 4
  vertices, no crossing/zero-area quads.
- `src/miz/site-import.ts`: provenance `imported` (new, weaker than `me-saved`): types, order and exact offsets from a
  user-supplied .miz; relative unit headings are not kept and the result says so. An import can never shadow a
  built-in id. Stored under DCS_MCP_TEMPLATE_DIR / the user data folder. Do not promote an imported template.
- `src/dcs/payloads.ts` + `lua.ts parseLuaDataFile`: UnitPayloads files read as DATA; the only bare identifiers
  allowed are pydcs main-task names (`mainTasks` in data/authoring.json). Never widen that whitelist to execute
  anything. No directories found = `unknown`. Library CLSIDs absent from the pydcs catalogue are warnings.
- ED's manual documents user templates at Saved Games/DCS/MissionEditor/templates.lua but not its format; it is not
  parsed. Radio bands and per-airframe starting fuel remain unsourced.

## Fuel, radio bands, provenance, donors, native fixtures, compatibility (0.5.0) — offline only

- Fuel: `src/miz/fuel.ts`. Maximum = pydcs `fuel_max`; percent is of that maximum (ED manual: INTERNAL FUEL slider is
  % of maximum). `FUEL_NOT_NUMERIC` / `PAYLOAD_LIMIT` in the validator. Never invent per-airframe default fuel.
- Radio bands: `data/radio-bands.json` (`scripts/data/gen-radio-bands.py`, Hoggit "<type> Radios" pages; only A-10C exists).
  A pydcs radio gets a band ONLY when every default channel fits exactly one documented band (A-10C_2 radio 1 does not,
  so it is unmapped). Out-of-band is an error only where a band is known. Validator: RADIO_UNKNOWN,
  RADIO_UNKNOWN_CHANNEL, RADIO_FREQUENCY_INVALID, RADIO_MODULATION_INVALID, RADIO_OUT_OF_BAND.
- Provenance: `src/data/provenance.ts` registers EVERY data/*.json (tests/provenance.test.ts fails on an unregistered
  or unpinned file). pydcs-derived files carry `_sha256` of their inputs and regenerate byte-for-byte (CI job).
  `unitTypes()` must skip every `_`-prefixed metadata key — `_sha256` broke `findUnitType` once.
  real-world-inventory `_revisions` were pinned after generation (`scripts/data/pin-wikipedia-revisions.py`, batched; the
  per-page API trips 429); same-day edits are flagged `mayPostdateGeneration`.
- Warehouse donors: `src/miz/warehouse-donor.ts`. New stock is added ONLY by copying a donor entry with a valid wsType;
  donors come from user-supplied missions and record the file sha256. Never fabricate wsType.
- Native fixtures: `tests/fixtures/native/` (manifest + README) and `tests/native.test.ts`. NONE committed yet: no
  ME-saved mission was available (pydcs sdists ship none). `DCS_NATIVE_MIZ_DIR` runs the suite over a local folder.
- `tests/compat.test.ts`: every theatre (parking start), every aircraft/vehicle/ship/static type, every site template,
  drawing kind and catalogued option; runs `me-open.lua` when LUA51/DCS_LUA is set.
