/**
 * MCP get_schema 默认概览投影
 */

import type { SchemaInfo } from '../types/adapter.js';

export interface SchemaOverviewTable {
  name: string;
  comment?: string;
}

export interface SchemaOverview {
  databaseType: SchemaInfo['databaseType'];
  databaseName: string;
  tableCount: number;
  tables: SchemaOverviewTable[];
}

export function toSchemaOverview(schema: SchemaInfo): SchemaOverview {
  return {
    databaseType: schema.databaseType,
    databaseName: schema.databaseName,
    tableCount: schema.tables.length,
    tables: schema.tables.map((table) => {
      const item: SchemaOverviewTable = { name: table.name };
      if (table.comment) {
        item.comment = table.comment;
      }
      return item;
    }),
  };
}
