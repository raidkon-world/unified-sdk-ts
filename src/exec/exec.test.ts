import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  CommandError,
  ExecError,
  Execute,
  ExecuteMode,
  ExecuteRegisterResult,
  ExecuteResponse,
  ExecuteSpecCompiler,
  ProcessState,
  SchedulerPriority,
  TimeoutError,
} from './index.js';
import { executeRegistries, registerExecuteRegistry, ChainExecuteRegistry } from './registry.js';

describe('exec module', () => {
  beforeEach(() => {
    executeRegistries.splice(0, executeRegistries.length);
  });

  it('exports enums and errors', () => {
    expect(ExecuteMode.Shell).toBe(1);
    expect(ProcessState.Unknown).toBe(0);
    expect(SchedulerPriority.Normal).toBe(0);
    expect(new CommandError('x')).toBeInstanceOf(ExecError);
    expect(new TimeoutError('x')).toBeInstanceOf(ExecError);
  });

  it('compiles execute specs and validates argv', () => {
    const s1 = ExecuteSpecCompiler.fromString('echo hello');
    expect(s1.argv).toEqual(['echo', 'hello']);
    expect(s1.isPipeline).toBe(false);
    expect(s1.isCompound).toBe(false);

    const s2 = ExecuteSpecCompiler.fromString('a | b && c');
    expect(s2.argv).toBeNull();
    expect(s2.isPipeline).toBe(true);
    expect(s2.isCompound).toBe(true);

    const s3 = ExecuteSpecCompiler.fromArgv(['echo', 'ok']);
    expect(s3.argv).toEqual(['echo', 'ok']);
    expect(s3.shell).toContain('"echo"');
    expect(() => ExecuteSpecCompiler.fromArgv([])).toThrowError(CommandError);
  });

  it('runs shell command and returns response helpers', () => {
    const response = Execute.run(ExecuteSpecCompiler.fromString('echo hello'));
    expect(response).toBeInstanceOf(ExecuteResponse);
    expect(response.getExitCode()).toBe(0);
    expect(response.isSuccess()).toBe(true);
    expect(response.getStdout()).toContain('hello');
    expect(response.getStdout().split('\n')).toContain('hello');
    expect(response.getMode()).toBe(ExecuteMode.Shell);
    expect(response.getProcess()).toBeNull();
    expect(response.hasProcessControl()).toBe(false);
  });

  it('supports direct mode and enforces argv requirement', () => {
    const direct = Execute.run(
      ExecuteSpecCompiler.fromArgv(['node', '-e', 'process.stdout.write("d")']),
      { mode: ExecuteMode.Direct, captureStdout: true },
    );
    expect(direct.getStdout()).toBe('d');

    const ex = Execute.with({ mode: ExecuteMode.Direct });
    ex.setSpec(ExecuteSpecCompiler.fromString('echo x && echo y'));
    expect(() => ex.execute()).toThrowError(CommandError);
  });

  it('supports registry interception and command mutation', () => {
    const dispatched = vi.fn();
    registerExecuteRegistry({
      prepareCommand(spec, option) {
        if (spec.raw.includes('intercept')) {
          return ExecuteRegisterResult.intercepted(
            new ExecuteResponse(0, 'intercepted', '', ExecuteMode.Shell, null),
          );
        }
        return ExecuteRegisterResult.with(
          ExecuteSpecCompiler.fromString('echo changed'),
          { ...option, captureStdout: true },
        );
      },
      dispatchedCommand: dispatched,
    });

    const intercept = Execute.run(ExecuteSpecCompiler.fromString('intercept me'));
    expect(intercept.getStdout()).toBe('intercepted');

    const changed = Execute.run(ExecuteSpecCompiler.fromString('echo original'), {
      controlExecute: true,
      wait: false,
      captureStdout: true,
    });
    expect(dispatched).toHaveBeenCalled();
    expect(changed.getProcess()).not.toBeNull();
    changed.getProcess()?.kill();

    expect(ExecuteRegisterResult.pass().captured).toBe(false);
  });

  it('supports process control and status APIs', async () => {
    const response = Execute.run(
      ExecuteSpecCompiler.fromArgv(['node', '-e', 'setTimeout(() => process.exit(0), 200)']),
      {
        mode: ExecuteMode.Direct,
        controlExecute: true,
        wait: false,
        captureStdout: true,
        stdinPipe: true,
      },
    );
    const processCtl = response.getProcess();
    expect(processCtl).not.toBeNull();
    expect(response.hasProcessControl()).toBe(true);
    const process = processCtl!;
    expect(process.getHandle().isValid()).toBe(true);
    expect(process.getHandle().getRegistryKey()).toBeGreaterThan(0);
    expect(process.getPipes()?.hasStdin()).toBe(true);
    expect(process.getPipes()?.hasStdout()).toBe(true);
    expect(process.getPipes()?.hasStderr()).toBe(true);
    expect(process.getPrimaryStream()).not.toBeNull();
    process.getPipes()?.getStdin()?.write('ignored');
    expect(process.isRunning()).toBe(true);
    const s1 = process.getStatus();
    expect(s1.state).toBe(ProcessState.Running);
    expect(s1.isRunning()).toBe(true);
    await new Promise((r) => setTimeout(r, 250));
    const s2 = process.getStatus();
    expect(s2.state).toBe(ProcessState.Exited);
    expect(process.kill()).toBe(false);
    process.close();
  });

  it('captures stderr and merges when configured', () => {
    const spec = ExecuteSpecCompiler.fromArgv([
      'node',
      '-e',
      'process.stderr.write("err"); process.stdout.write("out")',
    ]);
    const merged = Execute.run(spec, {
      mode: ExecuteMode.Direct,
      captureStdout: true,
      captureStderr: true,
      mergeStderrToStdout: true,
    });
    expect(merged.getStdout()).toContain('out');
    expect(merged.getStdout()).toContain('err');
    expect(merged.getStderr()).toContain('err');
  });

  it('times out long-running process', () => {
    const exec = Execute.with({
      mode: ExecuteMode.Direct,
      timeoutSeconds: 0.01,
    }).setSpec(ExecuteSpecCompiler.fromArgv(['node', '-e', 'setTimeout(() => {}, 500)']));
    expect(() => exec.execute()).toThrowError(TimeoutError);
  });

  it('handles async spawn stderr hooks without waiting', async () => {
    const spec = ExecuteSpecCompiler.fromArgv([
      'node',
      '-e',
      'process.stderr.write("async-err"); setTimeout(() => process.exit(0), 50)',
    ]);
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const response = Execute.run(spec, {
      mode: ExecuteMode.Direct,
      wait: false,
      controlExecute: true,
      captureStderr: true,
      stderrPrint: true,
      mergeStderrToStdout: true,
      captureStdout: true,
    });
    await new Promise((r) => setTimeout(r, 120));
    expect(stderrSpy).toHaveBeenCalled();
    stderrSpy.mockRestore();
    response.getProcess()?.kill();
    response.getProcess()?.close();
  });

  it('returns immediately when wait is false without process control', () => {
    const response = Execute.run(
      ExecuteSpecCompiler.fromArgv(['node', '-e', 'setTimeout(() => {}, 200)']),
      { mode: ExecuteMode.Direct, wait: false, controlExecute: false },
    );
    expect(response.getProcess()).toBeNull();
    expect(response.getExitCode()).toBe(0);
  });

  it('exposes last response and host priority API', () => {
    const execute = Execute.with();
    execute.setSpec(ExecuteSpecCompiler.fromString('echo done'));
    const response = execute.execute();
    expect(execute.getSpec()).not.toBeNull();
    expect(execute.getLastResponse()).toBe(response);
    expect(execute.getProcess()).toBeNull();
    expect(Execute.setHostPriority(SchedulerPriority.Highest)).toBe(true);
  });

  it('ChainExecuteRegistry chains hooks and dispatches', () => {
    const dispatched = vi.fn();
    const chain = new ChainExecuteRegistry([{
      prepareCommand: () => ExecuteRegisterResult.with(ExecuteSpecCompiler.fromString('echo chained')),
      dispatchedCommand: dispatched,
    }]);
    const result = chain.prepareCommand(ExecuteSpecCompiler.fromString('echo x'), {});
    expect(result.spec?.shell).toContain('chained');
    chain.dispatchedCommand(ExecuteSpecCompiler.fromString('echo x'), {}, {});
    expect(dispatched).toHaveBeenCalled();
  });
});
