export class AsyncError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AsyncError';
  }
}

export class TimeoutError extends AsyncError {
  constructor(message = 'timeout') {
    super(message);
    this.name = 'TimeoutError';
  }
}

export class CallCancelledError extends AsyncError {
  constructor(message = 'call cancelled') {
    super(message);
    this.name = 'CallCancelledError';
  }
}
