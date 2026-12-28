/** Refused by a full gate: the caller answers 503 with `Retry-After`. */
export class GateBusy extends Error {
  constructor(readonly retryAfterS: number) {
    super('too many password checks at once');
  }
}

export interface Gate {
  /** Runs the task once fewer than `cap` run; waits in the queue meanwhile, or throws `GateBusy` when it can't. */
  run<T>(task: () => Promise<T>): Promise<T>;
  readonly active: number;
  readonly waiting: number;
}

export interface GateOptions {
  /** How many tasks run at once. */
  cap: number;
  /** How many may wait for a turn; one more is refused at once. */
  queue: number;
  /** How long one may wait before it is refused. */
  timeoutMs: number;
}

/** A counting semaphore with a bounded, timed queue, served first come first served. */
export function createGate({ cap, queue, timeoutMs }: GateOptions): Gate {
  let active = 0;
  const waiters: Array<{ start: () => void }> = [];
  const busy = () => new GateBusy(Math.max(1, Math.ceil(timeoutMs / 1000)));

  const release = () => {
    const next = waiters.shift();
    if (next) next.start();
    else active--;
  };

  const turn = (): Promise<void> => {
    if (active < cap) {
      active++;
      return Promise.resolve();
    }
    if (waiters.length >= queue) return Promise.reject(busy());
    return new Promise<void>((resolve, reject) => {
      const waiter = {
        // The slot passes straight from the task that ends to this one, so `active` never drops in between.
        start: () => {
          clearTimeout(timer);
          resolve();
        },
      };
      const timer = setTimeout(() => {
        waiters.splice(waiters.indexOf(waiter), 1);
        reject(busy());
      }, timeoutMs);
      waiters.push(waiter);
    });
  };

  return {
    async run(task) {
      await turn();
      try {
        return await task();
      } finally {
        release();
      }
    },
    get active() {
      return active;
    },
    get waiting() {
      return waiters.length;
    },
  };
}
