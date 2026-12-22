// Writes assets/icon/<look>/AppIcon-macos-1024.png, the desktop app's icon on
// macOS, from the full-bleed AppIcon-1024.png beside it, for each of the four
// looks, and its copy in app/icons/. macOS does not mask an app's icon, so the file itself has Apple's icon grid: a 1024×1024 canvas, an 824×824
// body in its middle, continuous corners and the drop shadow of Apple's
// template. Run `bun scripts/macos-icon.ts` in desktop/ after a change to the
// source; test/logic/appicons.test.ts fails while the icon is behind.
//
// The corner is Apple's continuous curve, the path UIBezierPath draws for a
// rounded rect since iOS 7: not a circular arc but three cubic Béziers per
// corner, whose points are fixed multiples of the radius and which leave the
// straight edge 1.528665 radii before the corner (the values are the widely
// published reading of that path, as in PaintCode).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";

const icons = join(import.meta.dir, "..", "assets", "icon");
export const LOOKS = ["light", "dark", "paper", "paper-dark"] as const;
export type Look = (typeof LOOKS)[number];
export const sourceOf = (look: Look): string => join(icons, look, "AppIcon-1024.png");
export const shapedOf = (look: Look): string => join(icons, look, "AppIcon-macos-1024.png");
/** The copy the app ships, for the running app's icon and for Settings: nsh packs only files of the app's own folder. */
export const shippedOf = (look: Look): string => join(import.meta.dir, "..", "app", "icons", `${look}.png`);

const CANVAS = 1024;
const BODY = 824;
const MARGIN = (CANVAS - BODY) / 2;
/** 22.5% of the body. */
const RADIUS = BODY * 0.225;
const SHADOW = { offsetY: 12, blur: 28, opacity: 0.5 };

export interface Image {
  width: number;
  height: number;
  /** RGBA, not premultiplied. */
  pixels: Uint8Array;
}

type Point = readonly [number, number];

/**
 * One corner as three cubics, each point as (distance from the corner along the
 * edge it arrives on, distance along the edge it leaves on), in radii.
 */
const CORNER: readonly (readonly [Point, Point, Point, Point])[] = [
  [[1.52866498, 0], [1.08849296, 0], [0.86840694, 0], [0.63149379, 0.07491139]],
  [[0.63149379, 0.07491139], [0.37282383, 0.16905956], [0.16905956, 0.37282383], [0.07491139, 0.63149379]],
  [[0.07491139, 0.63149379], [0, 0.86840694], [0, 1.08849296], [0, 1.52866498]],
];

/** The body's outline, clockwise, as a polygon fine enough for the pixels. */
function outline(): Point[] {
  const low = MARGIN;
  const high = MARGIN + BODY;
  // Each corner: where it is, and the unit steps back along the arriving edge and on along the leaving one.
  const corners: readonly { at: Point; back: Point; on: Point }[] = [
    { at: [high, low], back: [-1, 0], on: [0, 1] },
    { at: [high, high], back: [0, -1], on: [-1, 0] },
    { at: [low, high], back: [1, 0], on: [0, -1] },
    { at: [low, low], back: [0, 1], on: [1, 0] },
  ];
  const steps = 96;
  const points: Point[] = [];
  for (const { at, back, on } of corners) {
    for (const [a, b, c, d] of CORNER) {
      for (let step = 0; step <= steps; step++) {
        const t = step / steps;
        const u = 1 - t;
        const mix = (i: 0 | 1): number => RADIUS * (u * u * u * a[i] + 3 * u * u * t * b[i] + 3 * u * t * t * c[i] + t * t * t * d[i]);
        const along = mix(0);
        const down = mix(1);
        points.push([at[0] + back[0] * along + on[0] * down, at[1] + back[1] * along + on[1] * down]);
      }
    }
  }
  return points;
}

/** How much of each canvas pixel the body covers, 0 to 1. The body is convex, so a line crosses it once. */
function coverage(): Float64Array {
  const points = outline();
  const rows = 16;
  const mask = new Float64Array(CANVAS * CANVAS);
  for (let line = MARGIN * rows; line < (MARGIN + BODY) * rows; line++) {
    const y = (line + 0.5) / rows;
    let left = Infinity;
    let right = -Infinity;
    let [x0, y0] = points[points.length - 1] ?? [0, 0];
    for (const [x1, y1] of points) {
      if (y0 <= y !== y1 <= y) {
        const x = x0 + ((y - y0) / (y1 - y0)) * (x1 - x0);
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
      x0 = x1;
      y0 = y1;
    }
    const row = Math.floor(line / rows) * CANVAS;
    for (let x = Math.floor(left); x < right; x++) {
      mask[row + x] = (mask[row + x] ?? 0) + (Math.min(right, x + 1) - Math.max(left, x)) / rows;
    }
  }
  return mask;
}

/** The mask moved down and blurred: a Gaussian whose sigma is half the blur, as design tools and CSS count it. */
function shadowOf(mask: Float64Array): Float64Array {
  const sigma = SHADOW.blur / 2;
  const reach = Math.ceil(3 * sigma);
  const weights = Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * sigma * sigma)));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const pass = (from: Float64Array, step: number, lineStep: number, shift: number): Float64Array => {
    const to = new Float64Array(CANVAS * CANVAS);
    for (let line = 0; line < CANVAS; line++) {
      for (let i = 0; i < CANVAS; i++) {
        let sum = 0;
        for (let k = 0; k < weights.length; k++) {
          const j = i - shift + k - reach;
          if (j >= 0 && j < CANVAS) sum += (weights[k] ?? 0) * (from[line * lineStep + j * step] ?? 0);
        }
        to[line * lineStep + i * step] = sum / total;
      }
    }
    return to;
  };
  return pass(pass(mask, 1, CANVAS, 0), CANVAS, 1, SHADOW.offsetY);
}

/** For each of `to` pixels, the source pixels it covers and how much of it each is. */
function spans(from: number, to: number): { at: number; weight: number }[][] {
  const scale = from / to;
  return Array.from({ length: to }, (_, i) => {
    const start = i * scale;
    const end = start + scale;
    const span: { at: number; weight: number }[] = [];
    for (let at = Math.floor(start); at < Math.min(from, end); at++) {
      span.push({ at, weight: (Math.min(end, at + 1) - Math.max(start, at)) / scale });
    }
    return span;
  });
}

/** The shaped icon from a full-bleed, opaque square source. */
export function macosIcon(source: Image): Image {
  const mask = coverage();
  const shadow = shadowOf(mask);
  const across = spans(source.width, BODY);
  const down = spans(source.height, BODY);
  const pixels = new Uint8Array(CANVAS * CANVAS * 4);
  for (let y = 0; y < CANVAS; y++) {
    for (let x = 0; x < CANVAS; x++) {
      const i = y * CANVAS + x;
      const body = Math.min(1, mask[i] ?? 0);
      const alpha = body + (1 - body) * SHADOW.opacity * (shadow[i] ?? 0);
      if (body > 0) {
        const color = [0, 0, 0];
        for (const row of down[y - MARGIN] ?? []) {
          for (const column of across[x - MARGIN] ?? []) {
            const at = (row.at * source.width + column.at) * 4;
            for (let c = 0; c < 3; c++) color[c] = (color[c] ?? 0) + row.weight * column.weight * (source.pixels[at + c] ?? 0);
          }
        }
        // The shadow is black, so it adds alpha and no color.
        for (let c = 0; c < 3; c++) pixels[i * 4 + c] = Math.round(((color[c] ?? 0) * body) / alpha);
      }
      pixels[i * 4 + 3] = Math.round(alpha * 255);
    }
  }
  return { width: CANVAS, height: CANVAS, pixels };
}

/** An 8-bit RGB or RGBA PNG without interlace, the only kinds the icons are. */
export function readPng(path: string): Image {
  const bytes = readFileSync(path);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const [depth, kind, interlace] = [bytes[24], bytes[25], bytes[28]];
  if (depth !== 8 || (kind !== 2 && kind !== 6) || interlace !== 0) throw new Error(`${path}: not an 8-bit RGB or RGBA PNG without interlace`);
  const data: Buffer[] = [];
  for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at)) {
    if (bytes.toString("latin1", at + 4, at + 8) === "IDAT") data.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)));
  }
  const raw = inflateSync(Buffer.concat(data));
  const size = kind === 6 ? 4 : 3;
  const stride = width * size;
  const plain = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      const a = x >= size ? (plain[i - size] ?? 0) : 0;
      const b = y > 0 ? (plain[i - stride] ?? 0) : 0;
      const c = x >= size && y > 0 ? (plain[i - stride - size] ?? 0) : 0;
      let guess = 0;
      if (filter === 1) guess = a;
      else if (filter === 2) guess = b;
      else if (filter === 3) guess = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        guess = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      plain[i] = ((raw[y * (stride + 1) + 1 + x] ?? 0) + guess) & 255;
    }
  }
  const pixels = new Uint8Array(width * height * 4).fill(255);
  for (let i = 0; i < width * height; i++) pixels.set(plain.subarray(i * size, (i + 1) * size), i * 4);
  return { width, height, pixels };
}

/** The image as an RGBA PNG marked sRGB, every row stored as the difference from the one above. */
function png({ width, height, pixels }: Image): Buffer {
  const chunk = (type: string, data: Uint8Array): Buffer => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 2;
    for (let x = 0; x < stride; x++) {
      const above = y > 0 ? (pixels[(y - 1) * stride + x] ?? 0) : 0;
      raw[y * (stride + 1) + 1 + x] = ((pixels[y * stride + x] ?? 0) - above) & 255;
    }
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("sRGB", Uint8Array.of(0)),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", new Uint8Array()),
  ]);
}

if (import.meta.main) {
  for (const look of LOOKS) {
    const made = png(macosIcon(readPng(sourceOf(look))));
    writeFileSync(shapedOf(look), made);
    writeFileSync(shippedOf(look), made);
  }
}
