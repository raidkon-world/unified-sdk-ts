import { describe, expect, it, vi } from 'vitest';
import { all, allSettled, any, race } from './combinators.js';
import { AsyncError, CallCancelledError, TimeoutError } from './exceptions.js';
import { CallPromise, TransportPromise, fromNativePromise, sleep, timeout, toNativePromise } from './promise.js';
import { PromiseInterface } from './types.js';
import * as asyncIndex from './index.js';

function makePendingPromise<T>(): PromiseInterface<T> {
  return {
    isPending: () => true,
    isFulfilled: () => false,
    isRejected: () => false,
    data: () => {
      throw new Error('pending');
    },
    error: () => {
      throw new Error('pending');
    },
  };
}

describe('async contracts', () => {
  it('exports async API from index', () => {
    expect(asyncIndex.TransportPromise).toBe(TransportPromise);
    expect(asyncIndex.timeout).toBe(timeout);
    expect(asyncIndex.all).toBe(all);
    expect(asyncIndex.AsyncError).toBe(AsyncError);
  });

  it('tracks TransportPromise state transitions', () => {
    const p = new TransportPromise<number>();
    expect(p.isPending()).toBe(true);
    expect(() => p.data()).toThrowError('promise is not fulfilled');
    expect(() => p.error()).toThrowError('promise is not rejected');

    p.fulfill(7);
    expect(p.isFulfilled()).toBe(true);
    expect(p.isRejected()).toBe(false);
    expect(p.data()).toBe(7);

    p.reject(new Error('ignored'));
    expect(p.data()).toBe(7);
  });

  it('rejects TransportPromise only once', () => {
    const p = new TransportPromise<number>();
    p.reject(new Error('boom'));
    p.fulfill(9);
    expect(p.isRejected()).toBe(true);
    expect(p.error().message).toBe('boom');
  });

  it('supports waiter attachment before and after settlement', async () => {
    const p = new TransportPromise<string>();
    const values: string[] = [];
    const errors: string[] = [];
    p.attachWaiter((v) => values.push(v), (e) => errors.push(e.message));
    p.fulfill('ok');
    p.attachWaiter((v) => values.push(v), (e) => errors.push(e.message));
    expect(values).toEqual(['ok', 'ok']);
    expect(errors).toEqual([]);
    await expect(toNativePromise(p)).resolves.toBe('ok');
  });

  it('converts non-transport PromiseInterface via polling', async () => {
    vi.useFakeTimers();
    const state: { value?: number; err?: Error; done: boolean } = { done: false };
    const custom: PromiseInterface<number> = {
      isPending: () => !state.done,
      isFulfilled: () => state.done && state.err === undefined,
      isRejected: () => state.done && state.err !== undefined,
      data: () => {
        if (!state.done || state.err) throw new Error('not fulfilled');
        return state.value as number;
      },
      error: () => state.err ?? new Error('not rejected'),
    };
    const native = toNativePromise(custom);
    setTimeout(() => {
      state.value = 42;
      state.done = true;
    }, 10);
    await vi.advanceTimersByTimeAsync(20);
    await expect(native).resolves.toBe(42);
    vi.useRealTimers();
  });

  it('polls rejection for non-transport PromiseInterface', async () => {
    vi.useFakeTimers();
    const state: { err?: Error; done: boolean } = { done: false };
    const custom: PromiseInterface<number> = {
      isPending: () => !state.done,
      isFulfilled: () => false,
      isRejected: () => state.done,
      data: () => {
        throw new Error('not fulfilled');
      },
      error: () => state.err ?? new Error('not rejected'),
    };
    const pending = expect(toNativePromise(custom)).rejects.toThrowError('poll-reject');
    setTimeout(() => {
      state.err = new Error('poll-reject');
      state.done = true;
    }, 10);
    await vi.advanceTimersByTimeAsync(20);
    await pending;
    vi.useRealTimers();
  });

  it('timeout fulfills when source resolves before deadline', async () => {
    const source = new TransportPromise<number>();
    const wrapped = timeout(source, 100);
    source.fulfill(99);
    await expect(toNativePromise(wrapped)).resolves.toBe(99);
  });

  it('returns original promise when timeout is omitted or zero', () => {
    const p = makePendingPromise<number>();
    expect(timeout(p)).toBe(p);
    expect(timeout(p, 0)).toBe(p);
  });

  it('rejects timeout and calls cancel on cancellable promise', async () => {
    vi.useFakeTimers();
    const call = new CallPromise<number>();
    const cancelSpy = vi.fn();
    call.setCancel(cancelSpy);
    const wrapped = timeout(call, 5);
    await vi.advanceTimersByTimeAsync(10);
    await expect(toNativePromise(wrapped)).rejects.toBeInstanceOf(TimeoutError);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('sleep validates and resolves', async () => {
    expect(() => sleep(-1)).toThrowError('sleep ms must be >= 0');
    await expect(toNativePromise(sleep(1))).resolves.toBeUndefined();
  });

  it('maps native promise rejection to Error', async () => {
    const p = fromNativePromise(Promise.reject('bad'));
    await expect(toNativePromise(p)).rejects.toBeInstanceOf(Error);
    await expect(toNativePromise(p)).rejects.toThrowError('bad');
  });

  it('supports call cancellation semantics', () => {
    const call = new CallPromise<number>();
    const spy = vi.fn();
    call.setCancel(spy);
    call.cancel();
    call.cancel();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(call.isRejected()).toBe(true);
    expect(call.error()).toBeInstanceOf(CallCancelledError);

    const resolved = new CallPromise<number>();
    resolved.fulfill(1);
    resolved.cancel();
    expect(resolved.data()).toBe(1);
  });

  it('combinators follow contract and cancel pending call promises in all()', async () => {
    const ok = new TransportPromise<number>();
    ok.fulfill(1);

    const failed = new TransportPromise<number>();
    failed.reject(new Error('x'));

    const cancellable = new CallPromise<number>();
    const cancelSpy = vi.fn();
    cancellable.setCancel(cancelSpy);

    await expect(toNativePromise(all([ok, failed, cancellable]))).rejects.toThrowError('x');
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    await expect(toNativePromise(all([]))).resolves.toEqual([]);
    await expect(toNativePromise(allSettled([]))).resolves.toEqual([]);
    await expect(toNativePromise(any([]))).rejects.toBeInstanceOf(AggregateError);
    await expect(toNativePromise(race([]))).rejects.toThrowError('No promises');
  });

  it('allSettled/any/race map values and errors', async () => {
    const a = fromNativePromise(Promise.resolve(1));
    const b = fromNativePromise(Promise.reject(new Error('b')));
    const settled = await toNativePromise(allSettled([a, b]));
    expect(settled[0]).toEqual({ status: 'fulfilled', value: 1 });
    expect(settled[1].status).toBe('rejected');
    expect((settled[1] as { status: 'rejected'; reason: Error }).reason).toBeInstanceOf(Error);

    const anyResult = await toNativePromise(any([b, a]));
    expect(anyResult).toBe(1);

    await expect(toNativePromise(race([b, a]))).rejects.toThrowError('b');
  });

  it('builds async exception hierarchy', () => {
    const e1 = new AsyncError('a');
    const e2 = new TimeoutError();
    const e3 = new CallCancelledError();
    expect(e1.name).toBe('AsyncError');
    expect(e2.name).toBe('TimeoutError');
    expect(e3.name).toBe('CallCancelledError');
    expect(e2).toBeInstanceOf(AsyncError);
    expect(e3).toBeInstanceOf(AsyncError);
  });
});
