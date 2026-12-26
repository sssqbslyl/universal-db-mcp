/**
 * MCP 查询结果格式化
 * 默认稀疏 KV，可选 JSON
 */

import type { QueryResult } from '../types/adapter.js';

export type QueryOutputFormat = 'kv' | 'json';

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function formatQueryResult(
  result: QueryResult,
  format: QueryOutputFormat = 'kv'
): string {
  if (format === 'json') {
    return JSON.stringify(result);
  }
  return formatSparseKv(result);
}

export function formatSparseKv(result: QueryResult): string {
  const fields = readFieldNames(result);
  const duplicate = findDuplicateName(fields);
  if (duplicate) {
    return `# Error: duplicate column "${duplicate}". Use SQL aliases.`;
  }

  const columns = collectColumns(result.rows, fields);
  const lines: string[] = [];

  if (columns.length > 0) {
    lines.push(`# Schema: ${columns.join(', ')} (omitted fields = NULL)`);
  }

  const isWrite = isWriteResult(result);
  if (result.rows.length === 0) {
    if (isWrite) {
      lines.push(formatWriteMeta(result));
    } else {
      lines.push('# rows=0');
    }
    return lines.join('\n');
  }

  result.rows.forEach((row, index) => {
    lines.push(formatRow(index + 1, row, columns));
  });

  if (isWrite) {
    lines.push(formatWriteMeta(result));
  }

  return lines.join('\n');
}

function readFieldNames(result: QueryResult): string[] {
  const raw = result.metadata?.fields;
  if (!Array.isArray(raw)) {
    return [];
  }

  return raw
    .map((field) => {
      if (typeof field === 'string') return field;
      if (field && typeof field === 'object' && 'name' in field) {
        const name = (field as { name?: unknown }).name;
        return typeof name === 'string' ? name : '';
      }
      return '';
    })
    .filter((name) => name.length > 0);
}

function findDuplicateName(names: string[]): string | undefined {
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) return name;
    seen.add(name);
  }
  return undefined;
}

function collectColumns(rows: Record<string, unknown>[], fields: string[]): string[] {
  const columns: string[] = [];
  const seen = new Set<string>();

  const add = (name: string) => {
    if (!seen.has(name)) {
      seen.add(name);
      columns.push(name);
    }
  };

  for (const name of fields) add(name);
  for (const row of rows) {
    for (const name of Object.keys(row)) add(name);
  }

  return columns;
}

function formatRow(index: number, row: Record<string, unknown>, columns: string[]): string {
  const parts = [`#${index}`];

  for (const column of columns) {
    if (!(column in row)) continue;
    const value = row[column];
    if (value === null || value === undefined) continue;
    parts.push(`${formatKey(column)}=${formatValue(value)}`);
  }

  return parts.join(' ');
}

function formatKey(key: string): string {
  return IDENT_RE.test(key) ? key : JSON.stringify(key);
}

function formatValue(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'string') {
    return needsQuotes(value) ? JSON.stringify(value) : value;
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) {
    return JSON.stringify(value.toString('base64'));
  }
  if (ArrayBuffer.isView(value)) {
    return JSON.stringify(Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64'));
  }

  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify(String(value));
  }
}

function needsQuotes(value: string): boolean {
  if (value.length === 0) return true;
  if (value === 'NULL' || value === 'true' || value === 'false') return true;
  if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(value)) return true;
  return /[\s="'\\]/.test(value) || value.includes('\n') || value.includes('\r');
}

function isWriteResult(result: QueryResult): boolean {
  const command = result.metadata?.command;
  if (typeof command === 'string') {
    return /^(INSERT|UPDATE|DELETE|REPLACE|MERGE)$/i.test(command);
  }

  const hasFields = Array.isArray(result.metadata?.fields) && result.metadata.fields.length > 0;
  return typeof result.affectedRows === 'number' && result.rows.length === 0 && !hasFields;
}

function formatWriteMeta(result: QueryResult): string {
  const parts = ['# write'];
  if (typeof result.affectedRows === 'number') {
    parts.push(`affectedRows=${result.affectedRows}`);
  }

  const metadata = result.metadata || {};
  for (const key of ['insertId', 'changedRows', 'lastInsertRowid'] as const) {
    const value = metadata[key];
    if (value !== undefined && value !== null) {
      parts.push(`${key}=${formatValue(value)}`);
    }
  }

  return parts.join(' ');
}
