import { describe, expect, it } from 'vitest';
import * as root from './index.js';

describe('root exports', () => {
  it('re-exports top-level modules', () => {
    expect(typeof root.Client).toBe('function');
    expect(typeof root.Server).toBe('function');
    expect(typeof root.TransportPromise).toBe('function');
    expect(typeof root.stream.NodeStream).toBe('function');
    expect(typeof root.fs.Path).toBe('function');
    expect(typeof root.ufsr.UfsrFs).toBe('function');
    expect(typeof root.exec.Execute).toBe('function');
  });
});
