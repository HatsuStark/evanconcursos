import { describe, expect, it, vi } from 'vitest';
import { hedged } from './hedge.ts';

const wait = <T>(ms: number, v: T, fail = false) => new Promise<T>((res, rej) => setTimeout(() => (fail ? rej(new Error(String(v))) : res(v)), ms));

describe('hedged', () => {
  it('não manda a segunda cópia quando a primeira chega a tempo', async () => {
    const run = vi.fn(() => wait(5, 'a'));
    expect(await hedged(run, 50)).toBe('a');
    expect(run).toHaveBeenCalledTimes(1);
  });
  it('fica com a segunda cópia quando a primeira demora', async () => {
    let n = 0;
    const run = vi.fn(() => (n++ === 0 ? wait(200, 'lenta') : wait(5, 'rápida')));
    expect(await hedged(run, 20)).toBe('rápida');
    expect(run).toHaveBeenCalledTimes(2);
  });
  it('segue com a cópia que sobrou quando a outra falha', async () => {
    let n = 0;
    const run = () => (n++ === 0 ? wait(40, 'ok') : wait(1, 'erro', true));
    expect(await hedged(run, 10)).toBe('ok');
  });
  it('falha quando todas falham', async () => {
    await expect(hedged(() => wait(1, 'erro', true), 10)).rejects.toThrow('erro');
  });
});
