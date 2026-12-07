export interface PromiseInterface<T> {
  isPending(): boolean;
  isFulfilled(): boolean;
  isRejected(): boolean;
  data(): T;
  error(): Error;
}

export interface CallPromiseInterface<T = unknown> extends PromiseInterface<T> {
  cancel(): void;
}

export type PromiseSettledResult<T> =
  | { status: 'fulfilled'; value: T }
  | { status: 'rejected'; reason: Error };
