/** Ranked search over the tool catalogue. Plain word matching, so results are predictable and need no index. */

export interface Searchable { name: string; title?: string; description: string; toolset?: string }

const STOP = new Set("a an and any are as at be by can do for from give how i in into is it its make me my need of on or our please so some that the then this to up use want when which with you".split(" "));

/** Words that mean the same thing to someone asking for a tool. The first entry stands for the group. */
const SYNONYMS = [
  ["add", "create", "place", "put", "new", "insert", "make", "build", "generate"],
  ["remove", "delete", "erase", "drop"],
  ["edit", "change", "modify", "update", "adjust", "alter"],
  ["list", "show", "find", "search", "lookup", "browse"],
  ["get", "read", "inspect", "view"],
  ["aircraft", "airplane", "aeroplane", "plane", "jet", "flight"],
  ["helicopter", "helo", "chopper"],
  ["tanker", "refuel", "refuelling", "refueling", "aar"],
  ["vehicle", "tank", "truck", "armour", "armor"],
  ["ground", "land", "army"],
  ["ship", "naval", "navy", "boat", "fleet"],
  ["carrier", "supercarrier", "cvn"],
  ["airfield", "airbase", "airport", "aerodrome", "runway"],
  ["sam", "iads", "skynet"],
  ["spawn", "activate", "activation", "reactive", "reinforcement"],
  ["enemy", "hostile", "opfor", "threat"],
  ["waypoint", "route", "steerpoint", "leg"],
  ["weapon", "loadout", "payload", "store", "pylon", "armament", "munition"],
  ["fuel", "gas"],
  ["radio", "frequency", "channel", "preset"],
  ["voice", "speech", "audio", "sound", "speak", "tts"],
  ["trigger", "event", "condition"],
  ["weather", "wind", "cloud", "fog", "rain", "storm"],
  ["time", "date", "clock"],
  ["save", "export", "write"],
  ["open", "load", "import"],
  ["validate", "check", "verify", "test"],
  ["livery", "skin", "paint"],
  ["drawing", "draw", "marker", "annotation"],
  ["objective", "goal", "score", "victory"],
  ["log", "error", "crash"],
  ["coordinate", "position", "latitude", "longitude", "latlon", "mgrs"],
  ["country", "nation", "faction"],
  ["terrain", "elevation", "slope", "height"],
  ["troop", "infantry", "soldier", "embark"],
  ["farp", "helipad"],
  ["static", "scenery", "object", "building"],
];

function stem(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(ch|sh|ss|x)es$/.test(word)) return word.slice(0, -2);
  return word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

const GROUP = new Map(SYNONYMS.flatMap((group) => group.map((word) => [word, new Set(group)] as const)));
const words = (text: string) => (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).map(stem);

/** How well one query word matches a field: exact, then prefix, then synonym. */
function match(word: string, field: Set<string>): number {
  if (field.has(word)) return 1;
  if (word.length > 3) for (const candidate of field) if (candidate.length > 3 && (candidate.startsWith(word) || word.startsWith(candidate))) return 0.8;
  const group = GROUP.get(word);
  if (group) for (const synonym of group) if (field.has(synonym)) return 0.6;
  return 0;
}

const WEIGHTS = { name: 6, title: 5, purpose: 3, toolset: 2, description: 1 } as const;

/**
 * Tools ranked by how many query words they match, then by where. A word counts most in the
 * name. Rare words outweigh common ones, so 'add tanker' is about tankers and not about adding.
 * Tools ranking below a tenth of the best match are left out.
 */
export function searchTools<T extends Searchable>(tools: T[], query: string): T[] {
  const byName = (a: T, b: T) => a.name.localeCompare(b.name);
  if (!query.trim()) return [...tools].sort(byName);
  const all = [...new Set(words(query))];
  const wanted = all.filter((word) => !STOP.has(word));
  const terms = wanted.length ? wanted : all;
  const rows = tools.map((tool) => {
    const fields = {
      name: new Set(words(tool.name.replace(/^dcs_(miz_)?/, ""))),
      title: new Set(words(tool.title ?? "")),
      toolset: new Set(words(tool.toolset ?? "")),
      purpose: new Set(words(tool.description.split(/\.\s/, 1)[0])), // the first sentence says what the tool is for
      description: new Set(words(tool.description)),
    };
    const hits = terms.map((term) => {
      const best = Object.entries(WEIGHTS).map(([field, weight]) => weight * match(term, fields[field as keyof typeof WEIGHTS]));
      return Math.max(...best);
    });
    return { tool, hits, exact: tool.name === query.trim().toLowerCase() };
  });
  // Capped, or a filler word that happens to appear in one description would beat the word that matters.
  const rarity = terms.map((_, i) => Math.min(3, Math.log(1 + tools.length / (1 + rows.filter((row) => row.hits[i] > 0).length))));
  const ranked = rows
    .map((row) => {
      const covered = row.hits.reduce((sum, hit, i) => sum + (hit > 0 ? rarity[i] : 0), 0);
      const score = row.hits.reduce((sum, hit, i) => sum + hit * rarity[i], 0);
      return { ...row, rank: covered * score };
    })
    .filter((row) => row.rank > 0)
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.rank - a.rank || byName(a.tool, b.tool));
  const best = Math.max(0, ...ranked.map((row) => row.rank));
  return ranked.filter((row) => row.exact || row.rank >= best / 10).map((row) => row.tool);
}
