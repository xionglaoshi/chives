import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { availableFundId, fundBotPaths } from '../src/bots/fund-paths.js';
import { WaveFund } from '../src/strategies/fund.js';

it('allocates the first available clone suffix without interpreting a publisher as a path', () => {
  const reserved = new Set(['value_fund', 'value_fund2', 'value_fund4']);
  expect(availableFundId('value_fund2', id => reserved.has(id))).toBe('value_fund3');
  for (const id of ['../value_fund', 'value_fund@chives', 'value_fund1']) {
    expect(() => fundBotPaths(tmpdir(), id)).toThrow();
  }
  const longId = 'a'.repeat(27) + '_fund';
  expect(availableFundId(longId, id => id === longId)).toBe('a'.repeat(26) + '_fund2');
});

it('reopens a migrated ledger in the Bot directory without changing persisted account bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'chives-fund-paths-'));
  try {
    const id = 'value_fund2';
    const legacy = new WaveFund(root, root, id, 'value');
    legacy.change('clone', new Date('2026-12-10T10:00:00Z'));
    const previous = legacy.report();
    const paths = fundBotPaths(root, id);
    cpSync(legacy.directory, paths.fund, { recursive: true });
    const restored = new WaveFund(root, root, id, 'value', false, undefined, previous.id!, paths.fund);
    expect(restored.report()).toEqual(previous);
    expect(readFileSync(join(paths.fund, 'account.json'))).toEqual(readFileSync(join(legacy.directory, 'account.json')));
    expect(() => restored.change('clone', new Date())).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
