# SAM placement fix — 2026-11-28

**Fixed in production revision 8:** the relocated SA-6 fired twice and killed
the unarmed AI F-16 with the original, unmodified Skynet configuration.
This verifies this mission's engagement, not every SAM type or placement.

## Controlled comparisons

| Revision | Change | Observed result |
| --- | --- | --- |
| 3 | Original land placement, original IADS, sustained AI orbit near 3,000 m | No shot in 200 seconds; radar contacts and nine missiles present |
| 4 | Only correct active-site ROE to Ground OPEN_FIRE | No shot through 123 seconds |
| 5 | Original placement, native DCS control, explicit RED alarm / OPEN_FIRE | No shot through 120 seconds; intermittent visible contact |
| 6 | Native battery and target geometry shifted together to open airfield | Shots at 35.417 and 42.485 s; hit at 49.171 s, kill at 51.18 s |
| 8 | Same relocated geometry, original Skynet restored | Shots at 35.174 and 42.457 s; hit and kill at 48.919 s |

The ROE hypothesis was not supported as the cause. No server or third-party
framework source changes were made. Revision 7 was an unflown intermediate:
the trigger replacement tool rejected cleanup atomically, so revision 8
explicitly removed both diagnostic overrides from the editor and compiled
startup actions. Revision 8 is the delivered, verified revision.

## What changed

The radar moved from x=-290000, y=687000 to x=-284870, y=683860, preserving
the four-unit battery composition and spacing. All launcher points were checked
in live DCS: the radar point is RUNWAY and the three launcher points are LAND.
The unarmed AI target and its orbit moved by the same offset, preserving their
relative geometry. Its orbit is centred 8 km east of the radar at 3,000 m MSL.

This is an isolated integration-test emplacement, not a recommendation to
place combat SAMs on an operational runway. For a tactical mission choose an
appropriate open site, then repeat the actual engagement check.

The final startup action string is identical to revision 3. MIST, MOOSE,
Skynet and Splash Damage archive bytes are identical too. The ROE probe and
native-control scripts remain archived but have no startup actions and do not
execute. The only loaded diagnostic addition is the read-only observer already
present in revision 3.

The original failure is tied to placement/local visibility: moving the battery
restored firing under both native and IADS control. The precise scenery object
or obstruction at the original site was not identified. A LAND surface and
terrain-only visibility were insufficient evidence that the site could fire.

## Final mission and evidence

- File: `r-0008/dcs-production-4e9b2734-1b21-48a9-b9b5-1da042e759f4.miz`
- SHA-256: `133153631a828bdbd33cbea7cee3d447bb58a1351fecb11ac20751517b6df608`
- Saved-byte offline validation passed with zero errors or warnings.
- Fresh DCS launch confirmed the exact revision filename and production marker.
- Native observer recorded shots, hit and kill without a history gap; flag 9103
  reached 1. Launcher SAM-Test-4 ammunition fell from three to one.
- [Sanitised native snapshots](evidence/2026-11-28-sam-fixed.json)
- [Bounded diagnostic log](evidence/2026-11-28-sam-fixed.txt)

Revision-bound production captures are retained beside the mission. Full scenario
acceptance and qualitative voice/tactics checks remain partial.
