export class ExecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExecError';
  }
}

export class CommandError extends ExecError {
  constructor(message: string) {
    super(message);
    this.name = 'CommandError';
  }
}

export class TimeoutError extends ExecError {
  constructor(message: string) {
    super(message);
    this.name = 'TimeoutError';
  }
}
