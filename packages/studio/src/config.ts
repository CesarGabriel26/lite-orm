import fs from 'node:fs/promises';
import path from 'node:path';
import { createJiti } from 'jiti';
import type { StudioConfig } from './types';

export type UserStudioConfig = Partial<Omit<StudioConfig, 'entities'>> & {
    entities?: string | string[];
};

const DEFAULT_CONFIG: StudioConfig = {
    entities: ['src/**/*.entity.ts'],
    migrationsDir: 'src/migrations',
    entitiesDir: 'src/entities',
    tableName: '_lite_orm_migrations',
    port: 4983
};

const CONFIG_FILES = [
    'lite-orm.config.ts',
    'lite-orm.config.mts',
    'lite-orm.config.js',
    'lite-orm.config.mjs',
    'lite-orm.config.json'
];

export async function loadStudioConfig(cwd = process.cwd()): Promise<StudioConfig> {
    let loaded: UserStudioConfig = {};

    for (const fileName of CONFIG_FILES) {
        const fullPath = path.join(cwd, fileName);
        try {
            await fs.access(fullPath);
            if (fileName.endsWith('.json')) {
                const raw = await fs.readFile(fullPath, 'utf8');
                loaded = JSON.parse(raw);
            } else {
                const jiti = createJiti(fullPath, { moduleCache: false });
                const mod = (await jiti.import(fullPath)) as any;
                loaded = mod?.default ?? mod ?? {};
            }
            break;
        } catch (err: any) {
            if (err?.code !== 'ENOENT') {
                throw err;
            }
        }
    }

    const entitiesRaw = loaded.entities ?? DEFAULT_CONFIG.entities;
    const entities = Array.isArray(entitiesRaw) ? entitiesRaw : [entitiesRaw];

    return {
        entities,
        migrationsDir: path.resolve(cwd, loaded.migrationsDir ?? DEFAULT_CONFIG.migrationsDir),
        entitiesDir: path.resolve(cwd, loaded.entitiesDir ?? DEFAULT_CONFIG.entitiesDir!),
        tableName: loaded.tableName ?? DEFAULT_CONFIG.tableName,
        connection: loaded.connection,
        port: loaded.port ?? DEFAULT_CONFIG.port
    };
}
