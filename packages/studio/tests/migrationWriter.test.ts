import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
    createMigrationFile,
    updateExistingMigrationFile,
    listMigrationFiles
} from '../src/generator/migrationWriter.ts';
import { parseMigrationSql } from '@raymondfox/lite-orm';

test('migrationWriter creates new migration and updates existing migration', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lite-orm-mig-test-'));

    const created = await createMigrationFile({
        migrationsDir: tmpDir,
        name: 'create_users',
        upSql: 'CREATE TABLE "users" (id SERIAL PRIMARY KEY);',
        downSql: 'DROP TABLE "users";'
    });

    assert.match(created.fileName, /^\d{14}_create_users\.sql$/);

    const updated = await updateExistingMigrationFile({
        migrationsDir: tmpDir,
        fileName: created.fileName,
        upSql: 'CREATE TABLE "users" (id SERIAL PRIMARY KEY, email TEXT NOT NULL);',
        downSql: 'DROP TABLE "users";'
    });

    const parsed = parseMigrationSql(updated.content);
    assert.match(parsed.up, /email TEXT NOT NULL/);
    assert.equal(parsed.down, 'DROP TABLE "users";');

    const files = await listMigrationFiles(tmpDir);
    assert.deepEqual(files, [created.fileName]);

    await fs.rm(tmpDir, { recursive: true, force: true });
});
