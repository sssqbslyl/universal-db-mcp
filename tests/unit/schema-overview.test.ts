import { describe, it, expect } from 'vitest';
import { toSchemaOverview } from '../../src/mcp/schema-overview';
import type { SchemaInfo } from '../../src/types/adapter';

const schema: SchemaInfo = {
  databaseType: 'postgres',
  databaseName: 'demo',
  version: '16',
  tables: [
    {
      name: 'users',
      comment: '用户表',
      columns: [
        { name: 'id', type: 'integer', nullable: false, comment: '主键' },
        { name: 'name', type: 'text', nullable: true },
      ],
      primaryKeys: ['id'],
      indexes: [{ name: 'users_name_idx', columns: ['name'], unique: false }],
      estimatedRows: 10,
    },
    {
      name: 'analytics.events',
      schema: 'analytics',
      columns: [{ name: 'id', type: 'bigint', nullable: false }],
      primaryKeys: ['id'],
    },
  ],
  relationships: [
    {
      fromTable: 'analytics.events',
      fromColumns: ['id'],
      toTable: 'users',
      toColumns: ['id'],
      type: 'many-to-one',
    },
  ],
};

describe('schema overview', () => {
  it('keeps only macro table info', () => {
    expect(toSchemaOverview(schema)).toEqual({
      databaseType: 'postgres',
      databaseName: 'demo',
      tableCount: 2,
      tables: [
        { name: 'users', comment: '用户表' },
        { name: 'analytics.events' },
      ],
    });
  });

  it('is smaller than the full schema payload', () => {
    const overview = JSON.stringify(toSchemaOverview(schema));
    const full = JSON.stringify(schema, null, 2);
    expect(overview.length).toBeLessThan(full.length);
  });
});
