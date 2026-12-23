# Player defaults, scripted ATC and speech

Contributor notes, moved unchanged from `CLAUDE.md`. "This file" means these notes.

## Player defaults, scripted ATC, flyable types (2026-11-21) — offline only

- Player/Client flights default to 2 aircraft (`dcs_miz_add_aircraft_group` with no `count`, scenario player
  force with no `count`). With skill `Player`, only unit 1 is `Player`; wingmen become `High` — DCS allows one
  Player unit, so a Player 2-ship used to be refused by configure_flight.
- ATC is the `atc` argument of `dcs_miz_create_flight` / `dcs_miz_configure_flight`;
  CoreMods data is part of `dcs_install_report` and `dcs_list_unit_types`.
- `src/miz/atc.ts` `addFlightAtc`: the WHOLE sortie in place of DCS ATC. A `start` trigger sets
  `a_set_ATC_silent_mode` at every airfield it speaks for (departure = route point 1 `airdromeId`, arrival = last
  `Landing` waypoint or `arrival.airfield`). Briefing t=1; F10 items gated by flags (startup -> taxi -> takeoff);
  airborne handoff on `c_unit_altitude_higher_AGL`; AWACS check-in; arrival prompted by two zones round the field
  (`inboundKm`/`finalKm`), gated on an `outbound` flag set by `c_unit_out_zone` so a round trip does not fire at
  takeoff; then inbound -> landing clearance -> clear of runway/taxi to parking. Triggers are commented
  `ATC <group>: ...`; a second script for the same group is refused. Atomic (trig/trigrules/zones/dictionary restored).
  `dcs_scenario_generate` applies it to the player by default when the flight touches an airfield
  (`player.atc: false` opts out). Only oracle-backed predicates. F10 calls, not detection: no predicate for engine
  start, no taxiway/threshold coordinates. Runway defaults to the end facing most nearly into `weather.wind.atGround`
(stored blow-TOWARD, so +180; designator x 10 headings, magvar unknown); calm (<1 m/s) = pydcs's first designator.
`scripts/dev/build-depth-sortie.mjs` builds the live check: player ATC + into-wind runway + FARP helo cold start, `[DEPTH]` log lines. Dialogue is
  fictional. Audio only from caller resource keys — never ship ED's ATC speech files. Unverified: whether silent mode
  also mutes the field for AI traffic; the F10 sequence, sounds, AGL handoff and zone prompts in flight.
- Flyable vs AI-only (`mods.ts` `flyableTypes`/`playerFlyable`): a type is player-flyable only when a DEPLOYED
  Mods/aircraft folder (install or Saved Games) calls `make_flyable` or `MAC_flyable` (FC3) with it — literal or a
  `local X = '...'` passed by name. CoreMods/aircraft defines AI models for modules the user may not own (this install:
  F-15E, AH-64D, Ka-50, ... are CoreMods-only, so AI-only; AV8BNA's Mods folder holds only Sounds). Validator
  `PLAYER_TYPE_NOT_FLYABLE` (warning) for a Player/Client unit of such a type; `dcs_list_unit_types` adds
  `playerFlyable`. No install found = no verdict, never a guess.

## Spoken ATC/briefing, speech providers, airfield support kits (2026-11-21) — offline-tested, not flown

- `src/audio/speech.ts`: ElevenLabs REST (`ELEVENLABS_API_KEY`, voice id from the call or `ELEVENLABS_VOICE_ID`; only the text is
  sent) or Windows System.Speech via PowerShell (text/path passed in env vars, never in the script). Output always goes through
  FFmpeg (`convertAudio`, new `radioEffect` = 300-3400 Hz band + compression). Windows path verified locally (5.3 s OGG); the
  ElevenLabs path has NOT been run here (no key). `dcs_audio_convert` takes `speech` instead of `inputPath`.
- `src/audio/atc-voice.ts` `writeFlightAtc`: dry-runs `addFlightAtc` on a clone to get every line (`AtcResult.lines`), speaks each
  (role voices: briefing/pilot/controller/awacs), embeds OGGs via `addResource`, then writes for real. A provider failure leaves
  the script text-only with a note - never a failed tool call. Used by create/configure_flight and scenario_generate
  (`generateScenario(spec, { deferAtc: true })` keeps the engine sync and deterministic; other callers get text-only ATC).
- The briefing (`composeBriefing`) is built ONLY from the mission file: objective, flight, start time, weather (DCS wind dir is
  blow-TOWARD, so +180 for "from"), departure, route legs computed from waypoints, AWACS, recovery. Missing fields are omitted.
- Silent mode: `a_set_ATC_silent_mode({airdromeId=N}, true)` is the oracle-captured ME form - one action per aerodrome in a
  mission-start trigger with no condition, exactly as the editor's SET ATC SILENT MODE does it.
- `scripts/dev/sweep-base-dressing.ts`: statics/vehicles within 3 km of bundled airfields across ~3000 ME-saved missions,
  with distance to the nearest slot. `AIRFIELD_SUPPORT_KITS` (dressing.ts) takes the most-used types within 120 m of slots;
  offsets behind the tail are OUR convention. `populateAirfield` adds the kit by default (`support`) behind STATIC aircraft only.
  LIVE (2026-11-21, `build-ramp-check-mission.mjs`, since removed, AI only, no pilot): a parked FLIGHT is written with heading 0 and
  DCS turns it to the slot's own direction at spawn (Kutaisi: 2.867 rad); a kit placed 'behind' it from the file heading sat
  11-22 m in FRONT and all four Kutaisi AI jets never moved in 10 min, while Senaki's (kit behind by luck) all took off with
  zero HIT/CRASH. So flight ramp kits were removed: slot orientation is not in the data. Same run: 0 of 58 kit/parked objects
  within 12 m of scenery (hangars/buildings); 39 on concrete (surface 5 = runway/taxiway/apron), 19 on grass at the apron edge. Kit objects never land on a parking slot footprint or within 6 m of another
  object (`kitSpot` tries behind, further back, then sideways; else skipped and counted). Occupancy: corpus median 17% of
  aircraft slots used (p25 10%, p75 29%, p90 38%, 4235 airfield instances); populate defaults to the median and caps at 38%
  (`TYPICAL_OCCUPANCY`/`MAX_OCCUPANCY`) - never fill an airfield. Taxiways/buildings are not in the data. Base SAM/AAA in the corpus
  sits beyond 120 m - use site templates for that. To verify in DCS: kit objects not blocking taxi/spawn on the ramp.

## ATC fallback and short server instructions (2026-11-21)

- Scripted ATC needs a voice. `writeFlightAtc` probes first (`speechAvailable`: ElevenLabs key or Windows voices, plus
  FFmpeg). No voice, or a failure part-way (its embedded files are removed again) -> `exchanges: false`: only the briefing
  (text), no exchanges, nothing silenced, DCS's own ATC and AI AWACS stay. `voice: false` is the caller's explicit
  text-only scripted ATC and is honoured. The sync scenario path (production/acceptance/campaign) writes `exchanges: false`.
- `SERVER_INSTRUCTIONS` (src/guide.ts) is a ~1.9k-character routing table + must-not-miss rules; Claude Code truncated the
  old 11.5k version at ~4k, so every rule after the map-axes line never reached the model. The full text is `FULL_RULES`,
  served first in `dcs://guide/conventions`. `tests/guide.test.ts` holds the instructions <= 3800 chars (measured cut: character 4081): put new detail in
  FULL_RULES, and only a rule a model must never miss in the instructions.
