// news-25-nov-2026 — a 1024x1024 poster for the world news of Wednesday 25 November 2026 (UTC).
//
// The image is built from nothing but arithmetic: two subsetted DejaVu faces in assets/ are parsed
// here (table directory, cmap 4, loca/glyf, hmtx), their quadratic outlines flattened and
// scan-converted at 3x, and the finished frame is packed into a PNG with zlib. No packages, no
// canvas, no network, no system fonts.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

type RGB = [number, number, number];

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const SIZE = 1024;
const SS = 3; // draw at 3x and box-average down; that is where the edge coverage comes from

// cold slate ground, ember accent
const GROUND: RGB = [13, 18, 25];
const CARD: RGB = [19, 26, 35];
const INK: RGB = [234, 240, 246];
const MUTED: RGB = [138, 154, 172];
const EMBER: RGB = [226, 96, 58];
const FLARE: RGB = [240, 164, 90];
const EDGE: RGB = [43, 55, 69];
const FAINT: RGB = [72, 86, 102];

// ------------------------------------------------------------------ shaping the ground

class Sheet {
  w: number;
  h: number;
  px: Uint8ClampedArray;

  constructor(w: number, h: number, ground: RGB) {
    this.w = w;
    this.h = h;
    this.px = new Uint8ClampedArray(w * h * 3);
    this.block(0, 0, w, h, ground);
  }

  /** Solid axis-aligned block. */
  block(x: number, y: number, w: number, h: number, color: RGB): void {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.w, Math.round(x + w));
    const y1 = Math.min(this.h, Math.round(y + h));
    for (let yy = y0; yy < y1; yy++) {
      let o = (yy * this.w + x0) * 3;
      for (let xx = x0; xx < x1; xx++) {
        this.px[o] = color[0];
        this.px[o + 1] = color[1];
        this.px[o + 2] = color[2];
        o += 3;
      }
    }
  }

  /** Fill a closed polygon given as a flat [x0,y0,x1,y1,...] list, even-odd rule. */
  poly(pts: number[], color: RGB): void {
    const n = pts.length >> 1;
    if (n < 3) return;
    let lowY = Infinity;
    let highY = -Infinity;
    for (let i = 1; i < pts.length; i += 2) {
      const y = pts[i];
      if (y < lowY) lowY = y;
      if (y > highY) highY = y;
    }
    const rowA = Math.max(0, Math.floor(lowY));
    const rowB = Math.min(this.h - 1, Math.ceil(highY));
    const cuts: number[] = [];
    for (let row = rowA; row <= rowB; row++) {
      const scan = row + 0.5;
      cuts.length = 0;
      for (let i = 0; i < n; i++) {
        const j = i + 1 === n ? 0 : i + 1;
        const ay = pts[i * 2 + 1];
        const by = pts[j * 2 + 1];
        if ((ay <= scan && by > scan) || (by <= scan && ay > scan)) {
          const ax = pts[i * 2];
          const bx = pts[j * 2];
          cuts.push(ax + ((scan - ay) * (bx - ax)) / (by - ay));
        }
      }
      if (cuts.length < 2) continue;
      cuts.sort((a, b) => a - b);
      for (let k = 0; k + 1 < cuts.length; k += 2) {
        const from = Math.max(0, Math.round(cuts[k]));
        const to = Math.min(this.w, Math.round(cuts[k + 1]));
        if (to > from) this.block(from, row, to - from, 1, color);
      }
    }
  }

  /** A straight capsule: one quad per segment plus a square plug at every joint. */
  path(pts: [number, number][], width: number, color: RGB): void {
    const t = width / 2;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[i + 1];
      const len = Math.hypot(bx - ax, by - ay) || 1;
      const nx = (-(by - ay) / len) * t;
      const ny = ((bx - ax) / len) * t;
      this.poly([ax + nx, ay + ny, bx + nx, by + ny, bx - nx, by - ny, ax - nx, ay - ny], color);
    }
    if (width <= 2.2) return;
    for (const [px, py] of pts) {
      this.poly([px - t, py - t, px + t, py - t, px + t, py + t, px - t, py + t], color);
    }
  }

  ring(cx: number, cy: number, r: number, width: number, color: RGB): void {
    const loop: [number, number][] = [];
    const steps = 72;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      loop.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    this.path(loop, width, color);
  }

  disc(cx: number, cy: number, r: number, color: RGB): void {
    const pts: number[] = [];
    const steps = 72;
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      pts.push(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
    this.poly(pts, color);
  }
}

// ------------------------------------------------------------------ reading a TrueType face

function be16(b: Buffer, o: number): number {
  return (b[o] << 8) | b[o + 1];
}
function bs16(b: Buffer, o: number): number {
  const v = (b[o] << 8) | b[o + 1];
  return v > 0x7fff ? v - 0x10000 : v;
}
function be32(b: Buffer, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

type Node = { x: number; y: number; on: boolean };

class Face {
  buf: Buffer;
  upem: number;
  count: number;
  glyfAt: number;
  loca: number[];
  adv: number[];
  chars: Map<number, number>;
  shapes: Map<number, number[][]>;

  constructor(path: string) {
    const buf = readFileSync(path);
    this.buf = buf;
    this.shapes = new Map();

    const tables = new Map<string, number>();
    const nTables = be16(buf, 4);
    for (let i = 0; i < nTables; i++) {
      const at = 12 + i * 16;
      tables.set(buf.toString('latin1', at, at + 4), be32(buf, at + 8));
    }

    const head = tables.get('head');
    const maxp = tables.get('maxp');
    const locaTab = tables.get('loca');
    const hhea = tables.get('hhea');
    const hmtx = tables.get('hmtx');
    const cmapTab = tables.get('cmap');
    if (!head || !maxp || !locaTab || !hhea || !hmtx || !cmapTab) throw new Error(`bad face ${path}`);

    this.upem = be16(buf, head + 18);
    this.count = be16(buf, maxp + 4);
    this.glyfAt = tables.get('glyf') ?? 0;

    const longIndex = bs16(buf, head + 50) === 1;
    this.loca = [];
    for (let i = 0; i <= this.count; i++) {
      this.loca.push(longIndex ? be32(buf, locaTab + i * 4) : be16(buf, locaTab + i * 2) * 2);
    }

    const nAdv = be16(buf, hhea + 34);
    this.adv = [];
    let carry = 0;
    for (let i = 0; i < this.count; i++) {
      if (i < nAdv) carry = be16(buf, hmtx + i * 4);
      this.adv.push(carry);
    }

    this.chars = new Map();
    const subtables = be16(buf, cmapTab + 2);
    let chosen = -1;
    for (let i = 0; i < subtables; i++) {
      const rec = cmapTab + 4 + i * 8;
      const platform = be16(buf, rec);
      const encoding = be16(buf, rec + 2);
      const offset = cmapTab + be32(buf, rec + 4);
      if (be16(buf, offset) !== 4) continue;
      if (platform === 3 && encoding === 1) chosen = offset;
      else if (platform === 0 && chosen < 0) chosen = offset;
    }
    if (chosen < 0) throw new Error(`no cmap 4 in ${path}`);
    const segs = be16(buf, chosen + 6) / 2;
    const ends = chosen + 14;
    const starts = ends + segs * 2 + 2;
    const deltas = starts + segs * 2;
    const offsets = deltas + segs * 2;
    for (let s = 0; s < segs; s++) {
      const last = be16(buf, ends + s * 2);
      const first = be16(buf, starts + s * 2);
      const delta = bs16(buf, deltas + s * 2);
      const at = offsets + s * 2;
      const shift = be16(buf, at);
      for (let cp = first; cp <= last && cp !== 0xffff; cp++) {
        let gid = 0;
        if (shift === 0) {
          gid = (cp + delta) & 0xffff;
        } else {
          gid = be16(buf, at + shift + (cp - first) * 2);
          if (gid !== 0) gid = (gid + delta) & 0xffff;
        }
        if (gid !== 0) this.chars.set(cp, gid);
      }
    }
  }

  /** The glyph's contours, in font units, y up. */
  outline(gid: number): Node[][] {
    const b = this.buf;
    const from = this.glyfAt + (this.loca[gid] ?? 0);
    const to = this.glyfAt + (this.loca[gid + 1] ?? 0);
    if (to <= from) return [];
    const rings = bs16(b, from);
    if (rings <= 0) return []; // composite glyphs are not needed for this poster

    const ends: number[] = [];
    for (let i = 0; i < rings; i++) ends.push(be16(b, from + 10 + i * 2));
    const total = ends.length ? ends[ends.length - 1] + 1 : 0;
    let at = from + 10 + rings * 2;
    at += 2 + be16(b, at); // instruction length

    const flags: number[] = [];
    while (flags.length < total) {
      const flag = b[at++];
      flags.push(flag);
      if (flag & 8) {
        const repeat = b[at++];
        for (let r = 0; r < repeat; r++) flags.push(flag);
      }
    }

    const xs = new Array<number>(total);
    let x = 0;
    for (let i = 0; i < total; i++) {
      const f = flags[i];
      if (f & 2) {
        const d = b[at++];
        x += f & 16 ? d : -d;
      } else if (!(f & 16)) {
        x += bs16(b, at);
        at += 2;
      }
      xs[i] = x;
    }
    const ys = new Array<number>(total);
    let y = 0;
    for (let i = 0; i < total; i++) {
      const f = flags[i];
      if (f & 4) {
        const d = b[at++];
        y += f & 32 ? d : -d;
      } else if (!(f & 32)) {
        y += bs16(b, at);
        at += 2;
      }
      ys[i] = y;
    }

    const out: Node[][] = [];
    let first = 0;
    for (const last of ends) {
      const ring: Node[] = [];
      for (let i = first; i <= last; i++) ring.push({ x: xs[i], y: ys[i], on: (flags[i] & 1) === 1 });
      out.push(ring);
      first = last + 1;
    }
    return out;
  }

  /** Quadratic contours to flat polygons, cached per glyph. */
  shapesFor(gid: number): number[][] {
    const hit = this.shapes.get(gid);
    if (hit) return hit;

    const flat: number[][] = [];
    const steps = 8;
    for (const raw of this.outline(gid)) {
      if (!raw.length) continue;
      const ring = raw.slice();
      let start = ring.findIndex((p) => p.on);
      if (start < 0) {
        ring.push({ x: (ring[0].x + ring[1].x) / 2, y: (ring[0].y + ring[1].y) / 2, on: true });
        start = ring.length - 1;
      }
      const walk = ring.slice(start).concat(ring.slice(0, start));
      const pts: number[] = [walk[0].x, walk[0].y];
      for (let i = 1; i <= walk.length; i++) {
        const cur = walk[i % walk.length];
        const prev = walk[(i - 1) % walk.length];
        if (cur.on) {
          pts.push(cur.x, cur.y);
          continue;
        }
        const next = walk[(i + 1) % walk.length];
        const end = next.on ? next : { x: (cur.x + next.x) / 2, y: (cur.y + next.y) / 2 };
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const u = 1 - t;
          pts.push(
            u * u * prev.x + 2 * u * t * cur.x + t * t * end.x,
            u * u * prev.y + 2 * u * t * cur.y + t * t * end.y,
          );
        }
      }
      flat.push(pts);
    }
    this.shapes.set(gid, flat);
    return flat;
  }

  gid(ch: string): number {
    return this.chars.get(ch.codePointAt(0) ?? 63) ?? 0;
  }

  /** Width of `s` in device pixels. */
  measure(s: string, size: number, track = 0): number {
    const em = size / this.upem;
    let w = 0;
    const chars = [...s];
    for (let i = 0; i < chars.length; i++) {
      w += (this.adv[this.gid(chars[i])] ?? 0) * em;
      if (i + 1 < chars.length) w += track;
    }
    return w;
  }
}

const FACE_DIR = join(HERE, 'assets');
const heavy = new Face(join(FACE_DIR, 'DejaVuSans-Bold.ttf'));
const light = new Face(join(FACE_DIR, 'DejaVuSans.ttf'));

// ------------------------------------------------------------------ putting type on the sheet

const sheet = new Sheet(SIZE * SS, SIZE * SS, GROUND);
const S = (v: number) => v * SS;

/** Draw `s` with its left edge at x and baseline at y; returns the advance in device pixels. */
function say(face: Face, s: string, x: number, base: number, size: number, color: RGB, track = 0): number {
  const em = (size * SS) / face.upem;
  let pen = x * SS;
  const chars = [...s];
  for (let i = 0; i < chars.length; i++) {
    const gid = face.gid(chars[i]);
    for (const poly of face.shapesFor(gid)) {
      const moved = new Array<number>(poly.length);
      for (let k = 0; k < poly.length; k += 2) {
        moved[k] = pen + poly[k] * em;
        moved[k + 1] = base * SS - poly[k + 1] * em;
      }
      sheet.poly(moved, color);
    }
    pen += (face.adv[gid] ?? 0) * em;
    if (i + 1 < chars.length) pen += track * SS;
  }
  return pen / SS - x;
}

function sayRight(face: Face, s: string, right: number, base: number, size: number, color: RGB, track = 0): void {
  say(face, s, right - face.measure(s, size, track), base, size, color, track);
}

/** Greedy word wrap at a pixel width. */
function wrap(face: Face, s: string, size: number, max: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of s.split(' ')) {
    const trial = line ? `${line} ${word}` : word;
    if (face.measure(trial, size) <= max || !line) line = trial;
    else {
      out.push(line);
      line = word;
    }
  }
  if (line) out.push(line);
  return out;
}

// ------------------------------------------------------------------ the six stories

type Story = {
  region: string;
  head: string[];
  fact: string;
  body: string;
  glyph: (x: number, y: number) => void;
};

/** Icon helpers: glyph bodies are written in page pixels, the sheet works in supersampled ones. */
function ipath(pts: [number, number][], width: number, color: RGB): void {
  sheet.path(pts.map(([px, py]) => [S(px), S(py)] as [number, number]), S(width), color);
}
function iring(cx: number, cy: number, r: number, width: number, color: RGB): void {
  sheet.ring(S(cx), S(cy), S(r), S(width), color);
}
function idisc(cx: number, cy: number, r: number, color: RGB): void {
  sheet.disc(S(cx), S(cy), S(r), color);
}

const stories: Story[] = [
  {
    region: 'MIDDLE EAST / WAR',
    head: ['US-Iran conflict', 'drags on'],
    fact: 'Two tankers ablaze',
    body: 'A US naval blockade holds Iranian shipping in the Strait of Hormuz; Tehran refuses talks until its terms are met.',
    glyph: (x, y) => {
      ipath([[x, y + 22], [x + 36, y + 22], [x + 30, y + 31], [x + 6, y + 31], [x, y + 22]], 2, EMBER);
      ipath([[x + 11, y + 14], [x + 21, y + 14], [x + 21, y + 22]], 2, EMBER);
      ipath([[x + 16, y + 14], [x + 16, y + 8]], 2, EMBER);
      ipath([[x + 2, y + 35], [x + 13, y + 35]], 1.6, MUTED);
      ipath([[x + 23, y + 35], [x + 34, y + 35]], 1.6, MUTED);
      for (const dx of [1, 13, 25]) ipath([[x + dx, y + 2], [x + dx + 7, y + 2]], 2.2, EMBER);
    },
  },
  {
    region: 'NORTH AMERICA / TRADE',
    head: ['US unveils', 'new tariffs'],
    fact: '20-40% on 14 partners',
    body: 'Trump proposes headline rates on 14 trading partners over excess industrial capacity; Nasdaq falls over 3% before recovering.',
    glyph: (x, y) => {
      iring(x + 12, y + 24, 8, 2, EMBER);
      ipath([[x + 12, y + 18], [x + 12, y + 30]], 1.4, EMBER);
      ipath([[x + 23, y + 31], [x + 33, y + 11]], 2.2, EMBER);
      ipath([[x + 33, y + 11], [x + 25, y + 12]], 2.2, EMBER);
      ipath([[x + 33, y + 11], [x + 32, y + 19]], 2.2, EMBER);
    },
  },
  {
    region: 'MIDDLE EAST / YEMEN',
    head: ['Houthis strike', 'Riyadh tower'],
    fact: '11 wounded',
    body: "The Iran-aligned group hit the tallest tower in the Saudi capital's financial district for the second time in a week.",
    glyph: (x, y) => {
      ipath([[x + 13, y + 6], [x + 25, y + 6], [x + 25, y + 34], [x + 13, y + 34], [x + 13, y + 6]], 2, EMBER);
      ipath([[x + 19, y + 6], [x + 19, y + 1]], 2, EMBER);
      ipath([[x + 16, y + 14], [x + 22, y + 14]], 1.4, MUTED);
      ipath([[x + 16, y + 21], [x + 22, y + 21]], 1.4, MUTED);
      ipath([[x + 28, y + 12], [x + 35, y + 5]], 2, FLARE);
      ipath([[x + 29, y + 18], [x + 36, y + 18]], 2, FLARE);
      ipath([[x + 8, y + 34], [x + 29, y + 34]], 2, EMBER);
    },
  },
  {
    region: 'EUROPE / WAR',
    head: ['Ukraine hits', 'Russian oil', 'refineries'],
    fact: '800 km inside Russia',
    body: 'Drones struck two oil refineries in Samara Oblast and five aircraft at the Savasleyka air base; Putin vowed retaliation.',
    glyph: (x, y) => {
      ipath([[x + 5, y + 16], [x + 14, y + 16], [x + 14, y + 34], [x + 5, y + 34], [x + 5, y + 16]], 2, EMBER);
      ipath([[x + 17, y + 8], [x + 26, y + 8], [x + 26, y + 34], [x + 17, y + 34], [x + 17, y + 8]], 2, EMBER);
      ipath([[x + 14, y + 21], [x + 17, y + 21]], 2, EMBER);
      ipath([[x + 21.5, y + 8], [x + 19, y + 3], [x + 24, y + 4]], 1.8, FLARE);
      ipath([[x + 27, y + 8], [x + 35, y + 8]], 1.6, MUTED);
      ipath([[x + 31, y + 3], [x + 31, y + 13]], 1.6, MUTED);
    },
  },
  {
    region: 'AFRICA / DISASTER',
    head: ['Cairo highway', 'fire kills 30'],
    fact: '30 dead, 15 hurt',
    body: "A fuel tanker crash set off a blaze on the Ring Road in Giza's Al-Warraq district; at least thirty people were killed.",
    glyph: (x, y) => {
      ipath([[x + 18, y + 2], [x + 26, y + 13], [x + 29, y + 21], [x + 26, y + 28], [x + 18, y + 32], [x + 10, y + 28], [x + 7, y + 21], [x + 11, y + 13], [x + 14, y + 17], [x + 15, y + 9], [x + 18, y + 2]], 2, EMBER);
      ipath([[x + 18, y + 17], [x + 22, y + 23], [x + 21, y + 27], [x + 17, y + 28], [x + 14, y + 25], [x + 15, y + 21], [x + 18, y + 17]], 1.8, FLARE);
    },
  },
  {
    region: 'ASIA / SPACE',
    head: ['China launches', 'first foreign', 'astronaut'],
    fact: 'First foreign crew member',
    body: "Shenzhou-24 carried Pakistani pilot Muhammad Zeeshan Ali to the Tiangong station, China's first international astronaut.",
    glyph: (x, y) => {
      ipath([[x + 18, y + 1], [x + 23, y + 10], [x + 23, y + 23], [x + 18, y + 29], [x + 13, y + 23], [x + 13, y + 10], [x + 18, y + 1]], 2, EMBER);
      iring(x + 18, y + 13, 2.6, 1.6, EMBER);
      ipath([[x + 13, y + 18], [x + 8, y + 28], [x + 13, y + 26]], 2, EMBER);
      ipath([[x + 23, y + 18], [x + 28, y + 28], [x + 23, y + 26]], 2, EMBER);
      ipath([[x + 20, y + 29], [x + 24, y + 33], [x + 31, y + 35]], 1.6, FLARE);
    },
  },
];

// ------------------------------------------------------------------ page composition

const M = 48;
const GAP = 18;
const TILE_W = Math.floor((SIZE - 2 * M - 2 * GAP) / 3);
const TILE_H = 330;
const GRID_TOP = 238;
const INNER = TILE_W - 32;

// masthead
say(heavy, 'THE WORLD IN SIX STORIES', M, 46, 12, MUTED, 1.8);
say(heavy, 'WEDNESDAY', M - 2, 124, 84, INK, 0.5);
say(heavy, '25 NOVEMBER 2026', M - 2, 188, 56, EMBER, 1.2);
sayRight(heavy, 'WEDNESDAY EDITION', SIZE - M, 190, 11, MUTED, 1.6);

// the 3x2 tile motif, echoing the grid below
const motifX = SIZE - M - 53;
for (let row = 0; row < 2; row++) {
  for (let col = 0; col < 3; col++) {
    sheet.block(S(motifX + col * 20), S(50 + row * 20), S(13), S(13), EMBER);
  }
}

// header rule
sheet.block(S(M), S(208), S(SIZE - 2 * M), S(1.5), EDGE);
sheet.block(S(M), S(205), S(76), S(5), EMBER);

// six cards in three columns, two rows
stories.forEach((story, i) => {
  const x = M + (i % 3) * (TILE_W + GAP);
  const y = GRID_TOP + Math.floor(i / 3) * (TILE_H + 18);

  sheet.block(S(x), S(y), S(TILE_W), S(TILE_H), CARD);
  sheet.block(S(x), S(y), S(TILE_W), S(1), EDGE);
  sheet.block(S(x), S(y + TILE_H - 1), S(TILE_W), S(1), EDGE);
  sheet.block(S(x), S(y), S(1), S(TILE_H), EDGE);
  sheet.block(S(x + TILE_W - 1), S(y), S(1), S(TILE_H), EDGE);

  // corner ticks in ember: top-left and bottom-right
  sheet.block(S(x), S(y), S(15), S(2.5), EMBER);
  sheet.block(S(x), S(y), S(2.5), S(15), EMBER);
  sheet.block(S(x + TILE_W - 15), S(y + TILE_H - 2.5), S(15), S(2.5), EMBER);
  sheet.block(S(x + TILE_W - 2.5), S(y + TILE_H - 15), S(2.5), S(15), EMBER);

  say(heavy, story.region, x + 16, y + 30, 11, EMBER, 1.7);
  story.glyph(x + TILE_W - 52, y + 10);

  const headSize = fitHead(story.head, INNER);
  story.head.forEach((line, k) => {
    say(heavy, line, x + 16, y + 88 + k * 34, headSize, INK);
  });

  sheet.block(S(x + 16), S(y + 172), S(38), S(2), EMBER);
  say(heavy, story.fact, x + 16, y + 198, 15, FLARE);

  const body = wrap(light, story.body, 15, INNER);
  if (body.length > 4) throw new Error(`detail overflows tile ${i + 1}: ${body.length} lines`);
  body.forEach((line, k) => {
    say(light, line, x + 16, y + 228 + k * 19, 15, MUTED);
  });

  sayRight(heavy, String(i + 1).padStart(2, '0'), x + TILE_W - 16, y + 310, 10, FAINT, 1.4);
});

/** The largest bold size, 30 down to 26, at which every headline line fits the card. */
function fitHead(lines: string[], max: number): number {
  for (let size = 30; size >= 26; size--) {
    if (lines.every((line) => heavy.measure(line, size) <= max)) return size;
  }
  throw new Error(`headline too wide: ${lines.join(' / ')}`);
}

// footer
sheet.block(S(M), S(940), S(SIZE - 2 * M), S(1), EDGE);
say(heavy, 'DRAWN IN CODE / NO PHOTOGRAPHY', M, 966, 10, MUTED, 1.6);
sayRight(heavy, 'WEDNESDAY 25 NOVEMBER 2026', SIZE - M, 966, 10, MUTED, 1.6);


// ------------------------------------------------------------------ layout audit
// Every string the poster prints is measured here against the room it has. A too-long line stops
// the build instead of being drawn past a border: the committed image never ships a clipped word.

const limits: { what: string; width: number; room: number }[] = [];
limits.push({ what: 'masthead', width: heavy.measure('THE WORLD IN SIX STORIES', 12, 1.8), room: motifX - M - 24 });
limits.push({ what: 'date line 1', width: heavy.measure('WEDNESDAY', 84, 0.5), room: SIZE - 2 * M });
limits.push({ what: 'date line 2', width: heavy.measure('25 NOVEMBER 2026', 56, 1.2), room: SIZE - 2 * M });
for (const [i, story] of stories.entries()) {
  limits.push({ what: `tile ${i + 1} region`, width: heavy.measure(story.region, 11, 1.7), room: INNER });
  limits.push({ what: `tile ${i + 1} headline`, width: Math.max(...story.head.map((l) => heavy.measure(l, fitHead(story.head, INNER)))), room: INNER });
  limits.push({ what: `tile ${i + 1} fact`, width: heavy.measure(story.fact, 15), room: INNER });
  limits.push({ what: `tile ${i + 1} body`, width: Math.max(...wrap(light, story.body, 15, INNER).map((l) => light.measure(l, 15))), room: INNER });
}
for (const row of limits) {
  if (row.width > row.room) throw new Error(`${row.what} overflows: ${row.width.toFixed(1)} > ${row.room}`);
}
const widest = limits.reduce((a, b) => (b.width / b.room > a.width / a.room ? b : a));

// ------------------------------------------------------------------ downscale, pack, write

const flat = Buffer.alloc(SIZE * SIZE * 3);
const SS2 = SS * SS;
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    for (let ch = 0; ch < 3; ch++) {
      let acc = 0;
      for (let dy = 0; dy < SS; dy++) {
        const row = (y * SS + dy) * sheet.w;
        for (let dx = 0; dx < SS; dx++) acc += sheet.px[(row + x * SS + dx) * 3 + ch];
      }
      flat[(y * SIZE + x) * 3 + ch] = Math.round(acc / SS2);
    }
  }
}

const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let v = n;
  for (let k = 0; k < 8; k++) v = v & 1 ? 0xedb88320 ^ (v >>> 1) : v >>> 1;
  crcTable[n] = v;
}
function crc32(buf: Buffer): number {
  let v = -1;
  for (let i = 0; i < buf.length; i++) v = crcTable[(v ^ buf[i]) & 0xff] ^ (v >>> 8);
  return (v ^ -1) >>> 0;
}
function pngChunk(kind: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(kind, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4, 8), body])));
  return Buffer.concat([head, body, crc]);
}

const stride = SIZE * 3 + 1;
const scan = Buffer.alloc(stride * SIZE);
for (let y = 0; y < SIZE; y++) {
  scan[y * stride] = 0;
  flat.copy(scan, y * stride + 1, y * SIZE * 3, (y + 1) * SIZE * 3);
}

const header = Buffer.alloc(13);
header.writeUInt32BE(SIZE, 0);
header.writeUInt32BE(SIZE, 4);
header[8] = 8; // bit depth
header[9] = 2; // truecolour RGB
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  pngChunk('IHDR', header),
  pngChunk('IDAT', deflateSync(scan, { level: 9 })),
  pngChunk('IEND', Buffer.alloc(0)),
]);

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, 'entry.png'), png);

console.log(
  JSON.stringify({ image: 'entry.png', width: SIZE, height: SIZE, bytes: png.length, tightest: widest.what, tightestWidth: +widest.width.toFixed(1), room: widest.room, linesChecked: limits.length }),
);
