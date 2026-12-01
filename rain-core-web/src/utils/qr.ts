import encodeQR from "qr";
import { RainError } from "../core/RainError";
import { encodeBase64 } from "./base64";

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function parseColor(value: string | undefined, fallback: Rgb, label: string): Rgb {
  if (value === undefined) return fallback;
  const match = /^#([0-9a-fA-F]{6})$/.exec(value);
  if (!match?.[1]) throw new RainError.InvalidConfig(`${label} must be a #rrggbb color, got ${value}`);
  const n = Number.parseInt(match[1], 16);
  return { r: (n >> 16) & 0xff, g: (n >> 8) & 0xff, b: n & 0xff };
}

export interface QrRenderOptions {
  dimension: number;
  backgroundColor?: string | undefined;
  foregroundColor?: string | undefined;
}

function modules(text: string): boolean[][] {
  return encodeQR(text, "raw", { ecc: "medium", border: 2 });
}

function requireDimension(dimension: number): void {
  if (!Number.isInteger(dimension) || dimension < 21 || dimension > 4096) {
    throw new RainError.InvalidConfig(`dimension must be an integer in 21...4096, got ${dimension}`);
  }
}

export function renderQrSvg(text: string, options: QrRenderOptions): string {
  requireDimension(options.dimension);
  const bg = parseColor(options.backgroundColor, { r: 255, g: 255, b: 255 }, "backgroundColor");
  const fg = parseColor(options.foregroundColor, { r: 0, g: 0, b: 0 }, "foregroundColor");
  const grid = modules(text);
  const size = grid.length;
  let path = "";
  grid.forEach((row, y) => {
    row.forEach((on, x) => {
      if (on) path += `M${x} ${y}h1v1h-1z`;
    });
  });
  const css = (c: Rgb) => `rgb(${c.r},${c.g},${c.b})`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${options.dimension}" height="${options.dimension}" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="${css(bg)}"/><path d="${path}" fill="${css(fg)}"/></svg>`;
}

/** A square RGB PNG of the QR code, scaled to `dimension` pixels with nearest-neighbour sampling. */
export async function renderQrPng(text: string, options: QrRenderOptions): Promise<Uint8Array> {
  requireDimension(options.dimension);
  const bg = parseColor(options.backgroundColor, { r: 255, g: 255, b: 255 }, "backgroundColor");
  const fg = parseColor(options.foregroundColor, { r: 0, g: 0, b: 0 }, "foregroundColor");
  const grid = modules(text);
  const size = grid.length;
  const dim = options.dimension;
  const stride = dim * 3 + 1;
  const raw = new Uint8Array(stride * dim);
  for (let y = 0; y < dim; y++) {
    const row = grid[Math.floor((y * size) / dim)] ?? [];
    const offset = y * stride;
    raw[offset] = 0;
    for (let x = 0; x < dim; x++) {
      const c = row[Math.floor((x * size) / dim)] ? fg : bg;
      const p = offset + 1 + x * 3;
      raw[p] = c.r;
      raw[p + 1] = c.g;
      raw[p + 2] = c.b;
    }
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, dim);
  view.setUint32(4, dim);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const idat = await deflate(raw);
  return concat([
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", new Uint8Array()),
  ]);
}

export function pngDataUrl(png: Uint8Array): string {
  return `data:image/png;base64,${encodeBase64(png)}`;
}

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

let crcTable: Uint32Array | undefined;

function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const b of bytes) crc = (crcTable[(crc ^ b) & 0xff] as number) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}
