import { ExecuteMode } from './enums.js';
import { ExecuteProcess } from './process.js';

export class ExecuteResponse {
  constructor(
    private readonly exitCode: number,
    private readonly stdout: string,
    private readonly stderr: string,
    private readonly mode: ExecuteMode,
    private readonly process: ExecuteProcess | null = null,
  ) {}

  getExitCode(): number { return this.exitCode; }
  getStdout(): string { return this.stdout; }
  getStderr(): string { return this.stderr; }
  getProcess(): ExecuteProcess | null { return this.process; }
  getMode(): ExecuteMode { return this.mode; }
  isSuccess(): boolean { return this.exitCode === 0; }
  hasProcessControl(): boolean { return this.process !== null; }
}
