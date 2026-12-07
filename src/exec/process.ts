import childProcess from 'node:child_process';
import { NodeStream, StreamInterface } from '../stream/index.js';
import { ProcessState } from './enums.js';

export interface ProcessHandle {
  isValid(): boolean;
  getRegistryKey(): number;
}

export interface ProcessStatus {
  state: ProcessState;
  pid: number;
  exitCode: number;
  termSignal: number;
  stopSignal: number;
  command: string;
  isRunning(): boolean;
}

export class ProcessPipes {
  private stdin: StreamInterface | null = null;
  private stdout: StreamInterface | null = null;
  private stderr: StreamInterface | null = null;
  setStdin(stream: StreamInterface): void { this.stdin = stream; }
  setStdout(stream: StreamInterface): void { this.stdout = stream; }
  setStderr(stream: StreamInterface): void { this.stderr = stream; }
  getStdin(): StreamInterface | null { return this.stdin; }
  getStdout(): StreamInterface | null { return this.stdout; }
  getStderr(): StreamInterface | null { return this.stderr; }
  hasStdin(): boolean { return this.stdin !== null; }
  hasStdout(): boolean { return this.stdout !== null; }
  hasStderr(): boolean { return this.stderr !== null; }
  getPrimaryStream(): StreamInterface | null { return this.stdout ?? this.stdin; }
}

class ChildHandle implements ProcessHandle {
  constructor(private readonly id: number) {}
  isValid(): boolean { return this.id > 0; }
  getRegistryKey(): number { return this.id; }
}

export class ExecuteProcess {
  private readonly pipes = new ProcessPipes();
  private exitCode = 0;
  private running = true;
  private signal = 0;

  constructor(private readonly child: childProcess.ChildProcess, private readonly command: string) {
    if (child.stdin) this.pipes.setStdin(new NodeStream({ writable: child.stdin, uri: 'process:stdin' }));
    if (child.stdout) this.pipes.setStdout(new NodeStream({ readable: child.stdout, uri: 'process:stdout' }));
    if (child.stderr) this.pipes.setStderr(new NodeStream({ readable: child.stderr, uri: 'process:stderr' }));
    child.on('exit', (code, signal) => {
      this.running = false;
      this.exitCode = code ?? 0;
      this.signal = typeof signal === 'string' ? 15 : (signal ?? 0);
    });
  }

  getHandle(): ProcessHandle { return new ChildHandle(this.child.pid ?? 0); }
  getPipes(): ProcessPipes | null { return this.pipes; }
  getPrimaryStream(): StreamInterface | null { return this.pipes.getPrimaryStream(); }
  isRunning(): boolean { return this.running; }

  getStatus(): ProcessStatus {
    return {
      state: this.running ? ProcessState.Running : ProcessState.Exited,
      pid: this.child.pid ?? 0,
      exitCode: this.exitCode,
      termSignal: this.signal,
      stopSignal: 0,
      command: this.command,
      isRunning: () => this.running,
    };
  }

  kill(signal = 15): boolean {
    if (!this.running) return false;
    return this.child.kill(signal);
  }

  close(): number {
    this.pipes.getStdin()?.close();
    this.pipes.getStdout()?.close();
    this.pipes.getStderr()?.close();
    return this.exitCode;
  }
}
