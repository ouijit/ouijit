import Database from 'better-sqlite3';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { shutDown, startOuid, tmpDir, type OuidProcess } from './ouidProcess';

const root = tmpDir('ouijit-going-back-');
let ouid: OuidProcess | undefined;

afterAll(async () => {
  if (ouid) await shutDown(ouid);
});

describe('going back to a release from before ouid', () => {
  test('the database is copied as it was before this build migrates it, once', async () => {
    const userData = path.join(root, 'migrated');
    ouid = await startOuid(userData);
    await shutDown(ouid);
    const dbPath = path.join(userData, 'ouijit.db');
    const db = new Database(dbPath);
    const latest = db.prepare('SELECT MAX(version) FROM schema_migrations').pluck().get() as number;
    // As a release from before the newest migrations left it.
    db.prepare('DELETE FROM schema_migrations WHERE version > ?').run(latest - 2);
    db.prepare("INSERT INTO global_settings (key, value) VALUES ('kept', 'from before')").run();
    db.close();

    ouid = await startOuid(userData);
    await shutDown(ouid);
    const backup = path.join(userData, 'backups', `ouijit-v${latest - 2}.db`);
    const copy = new Database(backup, { readonly: true });
    expect(copy.prepare('SELECT MAX(version) FROM schema_migrations').pluck().get()).toBe(latest - 2);
    expect(copy.prepare("SELECT value FROM global_settings WHERE key = 'kept'").pluck().get()).toBe('from before');
    copy.close();
    const migrated = new Database(dbPath, { readonly: true });
    expect(migrated.prepare('SELECT MAX(version) FROM schema_migrations').pluck().get()).toBe(latest);
    migrated.close();

    const taken = fs.statSync(backup).mtimeMs;
    ouid = await startOuid(userData);
    await shutDown(ouid);
    expect(fs.readdirSync(path.join(userData, 'backups'))).toEqual([`ouijit-v${latest - 2}.db`]);
    expect(fs.statSync(backup).mtimeMs).toBe(taken);
  });
});
