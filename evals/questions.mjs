/**
 * Ten read-only questions that need several tools, each with the calls that answer it.
 * `solve` recomputes the answer, so tests/evals.test.ts notices when data or tools change;
 * scripts/dev/run-evals.mjs gives only `question` to a model and compares its answer.
 * `call(name, args)` returns a tool's structuredContent.
 */
const nearest = (list, from, distance) => list.map((a) => [distance(a, from), a]).sort((a, b) => a[0] - b[0])[0][1];
const airfield = async (call, theatre, query) => (await call("dcs_list_airfields", { theatre, query })).airfields[0];
const flat = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export const questions = [
  { id: "most-helicopter-slots", answer: "Maykop-Khanskaya",
    question: "On the DCS Caucasus map, which airfield has the most parking slots usable by helicopters? Answer with its exact name.",
    solve: async (call) => (await call("dcs_list_airfields", { theatre: "Caucasus" })).airfields.sort((a, b) => b.slots.helicopters - a.slots.helicopters)[0].name },
  { id: "divert-field-uhf", answer: "261",
    question: "On the DCS Caucasus map, which airfield is closest to Kutaisi (not Kutaisi itself), and what is its ATC UHF frequency in MHz? Answer with the frequency only.",
    solve: async (call) => {
      const { airfields } = await call("dcs_list_airfields", { theatre: "Caucasus" });
      const home = airfields.find((a) => a.name === "Kutaisi");
      const divert = nearest(airfields.filter((a) => a !== home), home, flat);
      return String((await call("dcs_airfield_radio", { theatre: "Caucasus", airfield: divert.id })).atcMHz.uhf);
    } },
  { id: "leg-distance", answer: "97",
    question: "How many kilometres is it in a straight line from Batumi to Kutaisi on the DCS Caucasus map grid? Round to the nearest whole kilometre and answer with the number only.",
    solve: async (call) => {
      const [start, end] = [await airfield(call, "Caucasus", "Batumi"), await airfield(call, "Caucasus", "Kutaisi")];
      return String(Math.round((await call("dcs_distance_bearing", { start: { x: start.x, y: start.y }, end: { x: end.x, y: end.y } })).distanceMetres / 1000));
    } },
  { id: "viper-preset", answer: "257",
    question: "In DCS, what frequency in MHz does channel 8 of radio 1 on the F-16C block 50 player jet hold by default? Answer with the number only.",
    solve: async (call) => String((await call("dcs_list_radios", { type: "F-16C_50" })).radios.find((r) => r.radio === 1).defaults["8"]) },
  { id: "sa2-launcher", answer: "S_75M_Volhov x4",
    question: "In the built-in SA-2 site template, which DCS type id is the launcher and how many are there? Answer as '<type id> x<count>'.",
    solve: async (call) => {
      const site = (await call("dcs_list_site_templates", {})).templates.find((t) => t.id === "SA-2");
      const launcher = site.composition.find((c) => /Volhov/.test(c.type));
      return `${launcher.type} x${launcher.count}`;
    } },
  { id: "highest-cloud-floor", answer: "Preset11",
    question: "Which DCS cloud preset between Preset10 and Preset14 inclusive has the highest minimum cloud base? Answer with the preset id.",
    solve: async (call) => (await call("dcs_list_cloud_presets", {})).presets.filter((p) => /^Preset1[0-4]$/.test(p.name)).sort((a, b) => b.minBaseMetres - a.minBaseMetres)[0].name },
  { id: "hornet-on-washington", answer: "4",
    question: "I want F/A-18C Hornets on the George Washington (CVN-73) in DCS. Is the pairing documented as supported, and if so what parking capacity is given? Answer with the capacity number only, or 'no'.",
    solve: async (call) => { const c = await call("dcs_carrier_compatibility", { aircraft: "FA-18C_hornet", ship: "CVN_73" }); return c.status === "supported" ? String(c.parkingCapacity) : "no"; } },
  { id: "scenario-groups", answer: "6",
    question: "Take the shipped interception example scenario ('Northern Watch') and generate it as a mission. How many groups does the generated mission contain? Answer with the number only.",
    solve: async (call) => {
      const specification = JSON.parse((await call("dcs_tool_catalogue", { guide: "scenario", topic: "interception" })).text);
      const { sessionId } = await call("dcs_scenario_generate", { specification });
      return String((await call("dcs_miz_list_groups", { sessionId })).groups.length);
    } },
  { id: "point-to-airfield", answer: "Vaziani",
    question: "Which airfield on the DCS Caucasus map is closest to latitude 41.60 N, longitude 45.05 E? Answer with its exact name.",
    solve: async (call) => {
      const point = await call("dcs_geo_convert", { theatre: "Caucasus", lat: 41.6, lon: 45.05 });
      return nearest((await call("dcs_list_airfields", { theatre: "Caucasus" })).airfields, point, flat).name;
    } },
  { id: "deep-schema", answer: "10000",
    question: "In a scenario specification for dcs_scenario_generate, each force can have a jitterMetres value. What is the largest value the schema allows? Answer with the number only.",
    solve: async (call) => String((await call("dcs_tool_catalogue", { guide: "schema", topic: "dcs_scenario_generate.specification.forces.jitterMetres" })).schema.maximum) },
];
