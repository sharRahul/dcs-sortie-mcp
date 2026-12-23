/**
 * Requests for a whole mission, in the words a player would use. scripts/dev/run-evals.mjs --missions
 * gives each to a model and scores the saved file: `expect` is what the user said, nothing else.
 */
export const requests = [
  { id: "anything", request: "Make me a DCS mission.", expect: {} },
  { id: "strike-hornet", request: "I want a strike mission in the Hornet on the Persian Gulf map.", expect: { map: "PersianGulf", aircraft: "FA-18C_hornet", side: "blue" } },
  { id: "apache-cas", request: "Build a close air support mission for the Apache in Syria, cold start.", expect: { map: "Syria", aircraft: "AH-64D_BLK_II", start: "TakeOffParking" } },
  { id: "sead-evening", request: "SEAD mission in the F-16, Caucasus, early evening, bad weather.", expect: { map: "Caucasus", aircraft: "F-16C_50" } },
  { id: "two-players", request: "A friend and I want to fly fighters together over the Caucasus. Make us a mission.", expect: { map: "Caucasus", players: 2 } },
  { id: "russian-side", request: "Give me a quick air patrol mission from the Russian side in the MiG-29S, Caucasus.", expect: { map: "Caucasus", aircraft: "MiG-29S", side: "red" } },
];
