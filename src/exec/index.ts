import childProcess from 'node:child_process';
import { CommandError, TimeoutError } from './exceptions.js';
import { ExecuteMode, SchedulerPriority } from './enums.js';
import { ExecuteProcess } from './process.js';
import { Option, ExecuteSpec, ExecuteRegisterResult, executeRegistries } from './registry.js';
import { ExecuteResponse } from './response.js';

export class ExecuteSpecCompiler {
  static fromString(raw: string): ExecuteSpec {
    const shell = raw.trim();
    return {
      raw,
      argv: shell.includes('|') || shell.includes('&&') || shell.includes('||') ? null : shell.split(/\s+/).filter(Boolean),
      shell,
      isPipeline: shell.includes('|'),
      isCompound: shell.includes('&&') || shell.includes('||') || shell.includes(';'),
    };
  }

  static fromArgv(argv: string[]): ExecuteSpec {
    if (argv.length === 0) throw new CommandError('argv must not be empty');
    return {
      raw: argv.join(' '),
      argv: [...argv],
      shell: argv.map((x) => JSON.stringify(x)).join(' '),
      isPipeline: false,
      isCompound: false,
    };
  }
}

function mergeOption(option?: Option): Required<Option> {
  return {
    mode: option?.mode ?? ExecuteMode.Shell,
    stdoutPrint: option?.stdoutPrint ?? false,
    stderrPrint: option?.stderrPrint ?? false,
    captureStdout: option?.captureStdout ?? true,
    captureStderr: option?.captureStderr ?? false,
    controlExecute: option?.controlExecute ?? false,
    stdinPipe: option?.stdinPipe ?? false,
    wait: option?.wait ?? true,
    mergeStderrToStdout: option?.mergeStderrToStdout ?? false,
    cwd: option?.cwd ?? null,
    env: option?.env ?? null,
    timeoutSeconds: option?.timeoutSeconds ?? null,
    priority: option?.priority ?? null,
  };
}

export class Execute {
  private spec: ExecuteSpec | null = null;
  private lastResponse: ExecuteResponse | null = null;
  private process: ExecuteProcess | null = null;

  constructor(private option: Option = {}) {}
  static of(spec: ExecuteSpec, option?: Option): Execute { return new Execute(option).setSpec(spec); }
  static with(option?: Option): Execute { return new Execute(option); }
  static run(spec: ExecuteSpec, option?: Option): ExecuteResponse { return Execute.of(spec, option).execute(); }
  static setHostPriority(_priority: SchedulerPriority): boolean { return true; }
  setSpec(spec: ExecuteSpec): Execute { this.spec = spec; return this; }
  getSpec(): ExecuteSpec | null { return this.spec; }
  getLastResponse(): ExecuteResponse | null { return this.lastResponse; }
  getProcess(): ExecuteProcess | null { return this.process; }

  execute(): ExecuteResponse {
    if (!this.spec) throw new CommandError('execute spec is not set');
    let spec = this.spec;
    let option = mergeOption(this.option);

    for (const registry of executeRegistries) {
      const state = registry.prepareCommand(spec, option);
      if (state.captured && state.response) {
        this.lastResponse = state.response;
        return state.response;
      }
      if (state.spec) spec = state.spec;
      if (state.option) option = { ...option, ...state.option };
    }

    if (option.mode === ExecuteMode.Direct && (!spec.argv || spec.argv.length === 0)) {
      throw new CommandError('direct mode requires argv');
    }

    if (option.wait) {
      const sync = childProcess.spawnSync(
        option.mode === ExecuteMode.Direct ? (spec.argv as string[])[0] : spec.shell,
        option.mode === ExecuteMode.Direct ? (spec.argv as string[]).slice(1) : [],
        {
          shell: option.mode === ExecuteMode.Shell,
          cwd: option.cwd ?? undefined,
          env: option.env ? { ...process.env, ...option.env } : process.env,
          timeout: option.timeoutSeconds !== null ? option.timeoutSeconds * 1000 : undefined,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );

      let stdout = option.captureStdout ? (sync.stdout ?? '') : '';
      let stderr = option.captureStderr ? (sync.stderr ?? '') : '';
      if (option.stdoutPrint && sync.stdout) process.stdout.write(String(sync.stdout));
      if (option.stderrPrint && sync.stderr) process.stderr.write(String(sync.stderr));
      if (option.mergeStderrToStdout && sync.stderr) stdout += String(sync.stderr);

      if (sync.error && (sync.error as NodeJS.ErrnoException).code === 'ETIMEDOUT') {
        throw new TimeoutError(`process timeout after ${option.timeoutSeconds}s`);
      }

      const response = new ExecuteResponse(sync.status ?? 1, stdout, stderr, option.mode as ExecuteMode, null);
      this.lastResponse = response;
      return response;
    }

    const child = childProcess.spawn(
      option.mode === ExecuteMode.Direct ? (spec.argv as string[])[0] : spec.shell,
      option.mode === ExecuteMode.Direct ? (spec.argv as string[]).slice(1) : [],
      {
        shell: option.mode === ExecuteMode.Shell,
        cwd: option.cwd ?? undefined,
        env: option.env ? { ...process.env, ...option.env } : process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );

    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (buf) => {
      const text = String(buf);
      if (option.captureStdout) stdout += text;
      if (option.stdoutPrint) process.stdout.write(text);
    });
    child.stderr?.on('data', (buf) => {
      const text = String(buf);
      if (option.captureStderr) stderr += text;
      if (option.stderrPrint) process.stderr.write(text);
      if (option.mergeStderrToStdout) stdout += text;
    });

    this.process = option.controlExecute ? new ExecuteProcess(child, spec.raw) : null;
    if (this.process) {
      for (const registry of executeRegistries) registry.dispatchedCommand(spec, option, this.process.getPipes());
    }

    if (!option.wait && this.process) {
      const response = new ExecuteResponse(0, stdout, stderr, option.mode as ExecuteMode, this.process);
      this.lastResponse = response;
      return response;
    }
    const response = new ExecuteResponse(0, stdout, stderr, option.mode as ExecuteMode, this.process);
    this.lastResponse = response;
    return response;
  }
}

export { ExecuteResponse } from './response.js';
export { ExecuteProcess, ProcessPipes } from './process.js';
export { ExecuteRegisterResult, registerExecuteRegistry, ChainExecuteRegistry } from './registry.js';
export { ExecuteMode, ProcessState, SchedulerPriority } from './enums.js';
export { ExecError, CommandError, TimeoutError } from './exceptions.js';
export type { ExecuteSpec, Option } from './registry.js';
