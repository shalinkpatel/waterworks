import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const MAGIC = Buffer.from("WWR1", "ascii");
const MAX_DISK_BYTES = 128 * 1024 * 1024;
const MAX_DISK_FILES = 600;

export interface DiskCacheEntry {
  readonly meta: Record<string, unknown>;
  readonly payload: Uint8Array;
}

let cacheDirOverride: string | null = null;
let dirReady = false;
let writesSincePrune = 0;

export function getDiskCacheDir(): string {
  return cacheDirOverride ?? join(homedir(), ".cache", "ww", "rasters");
}

export function setDiskCacheDir(dir: string | null): void {
  cacheDirOverride = dir;
  dirReady = false;
}

function ensureDir(): string {
  const dir = getDiskCacheDir();
  if (!dirReady) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    dirReady = true;
  }
  return dir;
}

function keyPath(key: string): string {
  const hash = createHash("sha256").update(key).digest("hex");
  return join(ensureDir(), `${hash}.wwr`);
}

export function readDiskCache(key: string): DiskCacheEntry | null {
  try {
    const buf = readFileSync(keyPath(key));
    if (buf.length < 8 || !buf.subarray(0, 4).equals(MAGIC)) return null;
    const headerLen = buf.readUInt32BE(4);
    if (headerLen === 0 || 8 + headerLen > buf.length) return null;
    const meta = JSON.parse(buf.subarray(8, 8 + headerLen).toString("utf8")) as Record<string, unknown>;
    const payload = new Uint8Array(buf.buffer, buf.byteOffset + 8 + headerLen, buf.length - (8 + headerLen));
    return { meta, payload };
  } catch {
    return null;
  }
}

export function writeDiskCache(key: string, meta: Record<string, unknown>, payload: Uint8Array): void {
  try {
    const path = keyPath(key);
    const header = Buffer.from(JSON.stringify(meta), "utf8");
    const lenBuf = Buffer.allocUnsafe(4);
    lenBuf.writeUInt32BE(header.length, 0);
    const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    writeFileSync(tmp, Buffer.concat([MAGIC, lenBuf, header, Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength)]), { mode: 0o600 });
    renameSync(tmp, path);
    if (++writesSincePrune >= 32) {
      writesSincePrune = 0;
      pruneDiskCache();
    }
  } catch {
    // Non-fatal: disk cache is purely a warm-start optimization.
  }
}

export function pruneDiskCache(): void {
  try {
    const dir = getDiskCacheDir();
    const entries = readdirSync(dir)
      .filter((f) => f.endsWith(".wwr"))
      .map((f) => {
        const p = join(dir, f);
        try {
          const st = statSync(p);
          return { p, size: st.size, mtime: st.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((x): x is { p: string; size: number; mtime: number } => x !== null);

    let total = entries.reduce((n, e) => n + e.size, 0);
    if (entries.length <= MAX_DISK_FILES && total <= MAX_DISK_BYTES) return;

    entries.sort((a, b) => a.mtime - b.mtime); // oldest first
    let count = entries.length;
    for (const e of entries) {
      if (count <= Math.floor(MAX_DISK_FILES * 0.8) && total <= Math.floor(MAX_DISK_BYTES * 0.8)) break;
      try {
        unlinkSync(e.p);
        total -= e.size;
        count--;
      } catch {}
    }
  } catch {}
}
