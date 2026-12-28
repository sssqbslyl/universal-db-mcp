import { describe, it, expect } from 'vitest';
import { isWriteOperation, validateQuery } from '../../src/utils/safety';

const ERP_MENU_SQL = `
SET client_encoding TO 'UTF8';
BEGIN;
INSERT INTO dsp_portal.sys_menu (menu_name) SELECT 'ERP集成' WHERE NOT EXISTS (SELECT 1);
WITH erp_menus AS (SELECT 1 AS menu_id)
INSERT INTO dsp_portal.sys_role_menu (role_id, menu_id)
SELECT 1, menu_id FROM erp_menus;
COMMIT;
`;

describe('query safety', () => {
  it('treats a leading SELECT as read-only', () => {
    expect(isWriteOperation('SELECT * FROM users')).toBe(false);
    expect(() => validateQuery('SELECT * FROM users', false)).not.toThrow();
  });

  it('rejects INSERT in safe mode', () => {
    expect(isWriteOperation('INSERT INTO users(id) VALUES (1)')).toBe(true);
    expect(() => validateQuery('INSERT INTO users(id) VALUES (1)', false)).toThrow('INSERT');
  });

  it('detects writes after SET/BEGIN in a multi-statement script', () => {
    const sql = `
      SET client_encoding TO 'UTF8';
      BEGIN;
      INSERT INTO users(id) VALUES (1);
      COMMIT;
    `;
    expect(isWriteOperation(sql)).toBe(true);
    expect(() => validateQuery(sql, { type: 'postgres', permissionMode: 'safe' })).toThrow('INSERT');
    expect(() => validateQuery(sql, { type: 'postgres', permissionMode: 'readwrite' })).not.toThrow();
  });

  it('detects INSERT after a WITH clause', () => {
    const sql = `
      WITH src AS (SELECT 1 AS id)
      INSERT INTO users(id) SELECT id FROM src;
    `;
    expect(isWriteOperation(sql)).toBe(true);
    expect(() => validateQuery(sql, false)).toThrow('INSERT');
  });

  it('does not treat a WITH SELECT as a write', () => {
    const sql = `WITH src AS (SELECT 'INSERT' AS note) SELECT * FROM src`;
    expect(isWriteOperation(sql)).toBe(false);
    expect(() => validateQuery(sql, false)).not.toThrow();
  });

  it('rejects the ERP menu SQL file in safe mode', () => {
    expect(isWriteOperation(ERP_MENU_SQL)).toBe(true);
    expect(() => validateQuery(ERP_MENU_SQL, { type: 'kingbase', permissionMode: 'safe' })).toThrow('INSERT');
    expect(() => validateQuery(ERP_MENU_SQL, { type: 'kingbase', permissionMode: 'full' })).not.toThrow();
  });
});
