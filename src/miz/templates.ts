/**
 * SAM / air-defence site templates: the unit mix that makes a site work.
 *
 * A site is ONE group of mixed types — search radar, track radar, launchers,
 * sometimes a command post. Get the mix wrong and the site registers with
 * Skynet and never fires, which looks like broken AI rather than a bad group.
 *
 * Every template states where its composition comes from, because those are
 * different strengths of evidence:
 *   - "engaged":   built exactly this way and fought (and was destroyed) in a live
 *                  DCS sortie.
 *   - "me-saved":  copied from a Mission-Editor-saved mission, and also loaded in a
 *                  flown mission where Skynet registered it.
 *   - "loaded":    in a flown mission and registered with Skynet, but never engaged.
 *   - "catalogue": every type id exists in the DCS unit catalogue and the mix is
 *                  a software composition, but this exact group has not
 *                  yet been flown or opened in the Mission Editor by this project.
 *                  Such a template may still cite in `source` the mission its mix and
 *                  per-unit offsets were copied from (e.g. a third-party ME-saved test
 *                  mission). That is where the layout comes from; it is NOT evidence
 *                  that this project flew it.
 *   - "imported":  copied (types, order and exact per-unit offsets) from a mission the
 *                  user supplied via dcs_import_site_template; this project has not flown
 *                  it, and cannot prove the file was saved by the Mission Editor.
 *
 * Layout is reported separately from execution. A built-in without its own layout
 * takes the Mission Editor's for the same system from the installed DCS
 * (withEditorLayout); only without DCS is it a generic column. Editor/imported layouts carry exact offsets and individual headings.
 * Neither successful engagement nor an editor layout establishes historical fidelity.
 */
import type { UnitComposition } from "./authoring.js";
import { loadImportedTemplates } from "./site-import.js";
import { meSiteTemplates } from "../dcs/me-templates.js";

export type TemplateProvenance = "engaged" | "me-saved" | "loaded" | "catalogue" | "imported";

export interface SiteTemplate {
  id: string;
  description: string;
  provenance: TemplateProvenance;
  composition: UnitComposition[];
  spacingMetres: number;
  /** Skynet classifies sites by group-name prefix; this is the conventional one. */
  skynetRole: "sam" | "ewr" | "none" | "unknown";
  siteCategory?: "sam" | "radar" | "gun" | "searchlight" | "artillery" | "other" | "unknown";
  geometry?: { kind: "generic-column" | "editor-authored" | "mission-copied" | "imported"; individualHeadings: boolean; source?: SiteTemplate["source"] };
  execution?: { status: "engaged" | "loaded" | "unverified"; skynetCompatibility: "observed" | "unknown" };
  historicalCompleteness?: "unknown";
  /** Exact per-unit offsets from the lead (metres along / right of its heading), when the layout was copied from a mission. */
  offsets?: { forward: number; right: number }[];
  /**
   * Each unit's own facing, in degrees RELATIVE to the group heading.
   *
   * A real site is not a formation of identically-aligned vehicles: the Mission
   * Editor's own SA-2 template points each of its six launchers outward along a
   * different bearing. Absent, every unit takes the group heading.
   */
  headingOffsetsDegrees?: number[];
  /** Where the layout was copied from, for imported templates and for built-ins copied from a mission. */
  source?: { file: string; sha256: string; group: string; theatre: string; importedAt: string };
}

export const SITE_TEMPLATES: SiteTemplate[] = [
  {
    id: "SA-2",
    description: "S-75 Dvina: P-19 search radar, Fan Song track radar, 4 launchers.",
    provenance: "engaged",
    composition: [
      { type: "p-19 s-125 sr", count: 1 },
      { type: "SNR_75V", count: 1 },
      { type: "S_75M_Volhov", count: 4 },
    ],
    spacingMetres: 90,
    skynetRole: "sam",
  },
  {
    id: "SA-6",
    description: "2K12 Kub: Straight Flush search/track radar and 3 TELs.",
    provenance: "me-saved",
    composition: [
      { type: "Kub 1S91 str", count: 1 },
      { type: "Kub 2P25 ln", count: 3 },
    ],
    spacingMetres: 70,
    skynetRole: "sam",
  },
  {
    id: "SA-8",
    description: "9K33 Osa: self-contained TELARs (radar on each vehicle), pair.",
    provenance: "loaded",
    composition: [{ type: "Osa 9A33 ln", count: 2 }],
    spacingMetres: 50,
    skynetRole: "sam",
  },
  {
    id: "SA-3",
    description: "S-125 Neva: P-19 search radar, Low Blow track radar, 4 launchers.",
    provenance: "catalogue",
    composition: [
      { type: "p-19 s-125 sr", count: 1 },
      { type: "snr s-125 tr", count: 1 },
      { type: "5p73 s-125 ln", count: 4 },
    ],
    spacingMetres: 80,
    skynetRole: "sam",
  },
  {
    id: "SA-10",
    description: "S-300PS: Clam Shell + Big Bird search radars, Flap Lid track radar, command post, 4 TELs.",
    provenance: "catalogue",
    composition: [
      { type: "S-300PS 54K6 cp", count: 1 },
      { type: "S-300PS 40B6MD sr", count: 1 },
      { type: "S-300PS 64H6E sr", count: 1 },
      { type: "S-300PS 40B6M tr", count: 1 },
      { type: "S-300PS 5P85C ln", count: 2 },
      { type: "S-300PS 5P85D ln", count: 2 },
    ],
    spacingMetres: 120,
    skynetRole: "sam",
  },
  {
    id: "SA-11",
    description: "9K37 Buk: Snow Drift search radar, command post, 4 Fire Dome TELARs.",
    provenance: "catalogue",
    composition: [
      { type: "SA-11 Buk SR 9S18M1", count: 1 },
      { type: "SA-11 Buk CC 9S470M1", count: 1 },
      { type: "SA-11 Buk LN 9A310M1", count: 4 },
    ],
    spacingMetres: 100,
    skynetRole: "sam",
  },
  {
    id: "SA-15",
    description: "Tor M1: self-contained TELARs, pair.",
    provenance: "catalogue",
    composition: [{ type: "Tor 9A331", count: 2 }],
    spacingMetres: 60,
    skynetRole: "sam",
  },
  {
    id: "Hawk",
    description: "MIM-23 Hawk: search radar, CWAR, track radar, platoon command post, 3 launchers.",
    provenance: "catalogue",
    composition: [
      { type: "Hawk pcp", count: 1 },
      { type: "Hawk sr", count: 1 },
      { type: "Hawk cwar", count: 1 },
      { type: "Hawk tr", count: 1 },
      { type: "Hawk ln", count: 3 },
    ],
    spacingMetres: 80,
    skynetRole: "sam",
  },
  {
    id: "Patriot",
    description: "MIM-104 Patriot: radar, ECS, command post, power plant, relay, 4 launchers. Its radar only looks forward: set heading towards the threat.",
    provenance: "catalogue",
    composition: [
      { type: "Patriot cp", count: 1 },
      { type: "Patriot str", count: 1 },
      { type: "Patriot ECS", count: 1 },
      { type: "Patriot EPP", count: 1 },
      { type: "Patriot AMG", count: 1 },
      { type: "Patriot ln", count: 4 },
    ],
    spacingMetres: 100,
    skynetRole: "sam",
  },
  {
    id: "NASAMS",
    description: "NASAMS: MPQ-64 radar, command post, 3 AIM-120C launchers.",
    provenance: "catalogue",
    composition: [
      { type: "NASAMS_Command_Post", count: 1 },
      { type: "NASAMS_Radar_MPQ64F1", count: 1 },
      { type: "NASAMS_LN_C", count: 3 },
    ],
    spacingMetres: 80,
    skynetRole: "sam",
  },
  {
    id: "SA-5",
    description:
      "S-200 Angara/Vega: P-14 'Tall King' search radar (RLS_19J6), 5N62V 'Square Pair' track radar and an S-200 launcher. " +
      "Mix and per-unit offsets copied from the SAM-SA-5 group of Skynet-IADS 3.3.0's own unit-test mission (Mission-Editor-saved by " +
      "its authors, not flown by this project). One launcher, as in that mission: pass composition to add more.",
    provenance: "catalogue",
    composition: [
      { type: "RLS_19J6", count: 1 },
      { type: "RPC_5N62V", count: 1 },
      { type: "S-200_Launcher", count: 1 },
    ],
    // Straight line behind the search radar, exactly as the source mission has it.
    offsets: [
      { forward: 0, right: 0 },
      { forward: -40, right: 0 },
      { forward: -80, right: 0 },
    ],
    spacingMetres: 40,
    skynetRole: "sam",
    source: {
      file: "skynet-unit-tests.miz",
      sha256: "eeed90b3c43a1bda5faf4b9f220f137c07c36e245560372473f16f1ae18b2731",
      group: "SAM-SA-5",
      theatre: "PersianGulf",
      importedAt: "2026-11-17",
    },
  },
  {
    id: "Rapier",
    description:
      "Rapier FSA: Blindfire tracking radar, launcher and optical tracker unit. Mix and per-unit offsets copied from the " +
      "BLUE-SAM-RAPIER group of Skynet-IADS 3.3.0's own unit-test mission (Mission-Editor-saved by its authors, not flown by " +
      "this project). Skynet needs the Blindfire radar in the group for the site to engage.",
    provenance: "catalogue",
    composition: [
      { type: "rapier_fsa_blindfire_radar", count: 1 },
      { type: "rapier_fsa_launcher", count: 1 },
      { type: "rapier_fsa_optical_tracker_unit", count: 1 },
    ],
    // The source layout spreads to the lead's right rather than behind it.
    offsets: [
      { forward: 0, right: 0 },
      { forward: 0, right: -36 },
      { forward: 1.9, right: -80.8 },
    ],
    spacingMetres: 36,
    skynetRole: "sam",
    source: {
      file: "skynet-unit-tests.miz",
      sha256: "eeed90b3c43a1bda5faf4b9f220f137c07c36e245560372473f16f1ae18b2731",
      group: "BLUE-SAM-RAPIER",
      theatre: "PersianGulf",
      importedAt: "2026-11-17",
    },
  },
  {
    id: "EWR-55G6",
    description: "55G6 early-warning radar (Skynet matches EW radars by UNIT name prefix).",
    provenance: "loaded",
    composition: [{ type: "55G6 EWR", count: 1 }],
    spacingMetres: 20,
    skynetRole: "ewr",
  },
  {
    id: "EWR-1L13",
    description: "1L13 early-warning radar (Skynet matches EW radars by UNIT name prefix).",
    provenance: "loaded",
    composition: [{ type: "1L13 EWR", count: 1 }],
    spacingMetres: 20,
    skynetRole: "ewr",
  },
];

/**
 * Patriot's radar does not turn: in DCS (2026-12-30) neither this site nor the editor's own battery fired at aircraft coming from
 * 90 degrees to the side, and both directions tried from the front were shot down at 41 km.
 */
export const looksOnlyForward = (composition: UnitComposition[]) => composition.some(({ type }) => type === "Patriot str");

/** The slopes, in degrees, that ground is sorted by for air defence; the third is the usual limit. */
export const SLOPES = [1.9, 3, 4, 7] as const;
/**
 * The steepest ground a vehicle of an air defence site works on. A radar that cannot level itself never engages, though the site
 * still sees aircraft. Measured in DCS 2026-12-30: the Hawk's radar and command post level below 2 degrees (53 of 53 sites agree),
 * the SA-2's radar at 3.0 and not at 3.3, the SA-3's at 2.4 and not at 3.6; SA-10 and NASAMS fired at 4 and not at 5 to 6; SA-6,
 * SA-11 and Patriot fired at 6 to 7. Types not measured keep the usual limit.
 */
export function steepestFor(type: string): number {
  if (type === "Hawk tr" || type === "Hawk pcp") return SLOPES[0];
  if (type === "SNR_75V" || type === "snr s-125 tr") return SLOPES[1];
  return /^(Kub |SA-11 Buk |Patriot )/.test(type) ? SLOPES[3] : SLOPES[2];
}

const LAUNCHER = /_LN|\bln\b|launcher|Volhov/i;
const expand = (t: SiteTemplate) => t.composition.flatMap(({ type, count }) => Array<string>(count).fill(type));

/**
 * The same units, standing as in the editor's own battery of that system instead of in a single file.
 *
 * Every unit takes a place where the editor has that type; a launcher may take that of another launcher (NASAMS mixes two
 * kinds). Where the editor has more places than needed, they are chosen evenly around the site.
 */
export function withEditorLayout(t: SiteTemplate, editor: SiteTemplate[]): SiteTemplate {
  const types = expand(t), kinds = [...new Set(types)];
  if (t.offsets || t.skynetRole !== "sam" || kinds.length < 2) return t;
  // The plain battery before its country variants, which have longer names.
  for (const battery of editor.filter((e) => e.siteCategory === "sam" && e.offsets).sort((a, b) => a.id.length - b.id.length)) {
    const places = expand(battery).map((type, i) => ({ type, ...battery.offsets![i], heading: battery.headingOffsetsDegrees?.[i] ?? 0 }));
    const taken = new Map<string, typeof places>();
    for (const kind of kinds) {
      const wanted = types.filter((type) => type === kind).length, free = places.filter((p) => ![...taken.values()].flat().includes(p));
      const same = free.filter((p) => p.type === kind);
      const usable = (same.length < wanted && LAUNCHER.test(kind) ? free.filter((p) => LAUNCHER.test(p.type)) : same)
        .sort((a, b) => Math.atan2(a.right, a.forward) - Math.atan2(b.right, b.forward));
      if (usable.length < wanted) break;
      taken.set(kind, Array.from({ length: wanted }, (_, i) => usable[Math.floor((i * usable.length) / wanted)]));
    }
    if (taken.size < kinds.length) continue;
    const stand = types.map((type) => taken.get(type)!.shift()!), lead = stand[0];
    return {
      ...t,
      offsets: stand.map((p) => ({ forward: p.forward - lead.forward, right: p.right - lead.right })),
      headingOffsetsDegrees: stand.map((p) => p.heading),
      geometry: { kind: "editor-authored", individualHeadings: true },
      source: battery.source,
    };
  }
  return t;
}

/** The built-in templates as they are placed on this PC. */
export function builtInSites(editor = meSiteTemplates()): SiteTemplate[] {
  return SITE_TEMPLATES.map((t) => withEditorLayout(t, editor));
}

/**
 * Built-in templates, then the Mission Editor's own template library from the
 * installed DCS, then the user's imported ones.
 *
 * Nothing can shadow a built-in id, and the editor's library is read from the
 * install at call time — on a machine with no DCS it simply contributes nothing,
 * which is why built-ins only borrow its layout and never need it.
 */
export function allSiteTemplates(): SiteTemplate[] {
  const taken = new Set(SITE_TEMPLATES.map((t) => t.id.toLowerCase()));
  const library = meSiteTemplates(), editor = library.filter((t) => !taken.has(t.id.toLowerCase()));
  for (const t of editor) taken.add(t.id.toLowerCase());
  return [...builtInSites(library), ...editor, ...loadImportedTemplates().filter((t) => !taken.has(t.id.toLowerCase()))].map(templateMetadata);
}

export function findSiteTemplate(id: string): SiteTemplate {
  const key = id.toLowerCase().replace(/[\s_]/g, "-");
  const all = allSiteTemplates();
  const hit = all.find((t) => t.id.toLowerCase().replace(/[\s_]/g, "-") === key);
  if (!hit) {
    throw new Error(`Unknown site template '${id}'. Available: ${all.map((t) => t.id).join(", ")}.`);
  }
  return hit;
}

/** Report layout evidence independently of execution. */
export function templateMetadata(t: SiteTemplate): SiteTemplate {
  const observed = ['engaged','loaded'].includes(t.provenance) || ['SA-6'].includes(t.id);
  return { ...t, siteCategory: t.siteCategory ?? (t.skynetRole === 'sam' ? 'sam' : t.skynetRole === 'ewr' ? 'radar' : 'unknown'),
    geometry: t.geometry ? { ...t.geometry, source: t.source } : { kind: !t.offsets ? 'generic-column' : t.provenance === 'imported' ? 'imported' : 'mission-copied', individualHeadings: !!t.headingOffsetsDegrees, source: t.source },
    execution: t.execution ?? { status: t.provenance === 'engaged' ? 'engaged' : observed ? 'loaded' : 'unverified', skynetCompatibility: observed ? 'observed' : 'unknown' },
    historicalCompleteness: 'unknown' };
}
