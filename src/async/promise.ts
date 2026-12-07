import { CallCancelledError, TimeoutError } from './exceptions.js';
import type { CallPromiseInterface, PromiseInterface } from './types.js';

type SettleFn<T> = (value: T) => void;
type RejectFn = (err: Error) => void;

export class TransportPromise<T> implements PromiseInterface<T> {
  private settled = false;
  private fulfilled = false;
  private result?: T;
  private rejectError?: Error;
  private readonly waiters: Array<{ resolve: SettleFn<T>; reject: RejectFn }> = [];

  fulfill(value: T): void {
    if (this.settled) return;
    this.settled = true;
    this.fulfilled = true;
    this.result = value;
    for (const w of this.waiters) w.resolve(value);
    this.waiters.length = 0;
  }

  reject(err: Error): void {
    if (this.settled) return;
    this.settled = true;
    this.fulfilled = false;
    this.rejectError = err;
    for (const w of this.waiters) w.reject(err);
    this.waiters.length = 0;
  }

  isPending(): boolean {
    return !this.settled;
  }

  isFulfilled(): boolean {
    return this.settled && this.fulfilled;
  }

  isRejected(): boolean {
    return this.settled && !this.fulfilled;
  }

  data(): T {
    if (!this.isFulfilled()) {
      throw new Error('promise is not fulfilled');
    }
    return this.result as T;
  }

  error(): Error {
    if (!this.isRejected()) {
      throw new Error('promise is not rejected');
    }
    return this.rejectError as Error;
  }

  attachWaiter(resolve: SettleFn<T>, reject: RejectFn): void {
    if (this.isRejected()) {
      reject(this.rejectError ?? new Error('rejected'));
      return;
    }
    if (this.isFulfilled()) {
      resolve(this.result as T);
      return;
    }
    this.waiters.push({ resolve, reject });
  }
}

export class CallPromise<T> extends TransportPromise<T> implements CallPromiseInterface<T> {
  private cancelFn?: () => void;
  private canceled = false;

  setCancel(fn: () => void): void {
    this.cancelFn = fn;
  }

  cancel(): void {
    if (this.canceled || !this.isPending()) return;
    this.canceled = true;
    this.cancelFn?.();
    if (this.isPending()) {
      this.reject(new CallCancelledError('call cancelled'));
    }
  }
}

export function toNativePromise<T>(promise: PromiseInterface<T>): Promise<T> {
  if (promise instanceof TransportPromise) {
    return new Promise<T>((resolve, reject) => promise.attachWaiter(resolve, reject));
  }

  return new Promise<T>((resolve, reject) => {
    const tick = () => {
      if (promise.isFulfilled()) {
        resolve(promise.data());
        return;
      }
      if (promise.isRejected()) {
        reject(promise.error());
        return;
      }
      setTimeout(tick, 5);
    };
    tick();
  });
}

export function timeout<T>(promise: PromiseInterface<T>, timeoutMs?: number): PromiseInterface<T> {
  const ms = timeoutMs ?? 0;
  if (ms <= 0) {
    return promise;
  }

  const out = new TransportPromise<T>();
  const timer = setTimeout(() => {
    if (out.isPending()) {
      out.reject(new TimeoutError(`timeout after ${ms}ms`));
      if ('cancel' in promise && typeof promise.cancel === 'function') {
        promise.cancel();
      }
    }
  }, ms);

  toNativePromise(promise).then(
    (v) => {
      clearTimeout(timer);
      out.fulfill(v);
    },
    (e) => {
      clearTimeout(timer);
      out.reject(e instanceof Error ? e : new Error(String(e)));
    },
  );
  return out;
}

export function sleep(ms: number): TransportPromise<void> {
  if (ms < 0) throw new Error('sleep ms must be >= 0');
  const out = new TransportPromise<void>();
  setTimeout(() => out.fulfill(), ms);
  return out;
}

export function fromNativePromise<T>(p: Promise<T>): TransportPromise<T> {
  const out = new TransportPromise<T>();
  p.then(
    (v) => out.fulfill(v),
    (e) => out.reject(e instanceof Error ? e : new Error(String(e))),
  );
  return out;
}
