/**
 * PostgreSQL 系 Schema 查询 SQL
 */

export async function queryPgColumns(
  query: (sql: string) => Promise<{ rows: any[] }>
): Promise<any[]> {
  try {
    const result = await query(PG_COLUMNS_WITH_COMMENT_SQL);
    return result.rows;
  } catch (error) {
    console.error(
      '获取字段注释失败，回退到无注释列信息:',
      error instanceof Error ? error.message : String(error)
    );
    const result = await query(PG_COLUMNS_SQL);
    return result.rows;
  }
}

export const PG_COLUMNS_SQL = `
  SELECT
    c.table_schema,
    c.table_name,
    c.column_name,
    c.data_type,
    c.is_nullable,
    c.column_default,
    c.character_maximum_length,
    c.numeric_precision,
    c.numeric_scale,
    c.ordinal_position
  FROM information_schema.columns c
  JOIN information_schema.tables t
    ON c.table_schema = t.table_schema AND c.table_name = t.table_name
  WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
    AND t.table_type = 'BASE TABLE'
  ORDER BY c.table_schema, c.table_name, c.ordinal_position
`;

export const PG_COLUMNS_WITH_COMMENT_SQL = `
  SELECT
    c.table_schema,
    c.table_name,
    c.column_name,
    c.data_type,
    c.is_nullable,
    c.column_default,
    c.character_maximum_length,
    c.numeric_precision,
    c.numeric_scale,
    c.ordinal_position,
    col_description(cls.oid, attr.attnum) AS column_comment
  FROM information_schema.columns c
  JOIN information_schema.tables t
    ON c.table_schema = t.table_schema AND c.table_name = t.table_name
  LEFT JOIN pg_catalog.pg_namespace nsp
    ON nsp.nspname = c.table_schema
  LEFT JOIN pg_catalog.pg_class cls
    ON cls.relnamespace = nsp.oid
   AND cls.relname = c.table_name
   AND cls.relkind IN ('r', 'p', 'v', 'm', 'f')
  LEFT JOIN pg_catalog.pg_attribute attr
    ON attr.attrelid = cls.oid
   AND attr.attname = c.column_name
   AND attr.attnum > 0
   AND NOT attr.attisdropped
  WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
    AND t.table_type = 'BASE TABLE'
  ORDER BY c.table_schema, c.table_name, c.ordinal_position
`;
