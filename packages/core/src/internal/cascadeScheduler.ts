import { batchStoreNotifications } from '#store/batchStoreNotifications';

/**
 * Cascade Scheduler
 *
 * - Coalesces derivations into a single microtask.
 * - Derivations run in dependency waves before ordinary listeners.
 * - Doesn't retain snapshots or dependency graphs.
 * - Deferred listeners run after all derivations have settled.
 */

// ============ Types ========================================================== //

type Task = () => void;

const enum Phase {
  Idle,
  Pending,
  Flushing,
  Deriving,
}

// ============ State ========================================================== //

let phase = Phase.Idle;
let scheduled = false;

// Deferred listener flushes. A single deferred task needs no queue; callers own
// duplicate suppression through their scheduled/enlisted flags.
let flushTask: Task | undefined;
let flushQueue: Task[] | undefined;
let flushIndex = 0;

const waves: (Set<ScheduledDerivation> | undefined)[] = [];
let depth = 0;

// ============ Internal API =================================================== //

export function isCascadeActive(): boolean {
  return phase !== Phase.Idle;
}

/**
 * Settles pending work before delivering a source change to its listeners.
 */
export function notifyAfterCascade<State>(notify: (previous: State) => void, previous: State): void {
  if (phase === Phase.Idle) return notify(previous);

  if (phase === Phase.Pending) {
    flushCascade();
    notify(previous);
    return;
  }

  const parent = phase;
  phase = Phase.Flushing;
  try {
    drainCascade();
    notify(previous);
  } finally {
    phase = parent;
  }
}

/**
 * Arms the cascade and schedules a single microtask flush.
 */
export function activateCascade(): void {
  if (phase !== Phase.Idle) return;
  phase = Phase.Pending;

  if (scheduled) return;
  scheduled = true;

  queueMicrotask(flushScheduledCascade);
}

/**
 * Settles pending derivations for a public read without delivering listeners
 * or interrupting a derivation that is still propagating its change.
 */
export function settleCascadeDerivations(): void {
  if (phase === Phase.Idle || phase === Phase.Deriving || waves.length <= depth) return;

  let resume: Phase = phase;
  const start = depth;
  let level = start;
  phase = Phase.Deriving;

  try {
    for (; level < waves.length; level++) {
      const wave = waves[level];
      if (!wave) continue;

      depth = level + 1;
      for (const task of wave) if (task.dequeue(level)) task.run();
      waves[level] = undefined;
    }

    waves.length = start;
  } catch (error) {
    if (resume === Phase.Pending) {
      clearQueues();
      resume = Phase.Idle;
    } else discardWave(level);

    throw error;
  } finally {
    depth = start;
    phase = resume;
  }
}

/**
 * Enlist a deferred listener flush task.
 */
export function joinCascade(task: Task): void {
  if (phase === Phase.Idle) return;

  if (flushQueue) {
    flushQueue.push(task);
    return;
  }

  if (!flushTask) {
    flushTask = task;
    return;
  }

  flushQueue = [flushTask, task];
  flushTask = undefined;
}

/**
 * Reusable cascade task that a derived store schedules on invalidation
 * and cancels on teardown.
 */
export class ScheduledDerivation {
  private level = -1;

  constructor(readonly run: Task) {}

  schedule(): void {
    if (this.level >= depth) return;
    activateCascade();
    this.level = depth;
    (waves[depth] ??= new Set()).add(this);
  }

  /** Claims the task only if it still belongs to this wave. */
  dequeue(level: number): boolean {
    if (this.level !== level) return false;
    this.level = -1;
    return true;
  }

  cancel(): void {
    const level = this.level;
    this.level = -1;
    if (level < depth) return;
    waves[level]?.delete(this);
  }
}

// ============ Internal Methods =============================================== //

function flushScheduledCascade(): void {
  scheduled = false;
  if (phase === Phase.Pending) flushCascade();
}

function flushCascade(): void {
  phase = Phase.Flushing;
  try {
    while (hasPendingWork()) batchStoreNotifications(drainCascade);
  } finally {
    clearQueues();
    phase = Phase.Idle;
  }
}

function drainCascade(): void {
  while (hasPendingWork()) {
    settleCascadeDerivations();
    flushDeferredTasks();
  }
}

function flushDeferredTasks(): void {
  while (true) {
    const task = flushTask;
    if (task) {
      flushTask = undefined;
      task();
      continue;
    }

    const queue = flushQueue;
    if (!queue) return;

    while (flushQueue === queue && flushIndex < queue.length) queue[flushIndex++]();

    if (flushQueue === queue) {
      flushQueue = undefined;
      flushIndex = 0;
    }
    return;
  }
}

function clearQueues(): void {
  flushTask = undefined;
  flushQueue = undefined;
  flushIndex = 0;
  for (let level = 0; level < waves.length; level++) discardWave(level);
  waves.length = 0;
}

function discardWave(level: number): void {
  const wave = waves[level];
  if (!wave) return;
  for (const task of wave) task.dequeue(level);
  waves[level] = undefined;
}

function hasPendingWork(): boolean {
  return waves.length > depth || !!flushTask || !!flushQueue;
}
