# What real missions taught this server

Served as `dcs_tool_catalogue guide=real-missions` (add `topic=<words>` for one section). Facts here were read from about
3,000 missions saved by the Mission Editor and from rebuilding some of them with these tools. They say how missions are
written, not that a mission is good, and not that anything was flown. What the user asks for always comes first.

### Learn from a mission before building something like it

1. `dcs_miz_explain path=<a .miz on this PC>` gives an overview of its parts. Real missions are in the user's
   `Saved Games/DCS/Missions` folder and in the DCS install under `Mods/aircraft`, `Mods/campaigns` and `Mods/terrains`.
2. Ask for one part: `part=groups name=<text>` for a SAM site or patrol, `part=triggers` for its logic, `part=setup` for
   weather, briefing and options. Each step is a complete call for a tool of this server.
3. Take over the structure: which units together, spacing, tasks, options, trigger chains. Use your own names, positions and
   texts. The mission belongs to its author: do not copy it whole into something the user will publish.

Missions in DCS's paid campaigns come without their triggers, so they teach forces and routes, never logic.

### Check the tools against a real mission

`dcs_miz_rebuild path=<.miz>` builds a copy from nothing, saves it in the MCP mission folder and lists every refused call and
every different field. Expect 99% or more. A refusal means one of: the original holds something broken (a waypoint without a
type, a group attacking itself), a mod this PC lacks, or a gap in this server. Tell the user about a gap with the exact
refusal, so it can be fixed in the server; do not work around it with `dcs_miz_set_value` and call it done.

### The loop for a new mission

1. `dcs_miz_build_mission` with only what the user said. It chooses the rest from real missions and says why.
2. `dcs_miz_next_steps` names what missions of that kind usually have and this one lacks.
3. For anything special, explain a real mission that has it and follow its calls.
4. `dcs_miz_validate`, then `dcs_miz_save_as`. Every mission goes to the MCP mission folder; use the returned path.
5. Say what was not tried in DCS. Only a flight shows that a mission works.

### Player flight and other aircraft

- The player's flight has a briefing, a route with a landing and a loadout for the task.
- Attack flights mostly peak at 2,000-5,500 m in fast jets and 1,500-4,000 m in slow ones; fighter sweeps at 5,000-9,000 m.
- Real missions are not empty sky: AWACS, tankers, friendly patrols and enemy fighters (`dcs_miz_add_air_picture`).
- An AI attack flight needs "reaction to threat" set, or it may turn back. `dcs_miz_create_flight` sets what the editor sets.
- AWACS needs its task, an orbit and a frequency.

### Ground forces

- One group is one purpose. A SAM site is one group holding radar, launchers and support vehicles together, spread out, each
  with its own heading. A line of identical vehicles is what generated missions look like.
- Vehicles stand where the editor accepted one (`dcs_find_ground_spots`), and columns move on roads.
- Real missions keep many groups late-activated and wake them with zones, losses or flags. `a_activate_group` is the most
  used action of all.

### Triggers that really work

- A chance rolled inside a `once` trigger is rolled again every second, so 50% always comes true. Roll it once in a `start`
  trigger that sets a flag. `dcs_miz_add_random_event` and `dcs_miz_add_reactive_spawn` do this.
- "Activate group" has no delay. Set a flag, then use time since flag in a second trigger.
- An AI task push names a task stored in the group. Store it first (`dcs_miz_set_ai_behaviour`).
- OR between conditions splits the list into groups: A and B or C and D.
- Scripts that depend on each other load in one start trigger, in order. Separate start triggers have no order.

### Goals and scores

- The score is the sum of the goals reached. In a campaign more than 50 moves on, 50 repeats and less than 50 goes back.
- A goal without conditions exists in real missions, but DCS never awards it by itself. Give each goal a condition.

### Objects and names

- Some objects exist only in newer DCS versions or in mods. If a type is unknown, `dcs_learn_mission_types` reads it from
  a mission that has it. Knowing the name does not mean it will appear: the mod must be installed.
- Statics, drawings and zones may be very large: real zones reach 575 km across a map.
- The country names in files are `CJTF Blue`, `CJTF Red` and `UN`.
- Sounds and pictures must be inside the mission. Give full paths; `<mission>.miz::<file>` takes one from another mission.
