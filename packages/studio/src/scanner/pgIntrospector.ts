import { Pool } from 'pg';
import type {
    ColumnSchema,
    RelationSchema,
    SchemaSnapshot,
    TableSchema
} from '../types';

interface PgColumnRow {
    table_name: string;
    column_name: string;
    data_type: string;
    udt_name: string;
    character_maximum_length: number | null;
    is_nullable: 'YES' | 'NO';
    column_default: string | null;
}

interface PgPkRow {
    table_name: string;
    column_name: string;
}

interface PgFkRow {
    table_name: string;
    column_name: string;
    foreign_table_name: string;
    foreign_column_name: string;
    constraint_name: string;
}

export async function introspectPostgres(
    pool: Pool,
    ignoreTables: string[] = ['_lite_orm_migrations']
): Promise<SchemaSnapshot> {
    const tablesRes = await pool.query<{ table_name: string }>(`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_type = 'BASE TABLE'
        ORDER BY table_name;
    `);

    const ignoreSet = new Set(ignoreTables);
    const tableNames = tablesRes.rows
        .map(r => r.table_name)
        .filter(name => !ignoreSet.has(name));

    if (tableNames.length === 0) {
        return { tables: [] };
    }

    const colsRes = await pool.query<PgColumnRow>(`
        SELECT
            table_name,
            column_name,
            data_type,
            udt_name,
            character_maximum_length,
            is_nullable,
            column_default
        FROM information_schema.columns
        WHERE table_schema = 'public'
        ORDER BY table_name, ordinal_position;
    `);

    const pkRes = await pool.query<PgPkRow>(`
        SELECT
            tc.table_name,
            kcu.column_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON tc.constraint_name = kcu.constraint_name
         AND tc.table_schema = kcu.table_schema
        WHERE tc.constraint_type = 'PRIMARY KEY'
          AND tc.table_schema = 'public';
    `);

    const fkRes = await pool.query<PgFkRow>(`
        SELECT
            tc.table_name,
            kcu.column_name,
            ccu.table_name AS foreign_table_name,
            ccu.column_name AS foreign_column_name,
            tc.constraint_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON tc.constraint_name = kcu.constraint_name
         AND tc.table_schema = kcu.table_schema
        JOIN information_schema.constraint_column_usage ccu
          ON ccu.constraint_name = tc.constraint_name
         AND ccu.table_schema = tc.table_schema
        WHERE tc.constraint_type = 'FOREIGN KEY'
          AND tc.table_schema = 'public';
    `);

    const pkByTable = new Map<string, Set<string>>();
    for (const row of pkRes.rows) {
        if (!pkByTable.has(row.table_name)) {
            pkByTable.set(row.table_name, new Set());
        }
        pkByTable.get(row.table_name)!.add(row.column_name);
    }

    const colsByTable = new Map<string, ColumnSchema[]>();
    for (const row of colsRes.rows) {
        if (ignoreSet.has(row.table_name)) continue;
        if (!colsByTable.has(row.table_name)) {
            colsByTable.set(row.table_name, []);
        }

        const isPk = pkByTable.get(row.table_name)?.has(row.column_name) ?? false;
        const isSerial = Boolean(row.column_default?.startsWith('nextval('));
        const sqlType = formatPgSqlType(row, isSerial);

        colsByTable.get(row.table_name)!.push({
            property: toCamelCase(row.column_name),
            name: row.column_name,
            sqlType,
            tsType: mapSqlTypeToTs(sqlType),
            nullable: row.is_nullable === 'YES',
            primaryKey: isPk,
            generated: isSerial,
            unique: false,
            default: isSerial ? undefined : (row.column_default ?? undefined)
        });
    }

    const relsByTable = new Map<string, RelationSchema[]>();
    for (const row of fkRes.rows) {
        if (ignoreSet.has(row.table_name)) continue;
        if (!relsByTable.has(row.table_name)) {
            relsByTable.set(row.table_name, []);
        }
        relsByTable.get(row.table_name)!.push({
            property: toCamelCase(row.foreign_table_name),
            type: 'manyToOne',
            targetTable: row.foreign_table_name,
            targetClassName: toPascalCase(row.foreign_table_name),
            localField: toCamelCase(row.column_name),
            foreignField: toCamelCase(row.foreign_column_name),
            alias: toCamelCase(row.foreign_table_name)
        });
    }

    const tables: TableSchema[] = tableNames.map(name => ({
        name,
        className: toPascalCase(name),
        primaryKeys: Array.from(pkByTable.get(name) ?? []),
        columns: colsByTable.get(name) ?? [],
        relations: relsByTable.get(name) ?? []
    }));

    return { tables };
}

function formatPgSqlType(row: PgColumnRow, isSerial: boolean): string {
    if (isSerial) {
        return row.udt_name === 'int8' ? 'BIGSERIAL' : 'SERIAL';
    }
    if (row.data_type === 'ARRAY') {
        const base = row.udt_name.replace(/^_/, '').toUpperCase();
        return `${base}[]`;
    }
    if (row.data_type === 'character varying') {
        return row.character_maximum_length
            ? `VARCHAR(${row.character_maximum_length})`
            : 'VARCHAR';
    }
    if (row.data_type === 'timestamp without time zone') {
        return 'TIMESTAMP';
    }
    if (row.data_type === 'timestamp with time zone') {
        return 'TIMESTAMPTZ';
    }
    return row.udt_name.toUpperCase();
}

function mapSqlTypeToTs(sqlType: string): string {
    const upper = sqlType.toUpperCase();
    if (upper.includes('INT') || upper.includes('SERIAL') || upper.includes('NUMERIC') || upper.includes('DECIMAL')) {
        return 'number';
    }
    if (upper.includes('BOOL')) {
        return 'boolean';
    }
    if (upper.includes('TIMESTAMP') || upper === 'DATE') {
        return 'Date';
    }
    if (upper.includes('JSON')) {
        return 'Record<string, any>';
    }
    if (upper.endsWith('[]')) {
        return upper.includes('INT') ? 'number[]' : 'string[]';
    }
    return 'string';
}

function toCamelCase(value: string): string {
    return value.replace(/_([a-z0-9])/g, (_, ch) => ch.toUpperCase());
}

function toPascalCase(value: string): string {
    const camel = toCamelCase(value);
    return camel.charAt(0).toUpperCase() + camel.slice(1);
}
