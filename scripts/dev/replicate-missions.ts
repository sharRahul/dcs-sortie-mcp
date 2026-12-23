/**
 * How closely can the tools rebuild a real mission? Reads missions saved by the Mission Editor, builds each one again
 * from nothing through ordinary MCP calls (never dcs_miz_set_value), and compares the two files field by field.
 *
 *   npm run build
 *   node --import tsx scripts/dev/replicate-missions.ts [--sample 60] [--skip 0] [--keep] "<folder>" ["<more>" ...]
 *
 * --sample takes that many missions from each folder, spread evenly; one .miz may be given instead of a folder.
 * --skip starts each folder that many files later: use another number each time to test other missions.
 * Prints numbers, field names and refusals only. The originals are only read. The copies are written to the
 * MCP mission folder and deleted after comparing; --keep keeps them as "Rebuilt <name>".
 *
 * Two shares are printed. "Mission content" is what a pilot or the AI can notice. "Editor bookkeeping" is what the editor
 * works out or stores for itself: arrival times, road shapes, the failures list, the map view and the user's own roles.
 */
import { fork } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

// Mission tables are walked freely here; their shape is what is being measured.
/* eslint-disable @typescript-eslint/no-explicit-any */
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const TIME_LIMIT_S = 50;
interface Row { file: string; same: Record<string, number>; all: Record<string, number>; missed: Record<string, number>; refused: Record<string, number>; calls: number; unfinished?: string }

let client: Client | undefined, folder = "";
async function connect() {
  folder = mkdtempSync(path.join(tmpdir(), "dcs-replicate-"));
  client = new Client({ name: "replicate", version: "1" });
  // Missions go where every mission of this server goes; only the learned types are kept apart.
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "dist/index.js")], stderr: "ignore", env: { ...(process.env as Record<string, string>), DCS_MCP_CORE_TOOLS: "false", DCS_MCP_STATE_DIR: "off", DCS_MCP_LEARNED_DIR: path.join(folder, "learned"), DCS_MCP_BACKGROUND_LEARNING: "false", DCS_MCP_UPDATE_CHECK: "false" } }));
}
async function replicate(file: string, keep: boolean): Promise<Row | null> {
  const row: Row = { file, same: {}, all: {}, missed: {}, refused: {}, calls: 0 };
  if (!client) await connect();
  const name = keep ? `Rebuilt ${path.basename(file)}` : `rebuild-test-${process.pid}.miz`;
  const reply: any = await client!.callTool({ name: "dcs_miz_rebuild", arguments: { path: file, name, overwrite: true, seconds: TIME_LIMIT_S, details: 1000, examples: Boolean(process.env.REPLICATE_SHOW) } }, { timeout: 90_000 })
    .catch((error) => ({ isError: true, content: [{ text: String(error.message) }] }));
  if (reply.isError) {
    const why = String(reply.content?.[0]?.text);
    return /not saved by the Mission Editor/.test(why) ? null : { ...row, unfinished: why.replace(/^Error: /, "").replace(/.*is (a \S+ archive), not a .miz.*/, "$1 renamed .miz").slice(0, 100) };
  }
  const done = reply.structuredContent;
  if (!keep) rmSync(done.outPath, { force: true });
  const table = (list: { what: string; times: number }[]) => Object.fromEntries(list.map((one) => [one.what, one.times]));
  return { ...row, same: done.areas.same, all: done.areas.all, missed: table(done.different), refused: table(done.refused), calls: done.calls };
}

const percent = (same: number, all: number) => (all ? `${((100 * same) / all).toFixed(1)}%` : "-");
const quantile = (values: number[], q: number) => values.sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(q * values.length))];

async function main(argv: string[]) {
  const option = (name: string, fallback: number) => { const at = argv.indexOf(`--${name}`); return at < 0 ? fallback : Number(argv.splice(at, 2)[1]); };
  const sample = option("sample", 60), skip = option("skip", 0), keepAt = argv.indexOf("--keep"), keep = keepAt >= 0;
  if (keep) argv.splice(keepAt, 1);
  if (!argv.length) throw new Error('usage: replicate-missions.ts [--sample 60] "<folder or .miz>" ["<more>" ...]');
  const sources = new Map<string, string>();
  for (const source of argv) {
    const files = statSync(source).isFile() ? [source] : (readdirSync(source, { recursive: true }) as string[]).filter((file) => /\.miz$/i.test(file)).sort().map((file) => path.join(source, file));
    const step = Math.max(1, files.length / sample);
    for (let i = skip % step; i < files.length; i += step) sources.set(files[Math.floor(i)], source);
  }
  const files = [...sources.keys()], rows: Row[] = [];
  let next = 0, skipped = 0;
  await Promise.all(Array.from({ length: Math.min(files.length, Math.max(1, Math.min(14, availableParallelism() - 6))) }, () => new Promise<void>((done) => {
    const worker = fork(fileURLToPath(import.meta.url), ["--worker"]);
    const feed = () => (next < files.length ? worker.send({ file: files[next++], keep }) : worker.send({ stop: true }));
    worker.on("message", (row: Row | null) => { if (row) rows.push(row); else skipped++; feed(); });
    worker.on("exit", () => done());
    feed();
  })));
  const total = (key: "missed" | "refused", top: number) => {
    const count = new Map<string, [number, number]>();
    for (const row of rows) for (const [what, n] of Object.entries(row[key])) { const [a, b] = count.get(what) ?? [0, 0]; count.set(what, [a + n, b + 1]); }
    return [...count].sort((a, b) => b[1][0] - a[1][0]).slice(0, top).map(([what, [n, missions]]) => `  ${n}x in ${missions}  ${what}`).join("\n");
  };
  for (const source of new Set(sources.values())) {
    const mine = rows.filter((row) => sources.get(row.file) === source), done = mine.filter((row) => !row.unfinished);
    if (!mine.length) continue;
    const areas = [...new Set(done.flatMap((row) => Object.keys(row.all)))].sort();
    const share = (row: Row) => { const keep = areas.filter((area) => area !== "bookkeeping"); return (100 * keep.reduce((n, a) => n + (row.same[a] ?? 0), 0)) / Math.max(1, keep.reduce((n, a) => n + (row.all[a] ?? 0), 0)); };
    const sum = (key: "same" | "all", area: string) => done.reduce((n, row) => n + (row[key][area] ?? 0), 0), content = areas.filter((area) => area !== "bookkeeping");
    console.log(`\n== ${source}: ${done.length} missions rebuilt, ${mine.length - done.length} not (${[...new Set(mine.flatMap((row) => row.unfinished ?? []))].join("; ") || "none"})`);
    if (!done.length) continue;
    const shares = done.map(share);
    console.log(`mission content the same: ${percent(content.reduce((n, a) => n + sum("same", a), 0), content.reduce((n, a) => n + sum("all", a), 0))} of all fields; per mission median ${quantile(shares, 0.5).toFixed(1)}%, a quarter below ${quantile(shares, 0.25).toFixed(1)}%, lowest ${quantile(shares, 0).toFixed(1)}%`);
    console.log(`without any refusal: ${done.filter((row) => !Object.keys(row.refused).length).length} of ${done.length}; tool calls per mission, median ${quantile(done.map((row) => row.calls), 0.5)}`);
    for (const area of areas) console.log(`  ${area.padEnd(26)} ${percent(sum("same", area), sum("all", area)).padStart(7)}  of ${sum("all", area)}`);
  }
  console.log(`\nSkipped, not saved by the editor: ${skipped}\n\nRefusals\n${total("refused", 40)}\n\nFields that did not come out the same\n${total("missed", 70)}`);
}

if (process.argv[2] === "--worker") {
  process.on("message", async (job: { file: string; keep: boolean; stop?: boolean }) => {
    if (job.stop) { await client?.close(); if (folder) rmSync(folder, { recursive: true, force: true }); process.exit(0); }
    process.send!(await replicate(job.file, job.keep).catch((error) => ({ file: job.file, same: {}, all: {}, missed: {}, refused: {}, calls: 0, unfinished: String(error.message).slice(0, 120) })));
  });
} else await main(process.argv.slice(2));
