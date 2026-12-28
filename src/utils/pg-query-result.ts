/**
 * 规范化 pg 驱动查询结果。
 * 单条语句返回 QueryResult；多条语句返回 QueryResult[]。
 */

import type { QueryResult } from '../types/adapter.js';

export interface PgFieldLike {
  name: string;
  dataTypeID?: number;
}

export interface PgResultLike {
  rows?: unknown;
  rowCount?: number | null;
  command?: string;
  fields?: PgFieldLike[];
}

export interface PgStatementSummary {
  command?: string;
  affectedRows: number;
  rowCount: number;
}

function mapFields(fields?: PgFieldLike[]): Array<{ name: string; dataTypeID?: number }> | undefined {
  if (!fields) return undefined;
  return fields.map((field) => ({
    name: field.name,
    dataTypeID: field.dataTypeID,
  }));
}

function mapSingleResult(result: PgResultLike, executionTime?: number): QueryResult {
  const rows = Array.isArray(result.rows) ? result.rows as Record<string, unknown>[] : [];

  return {
    rows,
    affectedRows: result.rowCount || 0,
    executionTime,
    metadata: {
      command: result.command,
      fields: mapFields(result.fields),
    },
  };
}

/**
 * 将 pg 单结果或多结果统一成 MCP QueryResult
 */
export function normalizePgQueryResult(
  result: PgResultLike | PgResultLike[],
  executionTime: number
): QueryResult {
  if (!Array.isArray(result)) {
    return mapSingleResult(result, executionTime);
  }

  const mapped = result.map((item) => mapSingleResult(item));
  const statements: PgStatementSummary[] = mapped.map((item) => ({
    command: typeof item.metadata?.command === 'string' ? item.metadata.command : undefined,
    affectedRows: item.affectedRows || 0,
    rowCount: item.rows.length,
  }));

  const lastWithRows = [...mapped].reverse().find((item) => item.rows.length > 0);
  const last = mapped[mapped.length - 1];
  const chosen = lastWithRows ?? last;
  const affectedRows = statements.reduce((sum, item) => sum + item.affectedRows, 0);

  return {
    rows: chosen?.rows ?? [],
    affectedRows,
    executionTime,
    metadata: {
      command: last?.metadata?.command,
      fields: chosen?.metadata?.fields,
      statementCount: statements.length,
      statements,
    },
  };
}
