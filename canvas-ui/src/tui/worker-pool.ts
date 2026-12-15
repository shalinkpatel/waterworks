import { Worker } from "node:worker_threads";
import type { SvgMathSymbol } from "../glossary";
import type { KittyTransportMode } from "./kitty";

export const enum JobPriority {
  PRELOAD = 0,
  VISIBLE = 1,
}

export type RasterJobSpec =
  | {
      readonly kind: "math";
      readonly key: string;
      readonly latex: string;
      readonly display: boolean;
      readonly color: string;
      readonly maxWidthPx: number;
      readonly encoding: "rgba" | "zlib" | "png";
    }
  | {
      readonly kind: "svg";
      readonly key: string;
      readonly rawSvg: string;
      readonly mode: "light" | "dark";
      readonly svgVars: Readonly<Record<string, string>>;
      readonly mutedFg: string;
      readonly maxWidthPx: number;
      readonly encoding: "rgba" | "zlib" | "png";
    };

export interface RasterJobResult {
  readonly kind: "math" | "svg";
  readonly key: string;
  readonly generation: number;
  readonly ok: boolean;
  readonly width?: number;
  readonly height?: number;
  readonly widthEx?: number;
  readonly heightEx?: number;
  readonly aspect?: number;
  readonly encoding?: "rgba" | "zlib" | "png";
  readonly data?: Uint8Array;
  readonly symbols?: SvgMathSymbol[];
}

interface QueuedEntry<K> {
  readonly key: K;
  readonly priority: JobPriority;
  readonly seq: number;
}

/**
 * 2-lane priority queue inspired by `pdf-tui/src/job_queue.rs`:
 * at most `maxConcurrent` jobs run at once, at least 1 slot is always reserved for VISIBLE work,
 * and queued PRELOAD jobs can be promoted to VISIBLE or cancelled on scroll/theme change.
 */
export class PriorityJobQueue<K = string> {
  private readonly priorities = new Map<K, JobPriority>();
  private readonly running = new Map<K, boolean>(); // key -> wasPreload
  private readonly pending: Array<QueuedEntry<K>> = [];
  private runningPreloads = 0;
  private seq = 0;
  readonly maxConcurrent: number;

  constructor(maxConcurrent = 2) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
  }

  private maxPreloads(): number {
    return Math.max(0, this.maxConcurrent - 1);
  }

  contains(key: K): boolean {
    return this.priorities.has(key);
  }

  runningCount(): number {
    return this.running.size;
  }

  queuedCount(): number {
    return this.pending.length;
  }

  enqueue(key: K, priority: JobPriority): boolean {
    const existing = this.priorities.get(key);
    if (existing !== undefined) {
      if (priority > existing) {
        this.priorities.set(key, priority);
        if (!this.running.has(key)) {
          this.pending.push({ key, priority, seq: ++this.seq });
        }
        return true;
      }
      return false;
    }
    this.priorities.set(key, priority);
    this.pending.push({ key, priority, seq: ++this.seq });
    return true;
  }

  startNext(): { key: K; priority: JobPriority } | null {
    if (this.running.size >= this.maxConcurrent || this.pending.length === 0) return null;

    // Select highest priority, FIFO within the same priority.
    while (this.pending.length > 0) {
      let bestIdx = -1;
      for (let i = 0; i < this.pending.length; i++) {
        const cur = this.pending[i];
        const livePrio = this.priorities.get(cur.key);
        if (livePrio === undefined || this.running.has(cur.key) || cur.priority < livePrio) {
          continue;
        }
        if (
          bestIdx < 0 ||
          cur.priority > this.pending[bestIdx].priority ||
          (cur.priority === this.pending[bestIdx].priority && cur.seq < this.pending[bestIdx].seq)
        ) {
          bestIdx = i;
        }
      }
      if (bestIdx < 0) {
        this.pending.length = 0;
        return null;
      }
      const chosen = this.pending[bestIdx];
      const isPreload = chosen.priority === JobPriority.PRELOAD;
      if (isPreload && this.runningPreloads >= this.maxPreloads()) {
        // Only preloads remain and preload slots are full; reserve remaining slot for VISIBLE.
        return null;
      }
      this.pending.splice(bestIdx, 1);
      if (isPreload) this.runningPreloads++;
      this.running.set(chosen.key, isPreload);
      return { key: chosen.key, priority: chosen.priority };
    }
    return null;
  }

  finish(key: K): void {
    this.priorities.delete(key);
    const wasPreload = this.running.get(key);
    if (wasPreload !== undefined) {
      this.running.delete(key);
      if (wasPreload) this.runningPreloads = Math.max(0, this.runningPreloads - 1);
    }
  }

  cancelPreloads(): K[] {
    const cancelled: K[] = [];
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const entry = this.pending[i];
      if (entry.priority === JobPriority.PRELOAD && !this.running.has(entry.key)) {
        this.pending.splice(i, 1);
      }
    }
    for (const [k, prio] of this.priorities) {
      if (prio === JobPriority.PRELOAD && !this.running.has(k)) {
        this.priorities.delete(k);
        cancelled.push(k);
      }
    }
    return cancelled;
  }

  clear(): void {
    this.priorities.clear();
    this.running.clear();
    this.pending.length = 0;
    this.runningPreloads = 0;
  }
}

export function encodingForTransport(mode: KittyTransportMode): "rgba" | "zlib" | "png" {
  if (mode === "shm" || mode === "tempfile") return "rgba";
  if (mode === "zlib") return "zlib";
  return "png";
}

interface WorkerSlot {
  worker: Worker;
  busy: boolean;
  activeKey: string | null;
}

/**
 * 2-worker off-thread rasterization pool running MathJax + Resvg + zlib/PNG off the UI event loop.
 */
export class RasterWorkerPool {
  private readonly slots: WorkerSlot[] = [];
  private readonly queue: PriorityJobQueue<string>;
  private readonly specs = new Map<string, RasterJobSpec>();
  private generation = 1;
  private closed = false;
  private readonly onResult: (res: RasterJobResult) => void;

  constructor(
    workerUrl: URL,
    onResult: (res: RasterJobResult) => void,
    workerCount = 2,
  ) {
    this.onResult = onResult;
    const count = Math.max(1, Math.min(4, workerCount));
    this.queue = new PriorityJobQueue<string>(count);

    for (let i = 0; i < count; i++) {
      const worker = new Worker(workerUrl);
      const slot: WorkerSlot = { worker, busy: false, activeKey: null };
      worker.on("message", (msg: RasterJobResult) => {
        slot.busy = false;
        slot.activeKey = null;
        this.queue.finish(msg.key);
        this.specs.delete(msg.key);
        // Content-keyed results (key includes color/mode/width) remain valid even across generation bumps.
        if (!this.closed) {
          this.onResult(msg);
        }
        this.pump();
      });
      const releaseSlot = () => {
        if (slot.activeKey !== null) {
          this.queue.finish(slot.activeKey);
          this.specs.delete(slot.activeKey);
          slot.activeKey = null;
        }
        slot.busy = false;
        this.pump();
      };
      worker.on("error", releaseSlot);
      worker.on("exit", releaseSlot);
      worker.unref();
      this.slots.push(slot);
    }
  }

  submit(spec: RasterJobSpec, priority: JobPriority): boolean {
    if (this.closed) return false;
    this.specs.set(spec.key, spec);
    const added = this.queue.enqueue(spec.key, priority);
    this.pump();
    return added;
  }

  cancelPreloads(): void {
    for (const k of this.queue.cancelPreloads()) {
      this.specs.delete(k);
    }
  }

  bumpGeneration(): void {
    this.generation++;
    this.cancelPreloads();
  }

  private pump(): void {
    if (this.closed) return;
    for (const slot of this.slots) {
      if (slot.busy) continue;
      const next = this.queue.startNext();
      if (!next) break;
      const spec = this.specs.get(next.key);
      if (!spec) {
        this.queue.finish(next.key);
        continue;
      }
      slot.busy = true;
      slot.activeKey = next.key;
      slot.worker.postMessage({ ...spec, generation: this.generation });
    }
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    this.queue.clear();
    this.specs.clear();
    await Promise.allSettled(this.slots.map((s) => s.worker.terminate()));
    this.slots.length = 0;
  }
}
