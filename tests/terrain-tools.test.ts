/** dcs_terrain_analyze over saved packs: how often they are read, and what status says they hold. */
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPack, loadPacks, PACK_FORMAT, packProvider, removePack, waterTester, type TerrainPack } from "../src/terrain/packs.js";
import { registerTerrainTools } from "../src/tools/terrain.js";

type Handler = (args: Record<string, unknown>) => Promise<{ structuredContent?: Record<string, any> }>;

async function withPacks(surfaces: boolean[], run: (analyze: (args: Record<string, unknown>) => Promise<Record<string, any>>) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "terrain-tools-"));
  const previous = process.env.DCS_MCP_TERRAIN_DIR;
  process.env.DCS_MCP_TERRAIN_DIR = dir;
  try {
    for (const [i, known] of surfaces.entries())
      await buildPack(
        { source: "SYNTHETIC", theatre: "Caucasus", resolutionMetres: null, sample: async (points) => points.map((p) => ({ ...p, height: 7, ...(known ? { surface: 1 } : {}) })) },
        { theatre: "Caucasus", name: `p${i}`, origin: { x: i * 1000, y: 0 }, spacingMetres: 100, rows: 3, columns: 3 },
        dir,
      );
    const handlers = new Map<string, Handler>();
    registerTerrainTools({ registerTool: (name: string, _config: unknown, handler: Handler) => handlers.set(name, handler) } as never);
    await run(async (args) => (await handlers.get("dcs_terrain_analyze")!({ theatre: "Caucasus", source: "offline", ...args })).structuredContent!);
  } finally {
    if (previous === undefined) delete process.env.DCS_MCP_TERRAIN_DIR;
    else process.env.DCS_MCP_TERRAIN_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

test("one offline analysis reads each terrain pack once", async () => {
  await withPacks([true, true], async (analyze) => {
    const spy = mock.method(fs, "readFileSync");
    syncBuiltinESMExports();
    try {
      const result = await analyze({ operation: "elevation", start: { x: 50, y: 50 } });
      assert.equal(result.data.samples[0].height, 7);
      const reads = spy.mock.calls.filter((c) => /Caucasus__p\d\.json$/.test(String(c.arguments[0])));
      assert.equal(reads.length, 2);
      // Unchanged packs are not read again, whatever the next question is.
      await analyze({ operation: "slope", start: { x: 100, y: 100 }, stepMetres: 50 });
      assert.equal(spy.mock.calls.filter((c) => /Caucasus__p\d\.json$/.test(String(c.arguments[0]))).length, 2);
    } finally {
      spy.mock.restore();
      syncBuiltinESMExports();
    }
  });
});

test("status reports the surface data the packs really hold", async () => {
  const status = { operation: "status" };
  await withPacks([true], async (analyze) => assert.deepEqual((await analyze(status)).data, { ready: true, elevation: true, surface: true }));
  await withPacks([false], async (analyze) => assert.deepEqual((await analyze(status)).data, { ready: true, elevation: true, surface: false }));
  // One pack without surfaces: land/water is known in part of the covered area only.
  await withPacks([true, false], async (analyze) =>
    assert.deepEqual((await analyze(status)).data, { ready: true, elevation: true, surface: true, surfacePartial: true }));
});

test("status looks inside a supplied grid's surfaces, and no pack still means unavailable", async () => {
  await withPacks([], async (analyze) => {
    const grid = { theatre: "Caucasus", source: "SYNTHETIC", origin: { x: 0, y: 0 }, spacingMetres: 10, rows: 2, columns: 2, heights: [1, 1, 1, 1] };
    const surface = async (surfaces?: (number | null)[]) => (await analyze({ operation: "status", grid: { ...grid, surfaces } })).data;
    assert.equal((await surface()).surface, false);
    assert.equal((await surface([null, null, null, null])).surface, false);
    assert.deepEqual(await surface([1, null, 1, 1]), { ready: true, elevation: true, surface: true, surfacePartial: true });
    assert.deepEqual(await surface([1, 1, 1, 3]), { ready: true, elevation: true, surface: true });
    const none = await analyze({ operation: "status" });
    assert.equal(none.available, false);
    assert.match(none.reason, /no terrain pack/);
  });
});

/** A pack over x 0..(rows-1)*spacing from `x`, y 0..200. `surface` undefined means the pack has no surface data. */
function pack(name: string, spacingMetres: number, height: number, surface?: number, x = 0, lengthMetres = 200): TerrainPack {
  const rows = lengthMetres / spacingMetres + 1, columns = 200 / spacingMetres + 1;
  return { format: PACK_FORMAT, name, theatre: "Caucasus", createdAt: "", source: "SYNTHETIC", origin: { x, y: 0 }, spacingMetres, rows, columns,
    heights: Array(rows * columns).fill(height), ...(surface ? { surfaces: Array(rows * columns).fill(surface) } : {}) };
}

test("a finer pack without surfaces does not hide the surfaces of a coarser one", async () => {
  const provider = packProvider("Caucasus", [pack("fine", 50, 5), pack("coarse", 100, 9, 3)]);
  // Height still comes from the finest pack.
  assert.deepEqual(await provider.sample([{ x: 60, y: 60 }]), [{ x: 60, y: 60, height: 5, surface: 3 }]);
  assert.equal(provider.surfaceData, "all");
  // A finer pack that knows the surface wins over the coarser one.
  const both = packProvider("Caucasus", [pack("coarse", 100, 9, 3), pack("fine", 50, 5, 1)]);
  assert.equal((await both.sample([{ x: 60, y: 60 }]))[0].surface, 1);
});

test("surface availability describes the area the packs cover together", () => {
  const level = (...packs: TerrainPack[]) => packProvider("Caucasus", packs).surfaceData;
  assert.equal(level(pack("a", 50, 5), pack("b", 100, 5)), "none");
  // Fine pack sticks out of the coarse one: part of it has no surface.
  assert.equal(level(pack("fine", 50, 5, undefined, 100), pack("coarse", 100, 5, 1)), "some");
  // Two tiles together cover it; with a gap between them they do not.
  assert.equal(level(pack("fine", 50, 5, undefined, 0, 400), pack("t1", 100, 5, 1), pack("t2", 100, 5, 1, 200)), "all");
  assert.equal(level(pack("fine", 50, 5, undefined, 0, 500), pack("t1", 100, 5, 1), pack("t2", 100, 5, 1, 300)), "some");
});

test("invalid surface codes are still refused", () => {
  const bad = pack("bad", 100, 5, 1);
  bad.surfaces![8] = 6;
  assert.throws(() => packProvider("Caucasus", [bad]), /Invalid DCS surface code/);
});

test("a hole in a finer pack is filled by a coarser one, for height as well as surface", async () => {
  const fine = pack("fine", 50, 5, 1);
  fine.heights[0] = null;
  const provider = packProvider("Caucasus", [fine, pack("coarse", 100, 9, 3)]);
  const [hole, known] = await provider.sample([{ x: 0, y: 0 }, { x: 150, y: 150 }]);
  assert.deepEqual(hole, { x: 0, y: 0, height: 9, surface: 1 });
  assert.deepEqual(known, { x: 150, y: 150, height: 5, surface: 1 });
  // Nothing knows it: still null, never a made-up number.
  assert.equal((await packProvider("Caucasus", [fine]).sample([{ x: 0, y: 0 }]))[0].height, null);
});

test("three overlapping packs: each value comes from the finest pack that has it, in any order", async () => {
  const packs = [pack("coarse", 200, 9, 3), pack("middle", 100, 7, 2), pack("fine", 50, 5)];
  for (const order of [packs, [...packs].reverse()])
    assert.deepEqual(await packProvider("Caucasus", order).sample([{ x: 100, y: 100 }]), [{ x: 100, y: 100, height: 5, surface: 2 }]);
});

test("status over overlapping packs agrees with what the tool then answers", async () => {
  await withPacks([], async (analyze) => {
    const dir = process.env.DCS_MCP_TERRAIN_DIR!;
    writeFileSync(join(dir, "Caucasus__fine.json"), JSON.stringify(pack("fine", 50, 5)));
    writeFileSync(join(dir, "Caucasus__coarse.json"), JSON.stringify(pack("coarse", 100, 9, 3)));
    assert.deepEqual((await analyze({ operation: "status" })).data, { ready: true, elevation: true, surface: true });
    const { data } = await analyze({ operation: "elevation", start: { x: 60, y: 60 } });
    assert.deepEqual(data.samples, [{ x: 60, y: 60, height: 5, surface: 3 }]);
    // Water in the coarse pack must fail a placement that the fine pack alone could not judge.
    const place = await analyze({ operation: "suitability", start: { x: 100, y: 100 }, radiusMetres: 20, stepMetres: 10, maxSlopeDegrees: 10 });
    assert.equal(place.data.suitable, false);
  });
});

test("a pack that is replaced, added or removed is noticed at once", async () => {
  await withPacks([], async (analyze) => {
    const dir = process.env.DCS_MCP_TERRAIN_DIR!;
    const build = (name: string, height: number) =>
      buildPack({ source: "SYNTHETIC", theatre: "Caucasus", resolutionMetres: null, sample: async (ps) => ps.map((p) => ({ ...p, height, surface: 1 })) },
        { theatre: "Caucasus", name, origin: { x: 0, y: 0 }, spacingMetres: name === "a" ? 100 : 50, rows: 3, columns: 3 }, dir);
    const height = async () => (await analyze({ operation: "elevation", start: { x: 50, y: 50 } })).data?.samples[0].height;
    await build("a", 1);
    assert.equal(await height(), 1);
    await build("a", 2); // same file size
    assert.equal(await height(), 2);
    await build("b", 3);
    assert.equal(await height(), 3);
    removePack("Caucasus", "b", dir);
    assert.equal(await height(), 2);
    rmSync(join(dir, "Caucasus__a.json")); // deleted behind the server's back
    assert.equal(await height(), undefined);
  });
});

test("a damaged pack is skipped and does not stop the good ones, and other maps stay separate", () => {
  const dir = mkdtempSync(join(tmpdir(), "terrain-damaged-"));
  try {
    const write = (name: string, value: unknown) => writeFileSync(join(dir, `${name}.json`), JSON.stringify(value));
    write("Caucasus__good", pack("good", 100, 5, 1));
    write("Caucasus__short", { ...pack("short", 100, 5, 1), heights: [1] });
    write("Caucasus__code", { ...pack("code", 100, 5), surfaces: Array(9).fill(6) });
    write("Caucasus__none", { ...pack("none", 100, 5), heights: undefined });
    write("Syria__other", { ...pack("other", 100, 5), theatre: "Syria" });
    writeFileSync(join(dir, "Caucasus__cut.json"), "{");
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(loadPacks("Caucasus", dir).map((p) => p.name), ["good"]);
      assert.deepEqual(loadPacks("Syria", dir).map((p) => p.name), ["other"]);
      assert.deepEqual(loadPacks(undefined, dir).map((p) => p.name).sort(), ["good", "other"]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("status does not claim elevation when every height is unknown", async () => {
  await withPacks([], async (analyze) => {
    const grid = { theatre: "Caucasus", source: "SYNTHETIC", origin: { x: 0, y: 0 }, spacingMetres: 10, rows: 2, columns: 2, heights: [null, null, null, null] };
    assert.deepEqual((await analyze({ operation: "status", grid })).data, { ready: false, elevation: false, surface: false });
  });
});

test("a pack that cannot be read for a moment is used again on the next call", () => {
  const dir = mkdtempSync(join(tmpdir(), "terrain-locked-"));
  try {
    writeFileSync(join(dir, "Caucasus__p.json"), JSON.stringify(pack("p", 100, 5, 1)));
    const locked = mock.method(fs, "readFileSync", () => { throw Object.assign(new Error("locked"), { code: "EBUSY" }); });
    syncBuiltinESMExports();
    try { assert.equal(loadPacks("Caucasus", dir).length, 0); }
    finally { locked.mock.restore(); syncBuiltinESMExports(); }
    assert.equal(loadPacks("Caucasus", dir).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const plane = (spacing: number, surface?: (p: { x: number; y: number }) => number) => ({
  source: "SYNTHETIC", theatre: "Caucasus", resolutionMetres: null,
  sample: async (points: { x: number; y: number }[]) => points.map((p) => ({ ...p, height: spacing, ...(surface ? { surface: surface(p) } : {}) })),
});
const flat = { stepMetres: 10, radiusMetres: 20, maxSlopeDegrees: 10 };

test("an answer names the spacing it rests on and warns when that is too coarse", async () => {
  await withPacks([], async (analyze) => {
    const dir = process.env.DCS_MCP_TERRAIN_DIR!, at = { theatre: "Caucasus", origin: { x: 0, y: 0 } };
    await buildPack(plane(10, () => 1), { ...at, name: "fine", spacingMetres: 10, rows: 21, columns: 21 }, dir);
    await buildPack(plane(10, () => 1), { ...at, name: "coarse", spacingMetres: 250, rows: 9, columns: 9 }, dir);

    const near = await analyze({ operation: "suitability", start: { x: 100, y: 100 }, ...flat });
    assert.equal(near.resolutionMetres, 10);
    assert.equal(near.warnings, undefined);
    assert.doesNotMatch(near.source, /coarse/);

    // Outside the fine pack the coarse one answers, and the answer must say so.
    const far = await analyze({ operation: "suitability", start: { x: 1100, y: 1100 }, ...flat });
    assert.equal(far.resolutionMetres, 250);
    assert.doesNotMatch(far.source, /fine/);
    assert.match(far.warnings.join("\n"), /heights are 250 m apart, the check looks at 10 m[^]*land\/water is known every 250 m/);

    // A line that starts on the fine pack and ends on the coarse one rests on the coarse one.
    const mixed = await analyze({ operation: "profile", start: { x: 0, y: 0 }, end: { x: 1500, y: 0 }, stepMetres: 100 });
    assert.equal(mixed.resolutionMetres, 250);
    assert.equal(mixed.warnings.length, 2);
    assert.equal((await analyze({ operation: "profile", start: { x: 0, y: 0 }, end: { x: 1500, y: 0 }, stepMetres: 250 })).warnings, undefined);
    assert.match((await analyze({ operation: "elevation", start: { x: 1100, y: 1100 } })).warnings[0], /250 m apart/);

    const status = await analyze({ operation: "status" });
    assert.deepEqual(status.availableResolutionsMetres, [10, 250]);
    assert.equal(status.warnings, undefined);
  });
});

test("land/water taken from a coarser pack than the heights is named and warned about", async () => {
  await withPacks([], async (analyze) => {
    const dir = process.env.DCS_MCP_TERRAIN_DIR!, at = { theatre: "Caucasus", origin: { x: 0, y: 0 } };
    await buildPack(plane(10), { ...at, name: "heights", spacingMetres: 10, rows: 21, columns: 21 }, dir);
    await buildPack(plane(10, () => 1), { ...at, name: "surfaces", spacingMetres: 250, rows: 3, columns: 3 }, dir);
    const found = await analyze({ operation: "suitability", start: { x: 100, y: 100 }, ...flat });
    assert.deepEqual([found.resolutionMetres, found.surfaceResolutionMetres], [10, 250]);
    assert.equal(found.warnings.length, 2);
    assert.match(found.warnings[0], /land\/water is known every 250 m/);
  });
});

test("a supplied grid is judged by its own spacing", async () => {
  await withPacks([], async (analyze) => {
    const grid = { theatre: "Caucasus", source: "SYNTHETIC", origin: { x: 0, y: 0 }, spacingMetres: 200, rows: 2, columns: 2, heights: [1, 1, 1, 1] };
    const found = await analyze({ operation: "slope", start: { x: 100, y: 100 }, stepMetres: 20, grid });
    assert.equal(found.resolutionMetres, 200);
    assert.match(found.warnings[0], /200 m apart, the check looks at 20 m/);
  });
});

test("a grid square with any water corner may be water, whatever the nearest corner is", async () => {
  await withPacks([], async () => {
    const dir = process.env.DCS_MCP_TERRAIN_DIR!, at = { theatre: "Caucasus", origin: { x: 0, y: 0 }, spacingMetres: 100, rows: 5, columns: 5 };
    await buildPack(plane(1, (p) => (p.x >= 300 ? 3 : 1)), { ...at, name: "shore" }, dir);
    const water = waterTester("Caucasus", dir);
    assert.equal(water({ x: 150, y: 150 }), false);
    assert.equal(water({ x: 210, y: 150 }), true, "nearest corner is land, the shore is somewhere in this square");
    assert.equal(water({ x: 200, y: 150 }), false, "on the land side of the square's edge");
    assert.equal(water({ x: 900, y: 0 }), undefined);
    assert.equal(waterTester("Syria", dir)({ x: 300, y: 0 }), undefined);
  });
});
