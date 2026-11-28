# AI SAM diagnostic — 2026-11-28

Follow-up: [the placement fix was verified in revision 8](results-2026-11-28-sam-fix.md).
The failure below is the preserved revision-3 baseline.

Result: **engagement failure reproduced; cause unresolved**. This is partial
live acceptance, not a successful SAM engagement check.

## Exact mission and method

Production revision 3: `dcs-production-11ad9cbf-d989-46ad-91e6-952197be734f.miz`.
SHA-256: `f4dfdb19f5a5c3aa2beba0b43a8d28757fc375d0cda9273d7049569c851f6d86`.
The hook confirmed this filename after a fresh DCS launch; the briefing FLY
button started the simulation. Revision 2 and its evidence remain intact.

The existing unarmed AI F-16 `SAM-Target` was given a sustained circle orbit at
3,000 m MSL, centred 8 km east of `SAM-Test`. Its landing waypoint was removed
and threat reaction was set to zero. The SA-6 battery, its location and Skynet
configuration were unchanged. Read-only diagnostics sampled radar state,
ammunition, native radar contacts and Skynet state every ten seconds.

## Observed through 200.206 seconds

- The AI flew the orbit near 3,000 m; it remained alive with life 20.
  Twenty logged position samples span horizontal ranges of 4.56–12.93 km
  from the battery radar.
- The EWR detected `SAM-Target-1` at the first five-second sample.
- `SAM-Test` reported the target as a native radar contact from the 35-second
  sample onward. Skynet also reported a contact and an active, non-autonomous
  SA-6 site with ammunition.
- The radar remained on. Each of the three launchers retained three missiles.
  The radar vehicle correctly had no ammunition of its own.
- Firing-observer flag `9103` remained zero. The hook observer recorded takeoff
  events but no shot event, with no event-history gap.
- Four terrain line-of-sight queries from the radar/launcher vicinity to a
  sampled target position returned visible (slant distances about 8.1 km).
  This does not exclude scenery obstruction or establish a firing solution.
- No diagnostic-script error was reported. Revision-bound production capture
  preserved the native observations and log; engagement remains unknown in
  the project's declared manual acceptance criteria.

## Interpretation and next isolation

The failure is not explained by an empty battery, a missing EWR contact or
absence of a native SAM radar contact during this interval. Initialization
and detection do not establish weapon release. There is no separate trigger
that activates this SAM: Skynet controls it, and flag 9103 only records shots.

No root cause is claimed. A useful next controlled comparison is the same
battery/target geometry under native DCS control without Skynet, with explicit
ground ROE and alarm-state requests. A placement comparison can then separate
local scenery effects. Neither comparison has been flown in this record.

Evidence: [sanitised observations](evidence/2026-11-28-sam-diagnostic.json) and
[embedded diagnostic script](evidence/sam-diagnostics-20261128.lua).
