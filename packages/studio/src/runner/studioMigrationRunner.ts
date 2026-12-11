import fs from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import {
    AppliedMigrationRecord,
    computeMigrationChecksum,
    ensureMigrationsTable,
    parseMigrationSql,
    runMigrations
} from '@raymondfox/lite-orm';
import { listMigrationFiles } from '../generator/migrationWriter';

export interface MigrationStatusItem {
    name: string;
    status: 'applied' | 'pending';
    checksum: string;
    executedAt?: string;
    checksumChanged?: boolean;
}

export async function getMigrationsStatus(
    pool: Pool,
    migrationsDir: string,
    tableName = '_lite_orm_migrations'
): Promise<MigrationStatusItem[]> {
    await ensureMigrationsTable(pool, tableName);

    const files = await listMigrationFiles(migrationsDir);
    const res = await pool.query<AppliedMigrationRecord>(
        `SELECT id, name, checksum, executed_at FROM "${tableName}" ORDER BY id ASC`
    );
    const appliedMap = new Map(res.rows.map(r => [r.name, r]));

    const items: MigrationStatusItem[] = [];
    for (const fileName of files) {
        const content = await fs.readFile(path.join(migrationsDir, fileName), 'utf8');
        const checksum = computeMigrationChecksum(content);
        const applied = appliedMap.get(fileName);

        items.push({
            name: fileName,
            status: applied ? 'applied' : 'pending',
            checksum,
            executedAt: applied ? new Date(applied.executed_at).toISOString() : undefined,
            checksumChanged: Boolean(applied?.checksum && applied.checksum !== checksum)
        });
    }

    return items;
}

export async function executePendingMigrations(
    pool: Pool,
    migrationsDir: string,
    tableName = '_lite_orm_migrations'
): Promise<{ applied: string[]; skipped: string[] }> {
    return runMigrations({ pool, migrationsDir, tableName });
}

export async function rollbackLastMigration(
    pool: Pool,
    migrationsDir: string,
    tableName = '_lite_orm_migrations'
): Promise<{ rolledBack: string | null }> {
    await ensureMigrationsTable(pool, tableName);

    const res = await pool.query<AppliedMigrationRecord>(
        `SELECT id, name, checksum, executed_at FROM "${tableName}" ORDER BY id DESC LIMIT 1`
    );

    const last = res.rows[0];
    if (!last) {
        return { rolledBack: null };
    }

    const fullPath = path.join(migrationsDir, last.name);
    const rawSql = await fs.readFile(fullPath, 'utf8');
    const { down } = parseMigrationSql(rawSql);

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        if (down) {
            await client.query(down);
        }
        await client.query(`DELETE FROM "${tableName}" WHERE id = $1`, [last.id]);
        await client.query('COMMIT');
        return { rolledBack: last.name };
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}
