import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { drawImage, type Frame, type Image, type Rect } from "tui";

export type KittyTransportMode = "shm" | "tempfile" | "zlib" | "png";

export interface KittyPayload {
  /** Encoded image bytes: raw RGBA (for shm/tempfile), zlib-compressed RGBA (for zlib), or PNG (for png). */
  readonly data: Uint8Array;
  readonly encoding: "rgba" | "zlib" | "png";
  readonly width: number;
  readonly height: number;
}

// Kitty Unicode placeholder diacritics (same table as tui/draw/image.js) for U=1 row-sliced placements.
const PLACEHOLDER = "\u{10eeee}";
const DIACRITICS = [
  0x0305, 0x030d, 0x030e, 0x0310, 0x0312, 0x033d, 0x033e, 0x033f, 0x0346, 0x034a, 0x034b, 0x034c,
  0x0350, 0x0351, 0x0352, 0x0357, 0x035b, 0x0363, 0x0364, 0x0365, 0x0366, 0x0367, 0x0368, 0x0369,
  0x036a, 0x036b, 0x036c, 0x036d, 0x036e, 0x036f, 0x0483, 0x0484, 0x0485, 0x0486, 0x0487, 0x0592,
  0x0593, 0x0594, 0x0595, 0x0597, 0x0598, 0x0599, 0x059c, 0x059d, 0x059e, 0x059f, 0x05a0, 0x05a1,
  0x05a8, 0x05a9, 0x05ab, 0x05ac, 0x05af, 0x05c4, 0x0610, 0x0611, 0x0612, 0x0613, 0x0614, 0x0615,
  0x0616, 0x0617, 0x0657, 0x0658, 0x0659, 0x065a, 0x065b, 0x065d, 0x065e, 0x06d6, 0x06d7, 0x06d8,
  0x06d9, 0x06da, 0x06db, 0x06dc, 0x06df, 0x06e0, 0x06e1, 0x06e2, 0x06e4, 0x06e7, 0x06e8, 0x06eb,
  0x06ec, 0x0730, 0x0732, 0x0733, 0x0735, 0x0736, 0x073a, 0x073d, 0x073f, 0x0740, 0x0741, 0x0743,
  0x0745, 0x0747, 0x0749, 0x074a, 0x07eb, 0x07ec, 0x07ed, 0x07ee, 0x07ef, 0x07f0, 0x07f1, 0x07f3,
  0x0816, 0x0817, 0x0818, 0x0819, 0x081b, 0x081c, 0x081d, 0x081e, 0x081f, 0x0820, 0x0821, 0x0822,
  0x0823, 0x0825, 0x0826, 0x0827, 0x0829, 0x082a, 0x082b, 0x082c, 0x082d, 0x0951, 0x0953, 0x0954,
  0x0f82, 0x0f83, 0x0f86, 0x0f87, 0x135d, 0x135e, 0x135f, 0x17dd, 0x193a, 0x1a17, 0x1a75, 0x1a76,
  0x1a77, 0x1a78, 0x1a79, 0x1a7a, 0x1a7b, 0x1a7c, 0x1b6b, 0x1b6d, 0x1b6e, 0x1b6f, 0x1b70, 0x1b71,
  0x1b72, 0x1b73, 0x1cd0, 0x1cd1, 0x1cd2, 0x1cda, 0x1cdb, 0x1ce0, 0x1dc0, 0x1dc1, 0x1dc3, 0x1dc4,
  0x1dc5, 0x1dc6, 0x1dc7, 0x1dc8, 0x1dc9, 0x1dcb, 0x1dcc, 0x1dd1, 0x1dd2, 0x1dd3, 0x1dd4, 0x1dd5,
  0x1dd6, 0x1dd7, 0x1dd8, 0x1dd9, 0x1dda, 0x1ddb, 0x1ddc, 0x1ddd, 0x1dde, 0x1ddf, 0x1de0, 0x1de1,
  0x1de2, 0x1de3, 0x1de4, 0x1de5, 0x1de6, 0x1dfe, 0x20d0, 0x20d1, 0x20d4, 0x20d5, 0x20d6, 0x20d7,
  0x20db, 0x20dc, 0x20e1, 0x20e7, 0x20e9, 0x20f0, 0x2cef, 0x2cf0, 0x2cf1, 0x2de0, 0x2de1, 0x2de2,
  0x2de3, 0x2de4, 0x2de5, 0x2de6, 0x2de7, 0x2de8, 0x2de9, 0x2dea, 0x2deb, 0x2dec, 0x2ded, 0x2dee,
  0x2def, 0x2df0, 0x2df1, 0x2df2, 0x2df3, 0x2df4, 0x2df5, 0x2df6, 0x2df7, 0x2df8, 0x2df9, 0x2dfa,
  0x2dfb, 0x2dfc, 0x2dfd, 0x2dfe, 0x2dff, 0xa66f, 0xa67c, 0xa67d, 0xa6f0, 0xa6f1, 0xa8e0, 0xa8e1,
  0xa8e2, 0xa8e3, 0xa8e4, 0xa8e5, 0xa8e6, 0xa8e7, 0xa8e8, 0xa8e9, 0xa8ea, 0xa8eb, 0xa8ec, 0xa8ed,
  0xa8ee, 0xa8ef, 0xa8f0, 0xa8f1, 0xaab0, 0xaab2, 0xaab3, 0xaab7, 0xaab8, 0xaabe, 0xaabf, 0xaac1,
  0xfe20, 0xfe21, 0xfe22, 0xfe23, 0xfe24, 0xfe25, 0xfe26, 0x10a0f, 0x10a38, 0x1d185, 0x1d186,
  0x1d187, 0x1d188, 0x1d189, 0x1d1aa, 0x1d1ab, 0x1d1ac, 0x1d1ad, 0x1d242, 0x1d243, 0x1d244,
];
const MOST = DIACRITICS.length;
const placeholderCache: string[] = [];

export function placeholderOf(row: number, col: number): string {
  const at = row * MOST + col;
  let known = placeholderCache[at];
  if (known === undefined) {
    known =
      PLACEHOLDER +
      String.fromCodePoint(DIACRITICS[row] ?? 0x0305) +
      String.fromCodePoint(DIACRITICS[col] ?? 0x0305);
    placeholderCache[at] = known;
  }
  return known;
}

const KITTY_CHUNK = 4096;
const MAX_TERMINAL_IMG_BYTES = 96 * 1024 * 1024;
const MAX_TERMINAL_IMG_COUNT = 180;

type InternalImage = Image & { id: number; sent: boolean; columns: number; rows: number };

const terminalResident = new Map<number, { img: InternalImage; bytes: number; lastFrame: number }>();
const kittyWireCache = new WeakMap<Image, string>();
let terminalResidentBytes = 0;
let activeTransport: KittyTransportMode = "png";
let shmCounter = 0;

export function getKittyTransportMode(): KittyTransportMode {
  return activeTransport;
}

export function setKittyTransportMode(mode: KittyTransportMode): void {
  activeTransport = mode;
}

export function isLocalTerminal(): boolean {
  return !process.env.SSH_CONNECTION && !process.env.SSH_TTY && !process.env.SSH_CLIENT;
}

function queryKittyOnce(cmd: string, id: number, timeoutMs = 80): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return Promise.resolve(false);
  return new Promise((resolve) => {
    let buf = "";
    const wasRaw = process.stdin.isRaw;
    const expected = `\x1b_Gi=${id};OK`;
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      process.stdin.off("data", onData);
      try {
        if (!wasRaw) process.stdin.setRawMode(false);
      } catch {}
      process.stdin.pause();
      resolve(ok);
    };
    const onData = (chunk: Buffer | string) => {
      buf += String(chunk);
      if (buf.includes(expected)) finish(true);
      else if (buf.includes(`\x1b_Gi=${id};`)) finish(false);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    try {
      if (!wasRaw) process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.on("data", onData);
      process.stdout.write(cmd);
    } catch {
      finish(false);
    }
  });
}

/**
 * Probes the terminal for the fastest supported Kitty transmission mode:
 * - Local (!SSH): POSIX SHM (`t=s` on Linux `/dev/shm`) or temp-file (`t=t` on macOS/fallback)
 * - Remote / fallback: level-1 zlib (`f=32,o=z`)
 * - Universal fallback: PNG (`f=100`)
 */
export async function probeKittyTransport(timeoutMs = 80): Promise<KittyTransportMode> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    activeTransport = "png";
    return activeTransport;
  }

  const probeRgba = new Uint8Array([0, 0, 0, 0]);
  if (isLocalTerminal()) {
    if (existsSync("/dev/shm")) {
      const name = `/ww-tui-probe-${process.pid}`;
      const path = `/dev/shm${name}`;
      try {
        writeFileSync(path, probeRgba, { mode: 0o600 });
        const b64 = Buffer.from(name).toString("base64");
        const ok = await queryKittyOnce(`\x1b_Ga=q,t=s,f=32,s=1,v=1,i=16777201;${b64}\x1b\\`, 16777201, timeoutMs);
        try { unlinkSync(path); } catch {}
        if (ok) {
          activeTransport = "shm";
          return activeTransport;
        }
      } catch {
        try { unlinkSync(path); } catch {}
      }
    }
    const tmpPath = join(tmpdir(), `ww-tui-probe-${process.pid}.tty`);
    try {
      writeFileSync(tmpPath, probeRgba, { mode: 0o600 });
      const b64 = Buffer.from(tmpPath).toString("base64");
      const ok = await queryKittyOnce(`\x1b_Ga=q,t=t,f=32,s=1,v=1,i=16777202;${b64}\x1b\\`, 16777202, timeoutMs);
      try { unlinkSync(tmpPath); } catch {}
      if (ok) {
        activeTransport = "tempfile";
        return activeTransport;
      }
    } catch {
      try { unlinkSync(tmpPath); } catch {}
    }
  }

  // Probe level-1 zlib compressed RGBA (`f=32,o=z`)
  const z = deflateSync(probeRgba, { level: 1 });
  const zB64 = z.toString("base64");
  const zOk = await queryKittyOnce(`\x1b_Ga=q,t=d,f=32,s=1,v=1,o=z,i=16777203;${zB64}\x1b\\`, 16777203, timeoutMs);
  activeTransport = zOk ? "zlib" : "png";
  return activeTransport;
}

export function encodeKittyPng(id: number, png: Uint8Array): string {
  const b64 = Buffer.from(png.buffer, png.byteOffset, png.byteLength).toString("base64");
  const chunks: string[] = [];
  for (let at = 0; at === 0 || at < b64.length; at += KITTY_CHUNK) {
    const more = at + KITTY_CHUNK < b64.length ? 1 : 0;
    const keys = at === 0 ? `a=t,f=100,i=${id},q=2,m=${more}` : `m=${more}`;
    chunks.push(`\x1b_G${keys};${b64.slice(at, at + KITTY_CHUNK)}\x1b\\`);
  }
  return chunks.join("");
}

export function encodeKittyZlib(id: number, width: number, height: number, zlibBytes: Uint8Array): string {
  const b64 = Buffer.from(zlibBytes.buffer, zlibBytes.byteOffset, zlibBytes.byteLength).toString("base64");
  const chunks: string[] = [];
  for (let at = 0; at === 0 || at < b64.length; at += KITTY_CHUNK) {
    const more = at + KITTY_CHUNK < b64.length ? 1 : 0;
    const keys = at === 0 ? `a=t,f=32,s=${width},v=${height},o=z,i=${id},q=2,m=${more}` : `m=${more}`;
    chunks.push(`\x1b_G${keys};${b64.slice(at, at + KITTY_CHUNK)}\x1b\\`);
  }
  return chunks.join("");
}

/** Writes raw RGBA pixels to `/dev/shm` (`t=s`) or `tmpdir` (`t=t`) using exclusive creation (`wx`). */
export function encodeKittyLocalFile(
  id: number,
  width: number,
  height: number,
  rgba: Uint8Array,
  mode: "shm" | "tempfile",
): string {
  const nonce = `${++shmCounter}-${randomBytes(4).toString("hex")}`;
  if (mode === "shm") {
    const name = `/ww-tui-${process.pid}-${id}-${nonce}`;
    writeFileSync(`/dev/shm${name}`, rgba, { mode: 0o600, flag: "wx" });
    const b64 = Buffer.from(name).toString("base64");
    return `\x1b_Ga=t,t=s,f=32,s=${width},v=${height},i=${id},q=2;${b64}\x1b\\`;
  }
  const path = join(tmpdir(), `ww-tui-${process.pid}-${id}-${nonce}.tty`);
  writeFileSync(path, rgba, { mode: 0o600, flag: "wx" });
  const b64 = Buffer.from(path).toString("base64");
  return `\x1b_Ga=t,t=t,f=32,s=${width},v=${height},i=${id},q=2;${b64}\x1b\\`;
}

function ensureTransmitted(
  frame: Frame,
  image: Image,
  payload?: KittyPayload | Uint8Array,
): boolean {
  const img = image as InternalImage;
  const f = frame as Frame & { graphics?: boolean; graphicsOut?: string[]; generation?: number };
  if (!f.graphics || !f.graphicsOut) return false;
  const curFrame = f.generation ?? 0;

  const imgBytes = Math.max(4096, img.width * img.height * 4);
  if (img.sent && terminalResident.has(img.id)) {
    const entry = terminalResident.get(img.id)!;
    entry.lastFrame = curFrame;
    terminalResident.delete(img.id);
    terminalResident.set(img.id, entry);
    return true;
  }

  // Prefer evicting images from prior frames first; fall back to oldest overall if still over cap.
  const evictPass = (skipCurrentFrame: boolean) => {
    for (const [key, old] of terminalResident) {
      if (terminalResidentBytes + imgBytes <= MAX_TERMINAL_IMG_BYTES && terminalResident.size < MAX_TERMINAL_IMG_COUNT) {
        break;
      }
      if (skipCurrentFrame && old.lastFrame === curFrame) continue;
      terminalResident.delete(key);
      terminalResidentBytes = Math.max(0, terminalResidentBytes - old.bytes);
      old.img.sent = false;
      old.img.columns = 0;
      old.img.rows = 0;
      f.graphicsOut!.push(`\x1b_Ga=d,d=I,i=${old.img.id},q=2\x1b\\`);
    }
  };
  evictPass(true);
  evictPass(false);

  if (!payload) return false;

  let wire: string | undefined;
  if (payload instanceof Uint8Array) {
    if (payload.length === 0) return false;
    wire = kittyWireCache.get(image);
    if (!wire) {
      wire = encodeKittyPng(img.id, payload);
      kittyWireCache.set(image, wire);
    }
  } else if (payload.encoding === "rgba" && (activeTransport === "shm" || activeTransport === "tempfile")) {
    try {
      // SHM/tempfile files are auto-unlinked by the terminal on read, so re-create on re-transmit.
      wire = encodeKittyLocalFile(img.id, payload.width, payload.height, payload.data, activeTransport);
    } catch {
      // Fall back to zlib if /dev/shm or tmpdir is full or unavailable.
      const z = deflateSync(payload.data, { level: 1 });
      wire = encodeKittyZlib(img.id, payload.width, payload.height, z);
    }
  } else if (payload.encoding === "zlib") {
    wire = kittyWireCache.get(image);
    if (!wire) {
      wire = encodeKittyZlib(img.id, payload.width, payload.height, payload.data);
      kittyWireCache.set(image, wire);
    }
  } else if (payload.encoding === "png") {
    wire = kittyWireCache.get(image);
    if (!wire) {
      wire = encodeKittyPng(img.id, payload.data);
      kittyWireCache.set(image, wire);
    }
  } else {
    wire = kittyWireCache.get(image);
    if (!wire) {
      const z = deflateSync(payload.data, { level: 1 });
      wire = encodeKittyZlib(img.id, payload.width, payload.height, z);
      kittyWireCache.set(image, wire);
    }
  }

  f.graphicsOut.push(wire);
  img.sent = true;
  terminalResident.set(img.id, { img, bytes: imgBytes, lastFrame: curFrame });
  terminalResidentBytes += imgBytes;
  return true;
}

/**
 * Transmits an image via the best available Kitty transport (`t=s`/`t=t` locally, `f=32,o=z` or `f=100` remotely)
 * with bounded terminal-VRAM LRU eviction.
 */
export function drawCachedImage(
  frame: Frame,
  rect: Rect,
  image: Image,
  payload?: KittyPayload | Uint8Array,
): void {
  ensureTransmitted(frame, image, payload);
  drawImage(frame, rect, image);
}

/**
 * Draws a vertical slice `[srcRowOffset, srcRowOffset + destRect.rows)` of a full-size `(fullCols × fullRows)`
 * Kitty `U=1` virtual placement with ZERO re-transmission and ZERO re-rasterization.
 */
export function drawSlicedImage(
  frame: Frame,
  destRect: Rect,
  image: Image,
  fullCols: number,
  fullRows: number,
  srcRowOffset: number,
  payload?: KittyPayload | Uint8Array,
): void {
  if (destRect.columns <= 0 || destRect.rows <= 0 || fullCols <= 0 || fullRows <= 0) return;
  if (srcRowOffset === 0 && destRect.rows >= fullRows && destRect.columns >= fullCols) {
    drawCachedImage(frame, { ...destRect, columns: fullCols, rows: fullRows }, image, payload);
    return;
  }

  const f = frame as Frame & { graphics?: boolean; graphicsOut?: string[] };
  if (!f.graphics || !f.graphicsOut) {
    // Non-Kitty half-block fallback: draw into available destRect.
    drawImage(frame, destRect, image);
    return;
  }

  ensureTransmitted(frame, image, payload);
  const img = image as InternalImage;
  const cols = Math.min(fullCols, MOST);
  const rows = Math.min(fullRows, MOST);
  if (img.columns !== cols || img.rows !== rows) {
    f.graphicsOut.push(`\x1b_Ga=p,U=1,i=${img.id},p=1,c=${cols},r=${rows},q=2\x1b\\`);
    img.columns = cols;
    img.rows = rows;
  }

  // Color carries the 24-bit Kitty image ID in the foreground of each U=1 placeholder cell.
  const idHex = `#${(img.id & 0xffffff).toString(16).padStart(6, "0")}` as `#${string}`;
  const styleId = frame.styles.style({ fg: idHex });
  const cells = frame.cells;
  const drawCols = Math.min(destRect.columns, cols);
  const drawRows = Math.min(destRect.rows, Math.max(0, rows - srcRowOffset));

  for (let r = 0; r < drawRows; r++) {
    const srcRow = srcRowOffset + r;
    const screenY = destRect.y + r;
    if (screenY < 0 || screenY >= cells.rows) continue;
    for (let c = 0; c < drawCols; c++) {
      const screenX = destRect.x + c;
      if (screenX < 0 || screenX >= cells.columns) continue;
      const idx = screenY * cells.columns + screenX;
      const ci = cells.clusters.length;
      cells.clusters.push(placeholderOf(srcRow, c));
      cells.chars[idx] = 0x80000000 | ci;
      cells.styles[idx] = styleId;
      cells.widths[idx] = 1;
    }
  }
}

/** Deletes all Kitty images from terminal VRAM on clean exit. */
export function cleanupKittyGraphics(): void {
  if (process.stdout.isTTY && terminalResident.size > 0) {
    try {
      process.stdout.write("\x1b_Ga=d,d=A,q=2\x1b\\");
    } catch {}
  }
  terminalResident.clear();
  terminalResidentBytes = 0;
}
