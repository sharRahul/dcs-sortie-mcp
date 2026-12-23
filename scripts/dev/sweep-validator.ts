/**
 * Validate every Mission-Editor-saved mission you point this at.
 *
 * An ERROR means DCS or the editor cannot handle the file, so an error on a
 * mission that DCS ships or that someone has flown is OUR bug, not theirs. Run
 * this before changing ANY severity in the validator, and keep the error list
 * empty:
 *
 *   node --import tsx scripts/dev/sweep-validator.ts "<missions folder>" ["<more>" ...]
 *
 * Folders this project writes into are skipped, so the corpus stays independent.
 */
import { fork } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readMizArchive } from '../../src/miz/archive.js';
import { parseLuaAssignment } from '../../src/miz/lua.js';
import { parseMission } from '../../src/miz/parser.js';
import { validateMission } from '../../src/miz/validator.js';
import { enableLearnedTypes } from '../../src/dcs/mission-learned.js';

interface Part { ok: number; errors: string[]; warnings: Record<string, number>; offenders: string[] }

async function check(files: string[]): Promise<Part> {
  // Learned types count as known here too, or every mod airframe reads as a typo.
  enableLearnedTypes();
  const part: Part = { ok: 0, errors: [], warnings: {}, offenders: [] };
  for (const file of files) {
    let report;
    try {
      const archive = await readMizArchive(file);
      report = validateMission(parseMission(archive), parseLuaAssignment(archive.entries.get('mission')!, 'mission'));
    } catch { continue; }
    part.ok++;
    for (const { code } of report.warnings) part.warnings[code] = (part.warnings[code] ?? 0) + 1;
    if (!report.errors.length) continue;
    part.errors.push(...report.errors.map((e) => e.code));
    part.offenders.push(`${basename(file)}: ${report.errors.slice(0, 3).map((e) => `${e.code} ${e.message}`).join(' | ')}`);
  }
  return part;
}

if (process.send) {
  process.on('message', async (files: string[]) => { const part = await check(files); process.send!(part, () => process.exit(0)); });
} else {
  const files: string[] = [];
  const walkDir = (d: string) => {
    try {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) { if (!/vs code|opencode/i.test(e.name)) walkDir(p); }
        else if (e.name.toLowerCase().endsWith('.miz')) files.push(p);
      }
    } catch { /* unreadable */ }
  };
  process.argv.slice(2).forEach(walkDir);
  const workers = Math.max(1, availableParallelism() - 2);
  const parts = await Promise.all(Array.from({ length: workers }, (_, worker) => new Promise<Part>((resolve, reject) => {
    const child = fork(fileURLToPath(import.meta.url), { execArgv: process.execArgv });
    let done = false;
    child.on('message', (part) => { done = true; resolve(part as Part); });
    child.on('error', reject);
    // A part that dies must not read as "no errors found".
    child.on('exit', (code) => { if (!done) reject(new Error(`A worker stopped early (exit ${code})`)); });
    child.send(files.filter((_, i) => i % workers === worker));
  })));
  const ok = parts.reduce((n, part) => n + part.ok, 0);
  const show = (codes: Map<string, number>) => [...codes].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' ') || '(none)';
  const errors = new Map<string, number>(), warnings = new Map<string, number>();
  for (const part of parts) {
    for (const code of part.errors) errors.set(code, (errors.get(code) ?? 0) + 1);
    for (const [code, n] of Object.entries(part.warnings)) warnings.set(code, (warnings.get(code) ?? 0) + n);
  }
  console.log(`missions=${files.length} validated=${ok} unreadable=${files.length - ok}`);
  console.log(`ERRORS: ${show(errors)}`);
  parts.flatMap((part) => part.offenders).slice(0, 10).forEach((o) => console.log('  !', o));
  console.log(`WARNINGS: ${show(warnings)}`);
}
