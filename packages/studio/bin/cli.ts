#!/usr/bin/env node
import { exec } from 'node:child_process';
import { getPool, initDatabase, closeDatabase } from '@raymondfox/lite-orm';
import { loadStudioConfig } from '../src/config';
import { startStudioServer } from '../src/server/index';
import {
    executePendingMigrations,
    getMigrationsStatus,
    rollbackLastMigration
} from '../src/runner/studioMigrationRunner';

async function main() {
    const args = process.argv.slice(2);
    const command = args[0] && !args[0].startsWith('-') ? args[0] : 'studio';
    const noOpen = args.includes('--no-open');

    const config = await loadStudioConfig(process.cwd());

    if (command === 'studio') {
        const { url } = await startStudioServer({ config });
        console.log(`\n  lite-orm-studio running at: ${url}`);
        console.log(`  Entities:   ${config.entities.join(', ')}`);
        console.log(`  Migrations: ${config.migrationsDir}\n`);

        if (!noOpen) {
            openBrowser(url);
        }
        return;
    }

    if (config.connection) {
        initDatabase(config.connection);
    }
    const pool = getPool();

    try {
        if (command === 'migrate') {
            const res = await executePendingMigrations(pool, config.migrationsDir, config.tableName);
            console.log(`Applied: ${res.applied.length ? res.applied.join(', ') : 'none'}`);
            console.log(`Skipped: ${res.skipped.length}`);
        } else if (command === 'rollback') {
            const res = await rollbackLastMigration(pool, config.migrationsDir, config.tableName);
            console.log(res.rolledBack ? `Rolled back: ${res.rolledBack}` : 'No migrations to roll back.');
        } else if (command === 'status') {
            const items = await getMigrationsStatus(pool, config.migrationsDir, config.tableName);
            for (const item of items) {
                console.log(`[${item.status.toUpperCase()}] ${item.name}${item.checksumChanged ? ' (MODIFIED)' : ''}`);
            }
        } else {
            console.error(`Unknown command: "${command}". Use studio | migrate | rollback | status.`);
            process.exitCode = 1;
        }
    } finally {
        await closeDatabase();
    }
}

function openBrowser(url: string) {
    const platform = process.platform;
    const cmd =
        platform === 'win32'
            ? `start "" "${url}"`
            : platform === 'darwin'
                ? `open "${url}"`
                : `xdg-open "${url}"`;

    exec(cmd, () => {
        // Ignore errors if browser cannot be opened automatically
    });
}

main().catch(err => {
    console.error('[lite-orm-studio]', err?.message ?? err);
    process.exit(1);
});
