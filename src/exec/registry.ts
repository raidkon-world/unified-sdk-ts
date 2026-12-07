import { ExecuteResponse } from './response.js';

export interface ExecuteSpec {
  raw: string;
  argv: string[] | null;
  shell: string;
  isPipeline: boolean;
  isCompound: boolean;
}

export interface Option {
  mode?: number;
  stdoutPrint?: boolean;
  stderrPrint?: boolean;
  captureStdout?: boolean;
  captureStderr?: boolean;
  controlExecute?: boolean;
  stdinPipe?: boolean;
  wait?: boolean;
  mergeStderrToStdout?: boolean;
  cwd?: string | null;
  env?: Record<string, string> | null;
  timeoutSeconds?: number | null;
  priority?: number | null;
}

export class ExecuteRegisterResult {
  constructor(
    public readonly captured: boolean,
    public readonly spec: ExecuteSpec | null = null,
    public readonly option: Option | null = null,
    public readonly response: ExecuteResponse | null = null,
  ) {}

  static pass(): ExecuteRegisterResult { return new ExecuteRegisterResult(false); }
  static with(spec?: ExecuteSpec, option?: Option): ExecuteRegisterResult {
    return new ExecuteRegisterResult(false, spec ?? null, option ?? null);
  }
  static intercepted(response: ExecuteResponse): ExecuteRegisterResult {
    return new ExecuteRegisterResult(true, null, null, response);
  }
}

export interface ExecuteRegistry {
  prepareCommand(spec: ExecuteSpec, option: Option): ExecuteRegisterResult;
  dispatchedCommand(spec: ExecuteSpec, option: Option, pipes: unknown): void;
}

export class ChainExecuteRegistry implements ExecuteRegistry {
  constructor(private readonly registries: ExecuteRegistry[]) {}

  prepareCommand(spec: ExecuteSpec, option: Option): ExecuteRegisterResult {
    let currentSpec = spec;
    let currentOption = option;
    for (const registry of this.registries) {
      const state = registry.prepareCommand(currentSpec, currentOption);
      if (state.captured && state.response) return state;
      if (state.spec) currentSpec = state.spec;
      if (state.option) currentOption = { ...currentOption, ...state.option };
    }
    return ExecuteRegisterResult.with(currentSpec, currentOption);
  }

  dispatchedCommand(spec: ExecuteSpec, option: Option, pipes: unknown): void {
    for (const registry of this.registries) {
      registry.dispatchedCommand(spec, option, pipes);
    }
  }
}

export const executeRegistries: ExecuteRegistry[] = [];
export function registerExecuteRegistry(registry: ExecuteRegistry): void {
  executeRegistries.push(registry);
}
