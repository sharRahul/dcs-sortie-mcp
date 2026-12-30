# Building missions like real ones

Contributor notes, moved unchanged from `CLAUDE.md`. "This file" means these notes.

## Build flow from real missions (2026-12-22) — offline only

- `dcs_miz_next_steps` (`src/miz/next-steps.ts`) is THE build order in code: `STAGES` lists what each stage adds and with
  which tools. `dcs_miz_save_as` repeats its must/usual gaps. A new authoring tool that adds a new kind of content needs a
  step there and a feature in `mission-features.ts`; `tests/next-steps.test.ts` checks every toolset belongs to a stage.
- `data/mission-patterns.json` holds shares only, from `scripts/dev/sweep-mission-build.ts` (about 10 s for 1000 missions).
  Never add names or text from those missions. DCS's paid campaigns under `Mods/campaigns` ship with their triggers
  stripped, so they are excluded: counting them would say "most missions have no logic".
- `must` = unplayable without it (our judgement); `usual`/`common` = share of missions of the same kind. It says what
  is present, never that a mission is good, and the user's wishes always win.
- **Claude Code shows the model only `structuredContent`, never the text beside it** (seen in stream-json logs,
  2026-12-22). Advice, warnings and next steps must be in the data (`notes`, `plan`, `unfinished`).
- In four trial builds the model hardly called `dcs_miz_next_steps` on its own, but always `dcs_miz_new` and
  `dcs_miz_validate`. So `new` returns the plan and `validate`/`save_as` return what is unfinished.

## Known ground, amounts and placement (2026-12-22) — offline only

- `src/dcs/known-ground.ts` + `dcs_find_ground_spots`: positions of vehicles (and "On Road" route points) in missions on
  THIS PC, read once and kept in the user's data folder (`DCS_MCP_GROUND_DIR`). Positions and counts only; never ship or commit
  such a file, the missions belong to other people. A spot means "the editor accepted a vehicle here", never "flat" or "clear".
- Missions this server wrote are skipped: `options` is empty until the editor saves the file (115 of 121 of ours, 0 of 1380
  others), or they embed our telemetry/report. Without this our own guesses would come back as evidence.
- Reading stops after 40 s and carries on in the next call (`filesLeft`), because clients give up on slow tools.
- `dcs_miz_add_ground_group` and `dcs_miz_create_ground_plan` answer with a note on their position, and
  `validate`/`save_as` list unconfirmed groups. "Unconfirmed" is not "wrong": keep the wording honest.
- Amounts in `next-steps.ts` are the middle half (25-75%) of similar missions; `few` = below that. `placement` in
  `data/mission-patterns.json` takes one number per mission, so a mission with 200 groups does not outvote the rest.

## AI behaviour and defended areas (2026-12-22) — offline only

- Option values and per-task presets come from ED's own `MissionEditor/modules/me_action_db.lua` (`optionValues`,
  `autoActions`), checked against ~1500 editor-saved missions with `scripts/dev/sweep-ai-behaviour.ts`. Vehicles and ships:
  weapons free = 0. Hoggit's OPEN_FIRE (2) is the scripting API and appears in none of those missions.
- `createFlight` always applies `applyEditorPreset`. DCS's default reaction to threat is "allow abort mission", so a
  strike flight without it may turn back. `loadout` and `landAt` act only when passed; the MCP tool passes `auto`.
- `a_ai_task` pushes a task from `group.tasks` (`storeTask`). `addTrigger` refuses a number that is not stored: all 3165
  pushes in real missions point at a stored task, and before this nothing here could store one.
- Placing an early-warning radar adds the EWR task, as the editor does (482 of 590 have it).
- `buildDefendedArea` takes amounts from `mission-patterns.json` and accepts a spot only when EVERY unit stands on known
  ground (it tries 12 headings). Too little ground = fewer groups and a note, never a guess. Rings, the dark SAM and the
  reserves' trigger are our conventions; the 50% launchers copy the commonest activation in real missions.
- `aiProblems` feeds `unfinished`: late activation nothing triggers (skipped when the mission runs scripts), unarmed combat
  flights, flights with no route and no task.
- **Known ground is not dry ground.** Measured in DCS on Kola, Caucasus and Syria (2026-12-30): 5 of 1,592 Kola vehicle spots are water
  themselves; around dry ones 0.05% is water at 10 m, 0.2% at 25 m, 0.4% at 50 m, 1.4% at 150 m. Standing closer to the spots did not
  help (29 of 12,759 units wet before, 30 of 13,159 after), so distance is no substitute for surface data. `buildDry` asks the running
  game and builds again around wet places; `groundTester` refuses a point whose pack grid square has a water corner (packs up to
  250 m). With neither, the answer says that water was not checked.
- Built-in SAM sites borrow the editor's battery layout from the installed DCS (`withEditorLayout`); their unit mix is unchanged. Without
  DCS they are still a column. The editor ADDS the chosen heading to each template unit's own heading (`me_map_window.lua`), so
  `headingOffsetsDegrees` of an editor template are its headings as stored, not relative to the first unit (SA-10's faces 270).
  Checked in DCS (2026-12-30): SA-10 places and facings equal the editor's; three sites (built-in at 0 and 210, editor's at 0) each shot
  down two unarmed C-130s at 7,000 m. SA-2, SA-3, SA-6, SA-11, NASAMS, Hawk and Patriot
  did the same with transports at 4,000-6,000 m.
- **Patriot's radar does not turn.** It fired at targets 0 and 45 degrees off its heading, never at 60, 75 or 90; the editor's own battery and the
  old column failed at 90 too. `buildDefendedArea` turns SAM sites towards the attackers, a Patriot to within 30 degrees or not at all.
- **Where a SAM stands decides whether it fires.** The same Hawk with targets from the west, at eight Caucasus places (2026-12-30): silent at all
  three with a vehicle on 5.8 degrees or more; fired at four of five flat ones (up to 1.4), two of those among some 50 buildings. The fifth, silent,
  had 48 buildings within 250 m. Repeating the four open ones gave the same answers. So slope is the stronger sign and buildings a possible one;
  neither is proven, and terrain line of sight did not explain it.
- `liveUnfit` refuses both for every air defence vehicle: over 4 degrees, anything within 50 m, or more than 10 map objects within 300 m.
  Trees are not map objects to DCS. Offline only `outsideTowns` helps (1 km from the centres in the map's towns.lua), and little: sites with more
  than 10 objects within 300 m went from 8 to 7 of 41; with the live check there were none. It costs about a third of the single launchers.
- With `liveUnfit` on, builder-placed Hawks fired at four of five places. The fifth (x=-191075, y=520491) passed every check and stayed silent;
  the cause is unknown. Only Hawk on Caucasus was tested this way.
- `dcs_scan_ground` (`ground-scan.ts`) asks the game once about every known spot and keeps, per spot, the map objects around it and a 5 x 5 grid,
  75 m apart, of open, flat and dry points. Slope comes from heights 25 m apart: on the 75 m grid alone Syria kept 15 of 34 SAM sites the live
  check refuses, for ditches and banks in between. Scanned 2026-12-30: all 12 installed maps, Caucasus (25,199 spots) in 136 s, others in 1-24 s.
- Large areas built without live checks, sites the live check refuses, on the ten maps measured both ways: 113 of 221 SAM sites without the scan, 13 of
  150 with it (Syria 5 of 30, Iraq 3 of 8). The price is ground: air defence groups fell from 905 to 480. Afghanistan and WWII Marianas got none.
- Builder-placed on Caucasus with DCS closed: SA-2, SA-3, SA-6, SA-10, SA-11 and NASAMS fired and shot down both targets at three places each, Patriot at
  two of three; Hawk at 7 of 8. The silent ones (Patriot x=16056, y=423652; Hawk x=-191075, y=520491) are open, flat, faced right and have
  terrain line of sight to the target all the way.
- **Trees silence SAMs** (measured 2026-12-30, one flight each way, the same mission with and without `remove_scenery` mask 1, 2 km around the
  site). Four silent sites fired once the trees were gone: that Patriot and three Hawks, one of them in a town. A silent site still detects the
  aircraft; its tracking radar never locks. 600 m away the same Patriot fires with the trees in place. The Hawk at x=-191075 and its
  copies stayed silent without trees or any map object: that was slope.
- **A radar that cannot level itself never engages** (measured 2026-12-30). The unit's own tilt (`getPosition().y`) reads exactly 0.0 when it has
  levelled; else the tracking radar never switches on, though every radar of the site detects the aircraft. Hawk: radar and command post both
  below 2.0 degrees, 53 of 53 sites agree. Fired / silent at: SA-2 3.0 / 3.3, SA-10 3.8 / 5.1, NASAMS 4.9 / 6.3; SA-3 levels at 2.4 and not at
  3.6 but never fired in that test, flat ground included, so its limit is inferred. SA-6, SA-11 and Patriot do not level and fired at 6 to 7.
  One site per type and slope except Hawk. The limits are in `steepestFor` (templates.ts); the scan keeps a grid per limit.
  Proof on Caucasus after a rescan: of eight Hawk sites placed with DCS closed seven fired; the eighth (x=-82739, y=834559, tilt 0.1) fired once
  its trees were removed. Trees are the only known cause left on ground the scan calls good.
- All 12 maps rescanned with the limits per type, large areas built without live checks: 641 air defence groups (501 with one limit of 4 degrees and
  no fallback); the live check refuses 30 of 186 SAM sites. That count includes the fallback's groups, which stand on poor ground on purpose.
- Single launchers of the fallback on Afghanistan: 20 of 21 fired at helicopters passing at 300 m (Shilka, Osa, one Strela-10); the silent Shilka
  never had one nearer than 2.2 km.
- A mission script that searches terrain in one call freezes DCS at load; 75 SAM sites against 32 immortal aircraft slow it to a crawl.
- Nothing found so far sees trees: not `clearspot`, not `land.isVisible`, and `Disposition.getSimpleZones` in the mission environment gave the same
  counts at firing and silent sites, before and after the trees were removed.
- No open ground at all (Afghanistan, WWII Marianas): `buildDefendedArea` puts up to three groups, one SAM site and launchers, on the best known
  ground by the scan (`poor`: map objects plus unusable grid points) and the notes name them in a WARNING. They do not count when
  `buildAreaWhereItFits` compares places, so a place with proper ground still wins. Areas with too few known positions still get none.
  Flown on Afghanistan 2026-12-30: both SA-6 sites placed this way fired and both targets of each were gone.
- Events are lost when `runtime` is polled every 5 s in a busy mission (`historyGap`): a site then looks silent that fired. Poll every 1.5 s.
- A mission must carry DCS's own map name: "Sinai" was refused as not installed, `SinaiMap` loads. `newMissionTable` resolves the usual names.
- To verify in DCS: a dark SAM waking up, a pushed ROE change, reserves driving, a preset flight pressing its attack.

## The other aircraft (2026-12-22) — offline only

- `buildAirPicture` (`dcs_miz_add_air_picture`) fills friendly and enemy flights up to the usual number for the player's kind of
  mission. Heights, speeds, track lengths: medians from `scripts/dev/sweep-air-picture.ts` (~2,700 missions). Station geometry and
  the intercept zone are our conventions.
- `typesFor`: being offered a type proves nothing when every country is offered it (all playable modules are). Order: really
  operated (Wikipedia list), then offered to some countries only. None left = no flight and a note, never a stand-in.
- `c_random_less` on a `once` trigger is rolled again every second while the other conditions hold, so "50%" always comes up.
  `addReactiveSpawn` rolls it in a start trigger that sets a flag. Do the same for any new chance.
- `parser.ts` reference lists decide what removal refuses and what the validator checks. A new trigger predicate with a group,
  unit, zone or flag goes in them; `tests/trig.test.ts` compares them with the oracle. An AI task names its group in
  `ai_task[1]` / `set_ai_task[1]`, never in `group`.
- `sweep-validator.ts` takes about 10 s now (one process per core). 2,788 missions, zero ERRORs on 2026-12-22.
- To verify in DCS: patrols holding their track, late fighters coming up, attack flights going home.

## One-call missions and learning from the user (2026-12-23) — offline only

- `dcs_miz_build_mission` = `planMission` (`mission-choices.ts`: what is chosen and why) + `buildMission` (`build-mission.ts`: the steps, in the
  order of `next-steps.ts`). Every choice goes into `choices` with a reason; the tool never asks. A new must/usual step in `next-steps.ts` needs a step
  in the builder: `tests/build-mission.test.ts` fails when a build leaves something unfinished.
- It tries up to 8 places and skips thin ones (`ThinArea`, below 60% of the usual forces), then takes the best of those. A failed try closes its session.
- It uses Windows voices only. Never make it use a paid voice service unasked.
- `src/dcs/flown.ts`: who flew what, where and against whom. Recorded flights (`Tracks/*.trk`, which are missions with a track inside) weigh 3, own
  missions 1, DCS's own 0. `readZipEntry` reads one member, because a track can be over 100 MB.
- `src/dcs/learned-airfields.ts`: airfields of maps pydcs lacks (Iraq). Only slots seen in use are known. A name needs ED's beacons, and the numbering is
  trusted only when at least 5 checked airfields all agree. A bundled airfield or an airbase pack always wins.
- `learnInBackground` starts 15 s after connecting in 3 s slices (off: `DCS_MCP_BACKGROUND_LEARNING=false`; tests set it). A first build without it
  may take 40 s.
- Tests that start a server must not read this PC: set `DCS_SAVED_GAMES`, `DCS_INSTALL_DIR` and `DCS_MCP_GROUND_DIR` to an empty folder. That test found
  that a PC without missions got no CAP mission.
- `addRandomEvent` draws one number in a start trigger (`a_set_flag_random`) and gives each outcome its own trigger. `c_unit_altitude_lower_AGL` has one
  oracle record, from a real mission.
- `node scripts/dev/run-evals.mjs --missions` (costs usage) gives a real model the requests in `evals/requests.mjs` and scores the saved file.
- To verify in DCS: one mission of each kind flown to the end (goals reached, landing noticed, raid drawn), the briefing picture, a parking start in Iraq.
- `scripts/dev/compare-with-reference.ts --built <folder> <real missions...>` puts built missions beside real ones of the same kind (10-90% ranges). Run it after
  changing the builder. In range means "as much as real missions have", never "good" or "flown".
- The builder draws its amounts (`vary`), route shape, number of targets and extra events (`extras`) with `options.pick`, so missions differ. Tests pass a fixed or
  seeded `pick`. Parked objects are counted against the kind's usual `statics`; a share of a big airfield's slots gave 230.
- Moving columns start and end on known road points only. Maps with few of those get few or none: do not send them cross-country instead.

## Rebuilding real missions through the tools (2026-12-23) — offline only

- `scripts/dev/replicate-missions.ts` rebuilds editor-saved missions from nothing with ordinary tools (never `dcs_miz_set_value`) and compares every field.
  Run `npm run build` first. It is the measure of what the tools cannot express: run it after changing any authoring tool, read "Refusals", fix the most
  frequent. "Mission content" and "editor bookkeeping" (arrival times, road shapes, failures list, map view) are reported apart. The same fields do not
  mean "flown".
- `data/editor-fields.json` (`scripts/data/gen-editor-fields.ts`, about 10 s) lists every field, task parameter, option type and waypoint pair that at
  least 3 of 3,269 editor-saved missions have. Names, types, counts and formation codes only. A field outside it is refused with the list of known ones.
- `dcs_miz_add_group` (`full-group.ts`) writes one complete group exactly as told; `dcs_miz_set_fields` sets any known editor field. The convention-based
  tools stay the first choice when the user has not given positions. Stores outside the pydcs list are only a warning in `add_group`.
- `wrapTask` writes ControlledTask (`startWhen`/`stopWhen`). A route that loops is `GoToWaypoint` for vehicles and ships, `SwitchWaypoint` for aircraft.
- `withTransmissions` embeds a TransmitMessage sound (`ResKey_advancedFile_`) and subtitle (`DictKey_subtitle_`), and undoes both on refusal.
- `trigger-table.ts` holds 30 conditions and 38 actions as data; each has an oracle record (137 predicates, 41 whole triggers now). Add a row there, not a
  new case. The oracle builder replaces written words with "sample": never put mission text into the fixture.
- Real files say `CJTF Blue`, `CJTF Red`, `UN` (pydcs has longer names) and `GROUND` for ground vehicles in a zone. `EDITOR_COUNTRY_NAMES` holds the names.
- Still refused on purpose: a group attacking itself, a trigger pushing a task that is not stored, fields fewer than 3 missions have.
