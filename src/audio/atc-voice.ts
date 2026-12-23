/**
 * Scripted ATC with generated voices: dry-run the script on a copy to learn every line,
 * speak each one (ElevenLabs or Windows voices, through FFmpeg), embed the files, then
 * write the script for real with those resource keys. Steps the caller already gave a
 * resource key for are not regenerated. When no voice can be produced (no ElevenLabs key or
 * Windows voices, or no FFmpeg) - up front or part-way - the scripted exchanges are NOT
 * written: the flight keeps DCS's own ATC and only the briefing is added (`exchanges: false`).
 * `voice: false` is the caller's explicit choice of text-only scripted ATC and is honoured.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { z } from 'zod';
import { addFlightAtc, atcSchema, type AtcAudioStep, type AtcResult } from '../miz/atc.js';
import { addResource } from '../miz/resources.js';
import type { LuaTable } from '../miz/lua.js';
import { reportProgress, throwIfCancelled } from '../request.js';
import { speechAvailable, synthesizeSpeech } from './speech.js';

interface Store { mission: LuaTable; dictionary: LuaTable; mapResource: LuaTable; files: Map<string, Buffer> }

function role(step: AtcAudioStep): 'briefing' | 'pilot' | 'awacs' | 'controller' {
  if (step === 'briefing') return 'briefing';
  if (step === 'awacsReply') return 'awacs';
  return /Request$|Call$|CheckIn$|clearOfRunway/.test(step) ? 'pilot' : 'controller';
}

/** Text as it should be spoken: no speaker prefix, no heading line. */
function spoken(step: AtcAudioStep, text: string): string {
  return step === 'briefing' ? text.replace(/^MISSION BRIEFING\n/, 'Mission briefing. ') : text.replace(/^[^:]{1,60}:\s*/, '');
}

export async function writeFlightAtc(s: Store, group: string, input: z.input<typeof atcSchema>): Promise<AtcResult> {
  const spec = atcSchema.parse(input);
  if (spec.voice === false) return addFlightAtc(s.mission, group, spec, s.dictionary);
  const voice = spec.voice;
  if (!spec.exchanges) return addFlightAtc(s.mission, group, spec, s.dictionary);
  const can = await speechAvailable(voice.provider);
  if (!can.ok) return dcsAtc(s, group, spec, `No voice can be produced (${can.reason})`);
  const added: string[] = [];
  const dry = addFlightAtc(structuredClone(s.mission), group, spec, structuredClone(s.dictionary));
  const audio: Partial<Record<AtcAudioStep, string>> = { ...spec.audio };
  const notes: string[] = [];
  const dir = await mkdtemp(path.join(tmpdir(), 'dcs-atc-voice-'));
  const safe = group.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 40) || 'flight';
  // replace: the old script's spoken lines go with it (found live: a model deleted 17 atc_<group>_*.ogg one call
  // at a time before a voiced replace could embed new ones). Restored if anything below fails.
  const dropped: [string, string, Buffer | undefined][] = [];
  if (spec.replace) for (const [key, f] of Object.entries(s.mapResource)) {
    if (!String(f).startsWith(`atc_${safe}_`)) continue;
    dropped.push([key, String(f), s.files.get(String(f))]); delete s.mapResource[key]; s.files.delete(String(f));
  }
  const restore = () => { for (const [key, f, b] of dropped) { s.mapResource[key] = f; if (b) s.files.set(f, b); } };
  let provider = '';
  try {
    const lines = (Object.entries(dry.lines) as [AtcAudioStep, string][]).filter(([step]) => !audio[step]);
    const fileOf = (step: AtcAudioStep) => `atc_${safe}_${step}.ogg`, queue = [...lines];
    let done = 0, failed = false;
    const speak = async () => {
      for (let next = queue.shift(); next && !failed; next = queue.shift()) {
        const [step, text] = next, r = role(step);
        try {
          throwIfCancelled();
          const made = await synthesizeSpeech({ text: spoken(step, text), provider: voice.provider, ...(voice[r] ? { voice: voice[r] } : {}) }, path.join(dir, fileOf(step)),
            { radioEffect: voice.radioEffect && r !== 'briefing' });
          provider = made.provider;
          await reportProgress(++done, lines.length, `Spoke line ${done} of ${lines.length} for ${group}`);
        } catch (e) { failed = true; throw e; }
      }
    };
    // Windows voices run on this PC; ElevenLabs limits how many requests an account may have open, so those go one by one.
    const ended = await Promise.allSettled(Array.from({ length: can.provider === 'windows' ? 4 : 1 }, speak));
    const broken = ended.find((one) => one.status === 'rejected');
    if (broken) throw broken.reason;
    for (const [step] of lines) {
      const file = fileOf(step), res = addResource(s, file, await readFile(path.join(dir, file)));
      if (!res.reused) added.push(res.key);
      audio[step] = res.key;
    }
  } catch (e) {
    for (const key of added) { const f = String(s.mapResource[key]); delete s.mapResource[key]; s.files.delete(f); }
    restore();
    throwIfCancelled();
    return dcsAtc(s, group, spec, `Voice generation failed (${(e as Error).message})`);
  } finally { await rm(dir, { recursive: true, force: true }); }
  const result = addFlightAtc(s.mission, group, { ...spec, audio }, s.dictionary);
  if (provider) notes.push(`Spoken lines generated with ${provider === 'elevenlabs' ? 'ElevenLabs' : 'Windows installed voices'} and embedded as OGG.`);
  result.notes.unshift(...notes);
  return result;
}

function dcsAtc(s: Store, group: string, spec: z.output<typeof atcSchema>, why: string): AtcResult {
  const r = addFlightAtc(s.mission, group, { ...spec, exchanges: false }, s.dictionary);
  r.notes.unshift(`${why}: kept DCS's own ATC for '${group}' and wrote the briefing as text only.`);
  return r;
}
