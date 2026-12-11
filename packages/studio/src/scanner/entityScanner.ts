import path from 'node:path';
import { glob } from 'glob';
import { createJiti } from 'jiti';
import { Project, ClassDeclaration, PropertyDeclaration } from 'ts-morph';
import {
    clearRegisteredTables,
    getRegisteredTables,
    resolveRelatedStructure,
    FieldType,
    FieldStructure,
    TableStructure
} from '@raymondfox/lite-orm';
import type {
    ColumnSchema,
    RelationSchema,
    SchemaSnapshot,
    TableSchema
} from '../types';

export interface ScanEntitiesOptions {
    patterns: string[];
    cwd?: string;
}

interface AstPropertyInfo {
    tsType: string;
    nullable: boolean;
}

interface AstClassMeta {
    filePath: string;
    className: string;
    properties: Map<string, AstPropertyInfo>;
}

export async function scanEntities(
    options: ScanEntitiesOptions
): Promise<SchemaSnapshot> {
    const cwd = options.cwd ?? process.cwd();
    const files = await glob(options.patterns, {
        cwd,
        absolute: true,
        ignore: ['**/node_modules/**', '**/dist/**']
    });

    const sortedFiles = Array.from(new Set(files)).sort();

    clearRegisteredTables();

    const jiti = createJiti(cwd, { moduleCache: false });
    for (const file of sortedFiles) {
        await jiti.import(file);
    }

    const astByClassName = inspectEntityFilesWithTsMorph(sortedFiles);
    const registered = getRegisteredTables();

    const tables: TableSchema[] = registered.map(tableStruct => {
        const className = tableStruct.entity?.name || tableStruct.name;
        const astMeta = astByClassName.get(className);

        return mapTableStructure(tableStruct, astMeta);
    });

    return { tables };
}

function inspectEntityFilesWithTsMorph(
    filePaths: string[]
): Map<string, AstClassMeta> {
    const result = new Map<string, AstClassMeta>();
    if (filePaths.length === 0) {
        return result;
    }

    const project = new Project({
        skipAddingFilesFromTsConfig: true
    });

    for (const filePath of filePaths) {
        const sourceFile = project.addSourceFileAtPath(filePath);
        for (const cls of sourceFile.getClasses()) {
            const name = cls.getName();
            if (!name) continue;

            const hasTableDecorator = cls.getDecorators().some(d => d.getName() === 'table');
            if (!hasTableDecorator) continue;

            const properties = new Map<string, AstPropertyInfo>();
            for (const prop of cls.getProperties()) {
                properties.set(prop.getName(), extractPropertyAstInfo(prop));
            }

            result.set(name, {
                filePath: path.resolve(filePath),
                className: name,
                properties
            });
        }
    }

    return result;
}

function extractPropertyAstInfo(prop: PropertyDeclaration): AstPropertyInfo {
    const typeNode = prop.getTypeNode();
    const rawType = typeNode ? typeNode.getText().trim() : prop.getType().getText(prop).trim();

    const hasNullUnion = /\|\s*null\b/.test(rawType) || /\bnull\s*\|/.test(rawType);
    const hasUndefinedUnion = /\|\s*undefined\b/.test(rawType);
    const hasQuestion = prop.hasQuestionToken();

    const cleanedType = rawType
        .replace(/\|\s*null\b/g, '')
        .replace(/\bnull\s*\|/g, '')
        .replace(/\|\s*undefined\b/g, '')
        .replace(/\bundefined\s*\|/g, '')
        .trim() || 'string';

    return {
        tsType: cleanedType,
        nullable: hasQuestion || hasNullUnion || hasUndefinedUnion
    };
}

function mapTableStructure(
    table: TableStructure<any>,
    astMeta?: AstClassMeta
): TableSchema {
    const pkSet = new Set(table.primaryKeys.map(String));

    const columns: ColumnSchema[] = Object.entries(table.fields).map(
        ([property, field]) => {
            const astProp = astMeta?.properties.get(property);
            const isPk = Boolean(field.primaryKey || pkSet.has(property) || pkSet.has(field.name));
            const tsType = astProp?.tsType ?? inferTsTypeFromField(field);
            const sqlType = resolveSqlType(field, tsType, isPk);
            const nullable = isPk
                ? false
                : (field.nullable ?? astProp?.nullable ?? false);

            return {
                property,
                name: field.name,
                sqlType,
                tsType,
                nullable,
                primaryKey: isPk,
                generated: Boolean(field.generated ?? (isPk && sqlType === 'SERIAL')),
                unique: Boolean(field.unique),
                default: field.default
            };
        }
    );

    const relations: RelationSchema[] = Object.values(table.relations ?? {}).map(rel => {
        let targetTable = '';
        let targetClassName = '';
        try {
            const target = resolveRelatedStructure(rel.entity);
            targetTable = target.name;
            targetClassName = target.entity?.name ?? target.name;
        } catch {
            targetTable = rel.alias ?? rel.property;
            targetClassName = targetTable;
        }

        return {
            property: rel.property,
            type: rel.type,
            targetTable,
            targetClassName,
            localField: rel.localField,
            foreignField: rel.foreignField,
            alias: rel.alias,
            through: rel.through,
            throughLocalField: rel.throughLocalField,
            throughForeignField: rel.throughForeignField
        };
    });

    return {
        name: table.name,
        className: astMeta?.className ?? table.entity?.name ?? table.name,
        filePath: astMeta?.filePath,
        primaryKeys: table.primaryKeys.map(String),
        columns,
        relations
    };
}

function inferTsTypeFromField(field: FieldStructure): string {
    switch (field.type) {
        case FieldType.DATE:
        case FieldType.DATE_TIME:
        case FieldType.TIMESTAMP:
            return 'Date';
        case FieldType.SMALLINT_ARRAY:
            return 'number[]';
        case FieldType.STRING_ARRAY:
        case FieldType.UUID_ARRAY:
            return 'string[]';
        case FieldType.JSONB:
            return 'Record<string, any>';
        case FieldType.TSVECTOR:
            return 'string';
        default:
            return 'string';
    }
}

export function resolveSqlType(
    field: FieldStructure,
    tsType: string,
    isPk: boolean
): string {
    if (field.sqlType) {
        return field.sqlType.toUpperCase();
    }

    switch (field.type) {
        case FieldType.DATE:
            return 'DATE';
        case FieldType.DATE_TIME:
        case FieldType.TIMESTAMP:
            return 'TIMESTAMP';
        case FieldType.TSVECTOR:
            return 'TSVECTOR';
        case FieldType.SMALLINT_ARRAY:
            return 'SMALLINT[]';
        case FieldType.STRING_ARRAY:
            return 'TEXT[]';
        case FieldType.UUID_ARRAY:
            return 'UUID[]';
        case FieldType.JSONB:
            return 'JSONB';
    }

    const normalized = tsType.toLowerCase();
    if (normalized === 'number' || normalized === 'bigint') {
        if (isPk && (field.generated ?? true)) {
            return 'SERIAL';
        }
        return 'INTEGER';
    }
    if (normalized === 'boolean') {
        return 'BOOLEAN';
    }
    if (normalized === 'date') {
        return 'TIMESTAMP';
    }
    if (normalized === 'string[]') {
        return 'TEXT[]';
    }
    if (normalized === 'number[]') {
        return 'INTEGER[]';
    }
    if (normalized.startsWith('record<') || normalized === 'object' || normalized === 'any') {
        return 'JSONB';
    }

    return 'VARCHAR(255)';
}
