import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Pool } from 'pg';
import { getPool } from './pool';

export interface RunMigrationsOptions {
    migrationsDir: string;
    tableName?: string;
    pool?: Pool;
}

export interface AppliedMigrationRecord {
    id: number;
    name: string;
    checksum?: string | null;
    executed_at: Date;
}

export interface ParsedMigrationSql {
    up: string;
    down: string;
}

export function parseMigrationSql(content: string): ParsedMigrationSql {
    const upMarker = /^--\s*@up\b/im;
    const downMarker = /^--\s*@down\b/im;

    const upMatch = upMarker.exec(content);
    const downMatch = downMarker.exec(content);

    if (!upMatch && !downMatch) {
        return {
            up: content.trim(),
            down: ''
        };
    }

    if (upMatch && downMatch) {
        if (upMatch.index < downMatch.index) {
            return {
                up: content
                    .slice(upMatch.index + upMatch[0].length, downMatch.index)
                    .trim(),
                down: content
                    .slice(downMatch.index + downMatch[0].length)
                    .trim()
            };
        }

        return {
            down: content
                .slice(downMatch.index + downMatch[0].length, upMatch.index)
                .trim(),
            up: content
                .slice(upMatch.index + upMatch[0].length)
                .trim()
        };
    }

    if (upMatch) {
        return {
            up: content.slice(upMatch.index + upMatch[0].length).trim(),
            down: ''
        };
    }

    return {
        up: content.slice(0, downMatch!.index).trim(),
        down: content.slice(downMatch!.index + downMatch![0].length).trim()
    };
}

export function computeMigrationChecksum(sql: string): string {
    return crypto
        .createHash('sha256')
        .update(sql.replace(/\r\n/g, '\n').trim())
        .digest('hex');
}

export async function ensureMigrationsTable(
    pool: Pool,
    tableName = '_lite_orm_migrations'
): Promise<void> {
    const safeTable = validateIdentifier(tableName);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS "${safeTable}" (
            id SERIAL PRIMARY KEY,
            name VARCHAR(255) NOT NULL UNIQUE,
            checksum VARCHAR(64),
            executed_at TIMESTAMP DEFAULT NOW()
        );
    `);

    await pool.query(`
        ALTER TABLE "${safeTable}"
        ADD COLUMN IF NOT EXISTS checksum VARCHAR(64);
    `);
}

export async function runMigrations(
    options: RunMigrationsOptions
): Promise<{ applied: string[]; skipped: string[] }> {
    const targetPool = options.pool ?? getPool();
    const tableName = validateIdentifier(options.tableName ?? '_lite_orm_migrations');

    await ensureMigrationsTable(targetPool, tableName);

    let entries: string[] = [];
    try {
        const files = await fs.readdir(options.migrationsDir);
        entries = files.filter(f => f.endsWith('.sql')).sort();
    } catch (error: any) {
        if (error?.code === 'ENOENT') {
            return { applied: [], skipped: [] };
        }
        throw error;
    }

    const existingRes = await targetPool.query<AppliedMigrationRecord>(
        `SELECT id, name, checksum, executed_at FROM "${tableName}" ORDER BY id ASC`
    );
    const appliedMap = new Map(existingRes.rows.map(row => [row.name, row]));

    const applied: string[] = [];
    const skipped: string[] = [];

    for (const fileName of entries) {
        if (appliedMap.has(fileName)) {
            skipped.push(fileName);
            continue;
        }

        const fullPath = path.join(options.migrationsDir, fileName);
        const rawSql = await fs.readFile(fullPath, 'utf8');
        const { up } = parseMigrationSql(rawSql);
        const checksum = computeMigrationChecksum(rawSql);

        if (!up) {
            skipped.push(fileName);
            continue;
        }

        const client = await targetPool.connect();
        try {
            await client.query('BEGIN');
            await client.query(up);
            await client.query(
                `INSERT INTO "${tableName}" (name, checksum) VALUES ($1, $2)`,
                [fileName, checksum]
            );
            await client.query('COMMIT');
            applied.push(fileName);
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    return { applied, skipped };
}

function validateIdentifier(name: string): string {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
        throw new Error(`Invalid SQL identifier: "${name}"`);
    }
    return name;
}
