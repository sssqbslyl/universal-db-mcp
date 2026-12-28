import { describe, it, expect } from 'vitest';
import { getSqlStatementsForCheck, splitSqlStatements, stripSqlLiterals } from '../../src/utils/sql-text';

const ERP_MENU_SQL = `
SET client_encoding TO 'UTF8';
BEGIN;
INSERT INTO dsp_portal.sys_menu (menu_name) SELECT 'ERP集成' WHERE NOT EXISTS (SELECT 1);
WITH erp_menus AS (SELECT 1 AS menu_id)
INSERT INTO dsp_portal.sys_role_menu (role_id, menu_id)
SELECT 1, menu_id FROM erp_menus;
COMMIT;
`;

describe('sql text', () => {
  it('splits statements and ignores semicolons inside strings and comments', () => {
    const sql = `
      -- header; still comment
      SET client_encoding TO 'UTF8';
      INSERT INTO t(note) VALUES ('a;b');
      /* block; comment */
      SELECT "a;b" FROM t;
    `;
    const statements = splitSqlStatements(sql);
    expect(statements).toHaveLength(3);
    expect(statements[0]).toContain('SET client_encoding');
    expect(statements[1]).toContain("VALUES ('a;b')");
    expect(statements[2]).toContain('SELECT "a;b"');
  });

  it('keeps dollar-quoted function bodies intact', () => {
    const sql = `
      CREATE FUNCTION f() RETURNS void AS $$
      BEGIN
        INSERT INTO t VALUES (1);
      END;
      $$ LANGUAGE plpgsql;
      SELECT 1;
    `;
    const statements = splitSqlStatements(sql);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain('INSERT INTO t VALUES (1);');
    expect(statements[1]).toBe('SELECT 1');
  });

  it('strips literals before keyword scans', () => {
    const stripped = stripSqlLiterals(`WITH x AS (SELECT 'INSERT') SELECT * FROM x`);
    expect(stripped).not.toMatch(/\bINSERT\b/);
    expect(stripped).toMatch(/\bWITH\b/);
    expect(stripped).toMatch(/\bSELECT\b/);
  });

  it('does not split JSON or statements without semicolons', () => {
    expect(getSqlStatementsForCheck('SELECT 1')).toEqual(['SELECT 1']);
    expect(getSqlStatementsForCheck('{"collection":"users","operation":"find"}')).toEqual([
      '{"collection":"users","operation":"find"}',
    ]);
  });

  it('splits the ERP menu SQL file into individual statements', () => {
    const statements = splitSqlStatements(ERP_MENU_SQL);
    expect(statements).toHaveLength(5);
    expect(statements[0].toUpperCase()).toContain('SET CLIENT_ENCODING');
    expect(statements.some((item) => item.trim().toUpperCase().startsWith('INSERT'))).toBe(true);
    expect(statements.some((item) => item.trim().toUpperCase().startsWith('WITH'))).toBe(true);
    expect(statements.at(-1)?.toUpperCase()).toContain('COMMIT');
  });
});
