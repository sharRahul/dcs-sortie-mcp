/** The briefing picture: a plain sketch map drawn from the mission itself (route, target area, scale, north up). */
import { deflateSync } from "node:zlib";

export interface MapPoint { x: number; y: number; label?: string }
export interface MapSketch {
  title: string;
  /** In flying order; the first is the start. */
  route: MapPoint[];
  areas: (MapPoint & { radiusMetres: number; hostile: boolean })[];
  places: MapPoint[];
}
type Colour = readonly [number, number, number];
const WIDTH = 1024, HEIGHT = 768, MARGIN = 90;
const PAPER: Colour = [236, 231, 214], GRID: Colour = [214, 207, 186], INK: Colour = [45, 48, 52], BLUE: Colour = [24, 82, 156], RED: Colour = [176, 38, 32];

/** 5x7 letters, one byte per column, top pixel in the lowest bit. */
const FONT: Record<string, string> = {
  "0": "3E5149453E", "1": "00427F4000", "2": "4261514946", "3": "2141454B31", "4": "1814127F10", "5": "2745454539", "6": "3C4A494930", "7": "0171090503", "8": "3649494936", "9": "064949291E",
  A: "7E1111117E", B: "7F49494936", C: "3E41414122", D: "7F4141221C", E: "7F49494941", F: "7F09090901", G: "3E4149497A", H: "7F0808087F", I: "00417F4100", J: "2040413F01", K: "7F08142241", L: "7F40404040", M: "7F020C027F",
  N: "7F0408107F", O: "3E4141413E", P: "7F09090906", Q: "3E4151215E", R: "7F09192946", S: "4649494931", T: "01017F0101", U: "3F4040403F", V: "1F2040201F", W: "3F4038403F", X: "6314081463", Y: "0708700807", Z: "6151494543",
  "-": "0808080808", ".": "0060600000", ":": "0036360000", "/": "2010080402", "'": "0005030000", "(": "001C224100", ")": "0041221C00", ",": "0050300000",
};

/** zlib.crc32 is missing in the oldest Node this server supports. */
function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function drawBriefingMap(sketch: MapSketch): Buffer {
  const pixels = Buffer.alloc(WIDTH * HEIGHT * 3);
  for (let i = 0; i < pixels.length; i += 3) pixels.set(PAPER, i);
  const dot = (px: number, py: number, colour: Colour, size = 1) => {
    for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) {
      const cx = Math.round(px - size / 2) + dx, cy = Math.round(py - size / 2) + dy;
      if (cx >= 0 && cy >= 0 && cx < WIDTH && cy < HEIGHT) pixels.set(colour, (cy * WIDTH + cx) * 3);
    }
  };
  const line = (ax: number, ay: number, bx: number, by: number, colour: Colour, size: number) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
    for (let i = 0; i <= steps; i++) dot(ax + ((bx - ax) * i) / steps, ay + ((by - ay) * i) / steps, colour, size);
  };
  const circle = (cx: number, cy: number, radius: number, colour: Colour, size: number, dashed = false) => {
    const steps = Math.ceil(radius * 7);
    for (let i = 0; i < steps; i++) if (!dashed || Math.floor((i / steps) * 48) % 2) dot(cx + radius * Math.cos((i / steps) * 2 * Math.PI), cy + radius * Math.sin((i / steps) * 2 * Math.PI), colour, size);
  };
  const width = (words: string, scale: number) => words.length * 6 * scale;
  const write = (words: string, px: number, py: number, colour: Colour, scale = 2) => {
    // Letters without accents: the font has only the plain ones.
    [...words.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase()].forEach((letter, n) => {
      const columns = FONT[letter];
      if (columns) for (let c = 0; c < 5; c++) for (let row = 0, bits = parseInt(columns.slice(c * 2, c * 2 + 2), 16); row < 7; row++)
        if ((bits >> row) & 1) dot(px + (n * 6 + c) * scale + scale / 2, py + row * scale + scale / 2, colour, scale);
    });
  };

  const all = [...sketch.route, ...sketch.areas.flatMap(({ x, y, radiusMetres: r }) => [{ x: x - r, y: y - r }, { x: x + r, y: y + r }])];
  const range = (values: number[]) => [Math.min(...values), Math.max(...values)] as const;
  const [south, north] = range(all.map((p) => p.x)), [west, east] = range(all.map((p) => p.y));
  const perPixel = Math.max((north - south) / (HEIGHT - 2 * MARGIN - 40), (east - west) / (WIDTH - 2 * MARGIN), 20);
  // Map x is north, y is east.
  const at = (p: { x: number; y: number }) => [WIDTH / 2 + (p.y - (west + east) / 2) / perPixel, HEIGHT / 2 + 20 - (p.x - (south + north) / 2) / perPixel] as const;

  const step = [5, 10, 20, 50, 100].map((km) => km * 1000).find((metres) => metres / perPixel >= 90) ?? 200_000;
  for (let k = -20; k <= 20; k++) {
    line(WIDTH / 2 + (k * step) / perPixel, 0, WIDTH / 2 + (k * step) / perPixel, HEIGHT, GRID, 1);
    line(0, HEIGHT / 2 + (k * step) / perPixel, WIDTH, HEIGHT / 2 + (k * step) / perPixel, GRID, 1);
  }
  const taken: [number, number, number, number][] = [];
  /** Beside the point, at the first of a few places where no other label is. */
  const label = (words: string, px: number, py: number, colour: Colour) => {
    const w = width(words, 2);
    for (const [lx, ly] of [[px + 14, py - 7], [px - 14 - w, py - 7], [px - w / 2, py - 30], [px - w / 2, py + 16], [px + 14, py + 14], [px + 14, py - 28], [px - 14 - w, py + 14], [px - 14 - w, py - 28]]) {
      if (lx < 4 || lx + w > WIDTH - 4 || taken.some(([a, b, c, d]) => lx < c && lx + w > a && ly < d && ly + 14 > b)) continue;
      taken.push([lx - 4, ly - 4, lx + w + 4, ly + 18]);
      write(words, lx, ly, colour);
      return;
    }
  };
  for (const area of sketch.areas) circle(...at(area), area.radiusMetres / perPixel, area.hostile ? RED : BLUE, 3, true);
  for (let i = 1; i < sketch.route.length; i++) line(...at(sketch.route[i - 1]), ...at(sketch.route[i]), BLUE, 3);
  sketch.route.forEach((point, i) => { const [px, py] = at(point); circle(px, py, i ? 6 : 9, BLUE, 3); });
  sketch.route.forEach((point) => { if (point.label) label(point.label, ...at(point), BLUE); });
  for (const area of sketch.areas) if (area.label) { const [px, py] = at(area); dot(px, py, area.hostile ? RED : BLUE, 9); label(area.label, px, py, area.hostile ? RED : BLUE); }
  for (const place of sketch.places) { const [px, py] = at(place); if (px < 0 || py < 60 || px > WIDTH || py > HEIGHT) continue; dot(px, py, INK, 7); if (place.label) label(place.label, px, py, INK); }

  for (let py = 0; py < 48; py++) line(0, py, WIDTH, py, PAPER, 1);
  line(0, 48, WIDTH, 48, INK, 2);
  write(sketch.title.slice(0, 52), 20, 14, INK, 3);
  line(24, HEIGHT - 24, 24 + step / perPixel, HEIGHT - 24, INK, 4);
  write(`${step / 1000} KM`, 24, HEIGHT - 48, INK);
  line(WIDTH - 36, 120, WIDTH - 36, 74, INK, 3); line(WIDTH - 36, 74, WIDTH - 44, 88, INK, 3); line(WIDTH - 36, 74, WIDTH - 28, 88, INK, 3);
  write("N", WIDTH - 41, 126, INK);

  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(WIDTH, 0); header.writeUInt32BE(HEIGHT, 4); header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(HEIGHT * (WIDTH * 3 + 1));
  for (let y = 0; y < HEIGHT; y++) pixels.copy(rows, y * (WIDTH * 3 + 1) + 1, y * WIDTH * 3, (y + 1) * WIDTH * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
