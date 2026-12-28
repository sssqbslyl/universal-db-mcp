import { describe, it, expect } from 'vitest';
import { formatQueryResult, formatSparseKv } from '../../src/mcp/query-format';
import type { QueryResult } from '../../src/types/adapter';

describe('query format', () => {
  const sample: QueryResult = {
    rows: [
      { id: 101, name: '张三', dept: '核心研发部', title: '高级工程师', note: null },
      { id: 102, name: '李四', dept: '核心研发部', title: null, note: null },
      { id: 103, name: '王五', dept: '核心研发部', title: '高级工程师', note: '负责网关' },
    ],
    metadata: {
      fields: [
        { name: 'id' },
        { name: 'name' },
        { name: 'dept' },
        { name: 'title' },
        { name: 'note' },
      ],
    },
  };

  it('omits NULL fields and keeps schema', () => {
    const text = formatSparseKv(sample);
    expect(text).toBe([
      '# Schema: id, name, dept, title, note (omitted fields = NULL)',
      '#1 id=101 name=张三 dept=核心研发部 title=高级工程师',
      '#2 id=102 name=李四 dept=核心研发部',
      '#3 id=103 name=王五 dept=核心研发部 title=高级工程师 note=负责网关',
    ].join('\n'));
  });

  it('keeps zero, false, empty string and literal NULL', () => {
    const text = formatSparseKv({
      rows: [{ n: 0, ok: false, empty: '', label: 'NULL', missing: null }],
    });
    expect(text).toContain('n=0');
    expect(text).toContain('ok=false');
    expect(text).toContain('empty=""');
    expect(text).toContain('label="NULL"');
    expect(text).not.toContain('missing=');
  });

  it('keeps all-NULL rows and all-NULL columns', () => {
    const text = formatSparseKv({
      rows: [
        { id: 1, note: null },
        { id: null, note: null },
      ],
      metadata: { fields: [{ name: 'id' }, { name: 'note' }] },
    });
    expect(text).toContain('# Schema: id, note (omitted fields = NULL)');
    expect(text).toContain('#1 id=1');
    expect(text).toContain('#2');
    expect(text.split('\n')[2]).toBe('#2');
  });

  it('quotes values with spaces or special characters', () => {
    const text = formatSparseKv({
      rows: [{ 'full name': 'a b', note: 'x=y', line: 'a\nb' }],
    });
    expect(text).toContain('"full name"="a b"');
    expect(text).toContain('note="x=y"');
    expect(text).toContain('line="a\\nb"');
  });

  it('marks empty query results', () => {
    const text = formatSparseKv({
      rows: [],
      metadata: { fields: [{ name: 'id' }, { name: 'name' }] },
    });
    expect(text).toBe('# Schema: id, name (omitted fields = NULL)\n# rows=0');
  });

  it('does not treat empty PostgreSQL SELECT as a write', () => {
    const text = formatSparseKv({
      rows: [],
      affectedRows: 0,
      metadata: {
        command: 'SELECT',
        fields: [{ name: 'id' }, { name: 'note' }],
      },
    });
    expect(text).toBe('# Schema: id, note (omitted fields = NULL)\n# rows=0');
  });

  it('keeps write metadata', () => {
    const text = formatSparseKv({
      rows: [],
      affectedRows: 2,
      metadata: { insertId: 9, changedRows: 2 },
    });
    expect(text).toBe('# write affectedRows=2 insertId=9 changedRows=2');
  });

  it('asks for aliases when column names repeat', () => {
    const text = formatSparseKv({
      rows: [{ id: 1 }],
      metadata: { fields: [{ name: 'id' }, { name: 'id' }] },
    });
    expect(text).toContain('duplicate column "id"');
    expect(text).toContain('SQL aliases');
  });

  it('returns compact JSON when requested', () => {
    const json = formatQueryResult(sample, 'json');
    expect(json).toBe(JSON.stringify(sample));
    expect(json.includes('\n')).toBe(false);
  });

  it('does not throw when rows is missing', () => {
    const text = formatSparseKv({ rows: undefined as unknown as QueryResult['rows'] });
    expect(text).toBe('# rows=0');
  });

  it('summarizes multi-statement write results', () => {
    const text = formatSparseKv({
      rows: [],
      affectedRows: 2,
      metadata: {
        command: 'COMMIT',
        statementCount: 3,
        statements: [
          { command: 'BEGIN', affectedRows: 0, rowCount: 0 },
          { command: 'INSERT', affectedRows: 2, rowCount: 0 },
          { command: 'COMMIT', affectedRows: 0, rowCount: 0 },
        ],
      },
    });
    expect(text).toContain('# statements=3');
    expect(text).toContain('#2 INSERT affectedRows=2');
    expect(text).toContain('# write affectedRows=2');
  });

  it('uses fewer characters than pretty JSON for sparse rows', () => {
    const kv = formatSparseKv(sample);
    const pretty = JSON.stringify(sample, null, 2);
    expect(kv.length).toBeLessThan(pretty.length);
  });
});
