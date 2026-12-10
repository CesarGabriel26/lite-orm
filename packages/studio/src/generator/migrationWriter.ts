import fs from 'node:fs/promises';
import path from 'node:path';

export interface SaveMigrationOptions {
    migrationsDir: string;
    upSql: string;
    downSql: string;
}

export interface CreateMigrationOptions extends SaveMigrationOptions {
    name: string;
}

export interface UpdateMigrationOptions extends SaveMigrationOptions {
    fileName: string;
}

export function formatMigrationContent(upSql: string, downSql: string): string {
    const up = upSql.trim();
    const down = downSql.trim();
    return `-- @up\n${up}\n\n-- @down\n${down}\n`;
}

export async function createMigrationFile(
    options: CreateMigrationOptions
): Promise<{ fileName: string; filePath: string; content: string }> {
    await fs.mkdir(options.migrationsDir, { recursive: true });

    const timestamp = formatTimestamp(new Date());
    const slug = slugify(options.name || 'migration');
    const fileName = `${timestamp}_${slug}.sql`;
    const filePath = safeResolveMigration(options.migrationsDir, fileName);
    const content = formatMigrationContent(options.upSql, options.downSql);

    await fs.writeFile(filePath, content, 'utf8');
    return { fileName, filePath, content };
}

export async function updateExistingMigrationFile(
    options: UpdateMigrationOptions
): Promise<{ fileName: string; filePath: string; content: string }> {
    await fs.mkdir(options.migrationsDir, { recursive: true });

    const filePath = safeResolveMigration(options.migrationsDir, options.fileName);
    await fs.access(filePath);

    const content = formatMigrationContent(options.upSql, options.downSql);
    await fs.writeFile(filePath, content, 'utf8');

    return { fileName: options.fileName, filePath, content };
}

export async function readMigrationFile(
    migrationsDir: string,
    fileName: string
): Promise<string> {
    const filePath = safeResolveMigration(migrationsDir, fileName);
    return fs.readFile(filePath, 'utf8');
}

export async function writeRawMigrationFile(
    migrationsDir: string,
    fileName: string,
    content: string
): Promise<void> {
    const filePath = safeResolveMigration(migrationsDir, fileName);
    await fs.writeFile(filePath, content, 'utf8');
}

export async function listMigrationFiles(migrationsDir: string): Promise<string[]> {
    try {
        const files = await fs.readdir(migrationsDir);
        return files.filter(f => f.endsWith('.sql')).sort();
    } catch (err: any) {
        if (err?.code === 'ENOENT') return [];
        throw err;
    }
}

function safeResolveMigration(migrationsDir: string, fileName: string): string {
    if (!fileName.endsWith('.sql') || fileName.includes('/') || fileName.includes('\\')) {
        throw new Error(`Invalid migration file name: "${fileName}"`);
    }
    const resolvedDir = path.resolve(migrationsDir);
    const resolvedFile = path.resolve(resolvedDir, fileName);
    if (!resolvedFile.startsWith(resolvedDir + path.sep)) {
        throw new Error(`Path traversal detected for migration: "${fileName}"`);
    }
    return resolvedFile;
}

function formatTimestamp(date: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return (
        String(date.getFullYear()) +
        pad(date.getMonth() + 1) +
        pad(date.getDate()) +
        pad(date.getHours()) +
        pad(date.getMinutes()) +
        pad(date.getSeconds())
    );
}

function slugify(value: string): string {
    return value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'migration';
}
