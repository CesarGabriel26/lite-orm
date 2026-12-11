import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { initDatabase, getPool } from '@raymondfox/lite-orm';
import type { DiffIntent, SchemaSnapshot, StudioConfig } from '../types';
import { scanEntities } from '../scanner/entityScanner';
import { introspectPostgres } from '../scanner/pgIntrospector';
import { computeSchemaDiff } from '../diff/diffEngine';
import { syncEntitiesWithTsMorph } from '../generator/entityWriter';
import {
    createMigrationFile,
    listMigrationFiles,
    readMigrationFile,
    updateExistingMigrationFile,
    writeRawMigrationFile
} from '../generator/migrationWriter';
import {
    executePendingMigrations,
    getMigrationsStatus,
    rollbackLastMigration
} from '../runner/studioMigrationRunner';

const MIME_TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2'
};

export interface StartServerOptions {
    config: StudioConfig;
    cwd?: string;
    uiDir?: string;
}

export async function startStudioServer(
    options: StartServerOptions
): Promise<{ server: http.Server; url: string; port: number }> {
    if (process.env.NODE_ENV === 'production') {
        throw new Error(
            'lite-orm-studio cannot run when NODE_ENV === "production".'
        );
    }

    const cwd = options.cwd ?? process.cwd();
    const { config } = options;

    if (config.connection) {
        initDatabase(config.connection);
    }

    const uiDir =
        options.uiDir ??
        path.resolve(__dirname, '../ui');

    const server = http.createServer(async (req, res) => {
        try {
            const urlObj = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
            const pathname = urlObj.pathname;

            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
            res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

            if (req.method === 'OPTIONS') {
                res.writeHead(204);
                res.end();
                return;
            }

            if (pathname.startsWith('/api/')) {
                await handleApiRequest(req, res, pathname, config, cwd);
                return;
            }

            await serveStaticUi(res, uiDir, pathname);
        } catch (err: any) {
            console.error('[lite-orm-studio] API error:', err);
            sendJson(res, 500, {
                error: err?.message ?? 'Internal server error'
            });
        }
    });

    const port = await listenOnFreePort(server, config.port);
    const url = `http://127.0.0.1:${port}`;
    return { server, url, port };
}

async function handleApiRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    pathname: string,
    config: StudioConfig,
    cwd: string
): Promise<void> {
    if (req.method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true });
        return;
    }

    if (req.method === 'GET' && pathname === '/api/schema') {
        const entities = await scanEntities({
            patterns: config.entities,
            cwd
        });

        let database: SchemaSnapshot = { tables: [] };
        let dbConnected = false;
        let dbError: string | undefined;

        try {
            const pool = getPool();
            database = await introspectPostgres(pool, [config.tableName]);
            dbConnected = true;
        } catch (err: any) {
            dbError = err?.message ?? 'Database unavailable';
        }

        const diff = computeSchemaDiff(database, entities);
        sendJson(res, 200, {
            entities,
            database,
            dbConnected,
            dbError,
            diff
        });
        return;
    }

    if (req.method === 'POST' && pathname === '/api/diff') {
        const body = await readJsonBody<{
            baseline?: SchemaSnapshot;
            nextSchema: SchemaSnapshot;
            intents?: DiffIntent[];
        }>(req);

        const baseline =
            body.baseline ??
            (await scanEntities({ patterns: config.entities, cwd }));

        const diff = computeSchemaDiff(baseline, body.nextSchema, body.intents ?? []);
        sendJson(res, 200, diff);
        return;
    }

    if (req.method === 'POST' && pathname === '/api/save') {
        const body = await readJsonBody<{
            baseline?: SchemaSnapshot;
            nextSchema: SchemaSnapshot;
            intents?: DiffIntent[];
            syncEntities?: boolean;
            migrationMode: 'create' | 'update' | 'none';
            migrationName?: string;
            existingFileName?: string;
            customUpSql?: string;
            customDownSql?: string;
        }>(req);

        const baseline =
            body.baseline ??
            (await scanEntities({ patterns: config.entities, cwd }));

        const diff = computeSchemaDiff(baseline, body.nextSchema, body.intents ?? []);
        const upSql = body.customUpSql !== undefined ? body.customUpSql : diff.upSql;
        const downSql = body.customDownSql !== undefined ? body.customDownSql : diff.downSql;

        let entitySyncResult = { updatedFiles: [] as string[], createdFiles: [] as string[] };
        if (body.syncEntities !== false) {
            entitySyncResult = await syncEntitiesWithTsMorph({
                nextSchema: body.nextSchema,
                intents: body.intents ?? [],
                entitiesDir: config.entitiesDir ?? path.join(cwd, 'src/entities')
            });
        }

        let migrationResult: { fileName: string; filePath: string; content: string } | null = null;
        if (body.migrationMode === 'create') {
            migrationResult = await createMigrationFile({
                migrationsDir: config.migrationsDir,
                name: body.migrationName || 'schema_update',
                upSql,
                downSql
            });
        } else if (body.migrationMode === 'update') {
            if (!body.existingFileName) {
                sendJson(res, 400, { error: 'existingFileName is required when migrationMode is "update".' });
                return;
            }
            migrationResult = await updateExistingMigrationFile({
                migrationsDir: config.migrationsDir,
                fileName: body.existingFileName,
                upSql,
                downSql
            });
        }

        sendJson(res, 200, {
            ok: true,
            entities: entitySyncResult,
            migration: migrationResult,
            diff
        });
        return;
    }

    if (req.method === 'GET' && pathname === '/api/migrations') {
        try {
            const pool = getPool();
            const items = await getMigrationsStatus(pool, config.migrationsDir, config.tableName);
            sendJson(res, 200, { dbConnected: true, migrations: items });
        } catch (err: any) {
            const files = await listMigrationFiles(config.migrationsDir);
            sendJson(res, 200, {
                dbConnected: false,
                dbError: err?.message,
                migrations: files.map(name => ({
                    name,
                    status: 'pending' as const,
                    checksum: ''
                }))
            });
        }
        return;
    }

    if (pathname.startsWith('/api/migrations/') && pathname !== '/api/migrations/run' && pathname !== '/api/migrations/rollback') {
        const fileName = decodeURIComponent(pathname.slice('/api/migrations/'.length));
        if (req.method === 'GET') {
            const content = await readMigrationFile(config.migrationsDir, fileName);
            sendJson(res, 200, { name: fileName, content });
            return;
        }
        if (req.method === 'PUT') {
            const body = await readJsonBody<{ content: string }>(req);
            await writeRawMigrationFile(config.migrationsDir, fileName, body.content);
            sendJson(res, 200, { ok: true, name: fileName });
            return;
        }
    }

    if (req.method === 'POST' && pathname === '/api/migrations/run') {
        const pool = getPool();
        const result = await executePendingMigrations(pool, config.migrationsDir, config.tableName);
        sendJson(res, 200, result);
        return;
    }

    if (req.method === 'POST' && pathname === '/api/migrations/rollback') {
        const pool = getPool();
        const result = await rollbackLastMigration(pool, config.migrationsDir, config.tableName);
        sendJson(res, 200, result);
        return;
    }

    sendJson(res, 404, { error: `Route not found: ${req.method} ${pathname}` });
}

async function serveStaticUi(
    res: http.ServerResponse,
    uiDir: string,
    pathname: string
): Promise<void> {
    const cleanPath = pathname === '/' ? '/index.html' : pathname;
    const resolvedUi = path.resolve(uiDir);
    let targetFile = path.resolve(resolvedUi, '.' + cleanPath);

    if (!targetFile.startsWith(resolvedUi)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
    }

    try {
        const stat = await fs.stat(targetFile);
        if (stat.isDirectory()) {
            targetFile = path.join(targetFile, 'index.html');
        }
        await fs.access(targetFile);
    } catch {
        // Angular SPA fallback
        targetFile = path.join(resolvedUi, 'index.html');
        try {
            await fs.access(targetFile);
        } catch {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<html><body><h2>lite-orm-studio UI not built yet.</h2><p>Run <code>npm run build:ui</code> in packages/studio.</p></body></html>');
            return;
        }
    }

    const ext = path.extname(targetFile).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    const data = await fs.readFile(targetFile);
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(data);
}

function listenOnFreePort(server: http.Server, startPort: number): Promise<number> {
    return new Promise((resolve, reject) => {
        let currentPort = startPort;

        const tryListen = () => {
            server.once('error', (err: any) => {
                if (err?.code === 'EADDRINUSE' && currentPort < startPort + 20) {
                    currentPort++;
                    tryListen();
                } else {
                    reject(err);
                }
            });

            server.listen(currentPort, '127.0.0.1', () => {
                resolve(currentPort);
            });
        };

        tryListen();
    });
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
}

function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            try {
                const raw = Buffer.concat(chunks).toString('utf8');
                resolve((raw ? JSON.parse(raw) : {}) as T);
            } catch (err) {
                reject(err);
            }
        });
        req.on('error', reject);
    });
}
