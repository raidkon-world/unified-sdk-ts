import { CallPromiseInterface, PromiseInterface, PromiseSettledResult } from './types.js';
import { TransportPromise, fromNativePromise, toNativePromise } from './promise.js';

function castError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

export function all<T>(promises: PromiseInterface<T>[]): TransportPromise<T[]> {
  if (promises.length === 0) {
    const p = new TransportPromise<T[]>();
    p.fulfill([]);
    return p;
  }

  return fromNativePromise<T[]>(
    Promise.all(promises.map((p) => toNativePromise(p))).catch((err) => {
      for (const p of promises) {
        const candidate = p as unknown as Partial<CallPromiseInterface<T>>;
        if (typeof candidate.cancel === 'function' && p.isPending()) {
          candidate.cancel();
        }
      }
      throw err;
    }),
  );
}

export function allSettled<T>(promises: PromiseInterface<T>[]): TransportPromise<PromiseSettledResult<T>[]> {
  if (promises.length === 0) {
    const p = new TransportPromise<PromiseSettledResult<T>[]>();
    p.fulfill([]);
    return p;
  }
  return fromNativePromise<PromiseSettledResult<T>[]>(
    Promise.allSettled(promises.map((p) => toNativePromise(p))).then((results) =>
      results.map((r) =>
        r.status === 'fulfilled'
          ? { status: 'fulfilled', value: r.value }
          : { status: 'rejected', reason: castError(r.reason) },
      ),
    ),
  );
}

export function any<T>(promises: PromiseInterface<T>[]): TransportPromise<T> {
  if (promises.length === 0) {
    return fromNativePromise(Promise.reject(new AggregateError([], 'No promises')));
  }
  return fromNativePromise<T>(Promise.any(promises.map((p) => toNativePromise(p))) as Promise<T>);
}

export function race<T>(promises: PromiseInterface<T>[]): TransportPromise<T> {
  if (promises.length === 0) {
    return fromNativePromise(Promise.reject(new Error('No promises')));
  }
  return fromNativePromise<T>(Promise.race(promises.map((p) => toNativePromise(p))) as Promise<T>);
}
