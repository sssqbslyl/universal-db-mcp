import { describe, it, expect } from 'vitest';
import { normalizePgQueryResult } from '../../src/utils/pg-query-result';
import { formatQueryResult } from '../../src/mcp/query-format';

describe('pg query result normalization', () => {
  it('keeps a single statement result', () => {
    const result = normalizePgQueryResult({
      rows: [{ id: 1 }],
      rowCount: 1,
      command: 'SELECT',
      fields: [{ name: 'id', dataTypeID: 23 }],
    }, 12);

    expect(result.rows).toEqual([{ id: 1 }]);
    expect(result.affectedRows).toBe(1);
    expect(result.executionTime).toBe(12);
    expect(result.metadata?.command).toBe('SELECT');
    expect(result.metadata?.statements).toBeUndefined();
  });

  it('normalizes multi-statement migration results instead of dropping rows', () => {
    const result = normalizePgQueryResult([
      { rows: [], rowCount: null, command: 'SET', fields: [] },
      { rows: [], rowCount: null, command: 'BEGIN', fields: [] },
      { rows: [], rowCount: 1, command: 'INSERT', fields: [] },
      { rows: [], rowCount: 2, command: 'INSERT', fields: [] },
      { rows: [], rowCount: null, command: 'COMMIT', fields: [] },
    ], 20);

    expect(Array.isArray(result.rows)).toBe(true);
    expect(result.rows).toEqual([]);
    expect(result.affectedRows).toBe(3);
    expect(result.metadata?.statementCount).toBe(5);
    expect(result.metadata?.command).toBe('COMMIT');

    const kv = formatQueryResult(result, 'kv');
    expect(kv).toContain('# statements=5');
    expect(kv).toContain('#3 INSERT affectedRows=1');
    expect(kv).toContain('# write affectedRows=3');
    expect(kv).not.toContain('rows is not iterable');
  });

  it('returns rows from the last statement that produced data', () => {
    const result = normalizePgQueryResult([
      { rows: [], rowCount: 1, command: 'INSERT', fields: [] },
      {
        rows: [{ id: 9 }],
        rowCount: 1,
        command: 'SELECT',
        fields: [{ name: 'id', dataTypeID: 23 }],
      },
    ], 8);

    expect(result.rows).toEqual([{ id: 9 }]);
    const kv = formatQueryResult(result, 'kv');
    expect(kv).toContain('# statements=2');
    expect(kv).toContain('#2 SELECT rows=1');
    expect(kv).toContain('#1 id=9');
  });
});
