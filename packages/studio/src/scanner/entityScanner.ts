import path from 'node:path';
import { glob } from 'glob';
import { createJiti } from 'jiti';
import { Project, ClassDeclaration, PropertyDeclaration, ObjectLiteralExpression, Node } from 'ts-morph';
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
    fallbackTable?: TableSchema;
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

    if (typeof clearRegisteredTables === 'function') {
        clearRegisteredTables();
    }

    const jiti = createJiti(path.join(cwd, 'package.json'), { moduleCache: false });
    for (const file of sortedFiles) {
        try {
            await jiti.import(file);
        } catch (err: any) {
            console.warn(
                `[lite-orm-studio] Warning: failed to runtime-import "${file}" (${err?.message ?? err}). Falling back to AST inspection.`
            );
        }
    }

    const astByClassName = inspectEntityFilesWithTsMorph(sortedFiles);
    const registered = typeof getRegisteredTables === 'function' ? getRegisteredTables() : [];

    const tables: TableSchema[] = registered.map(tableStruct => {
        const className = tableStruct.entity?.name || tableStruct.name;
        const astMeta = astByClassName.get(className);

        return mapTableStructure(tableStruct, astMeta);
    });

    const registeredClassNames = new Set(tables.map(t => t.className));
    for (const [className, astMeta] of astByClassName.entries()) {
        if (!registeredClassNames.has(className) && astMeta.fallbackTable) {
            tables.push(astMeta.fallbackTable);
        }
    }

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
                properties,
                fallbackTable: buildFallbackTableFromAst(cls, path.resolve(filePath), properties)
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

function buildFallbackTableFromAst(
    cls: ClassDeclaration,
    filePath: string,
    properties: Map<string, AstPropertyInfo>
): TableSchema {
    const className = cls.getName() ?? 'Entity';
    const tableDec = cls.getDecorator('table');
    const firstArg = tableDec?.getArguments()[0];
    let tableName = toSnakeCase(className);

    if (firstArg) {
        if (Node.isStringLiteral(firstArg)) {
            tableName = firstArg.getLiteralValue();
        } else if (Node.isObjectLiteralExpression(firstArg)) {
            const nameVal = getStringProp(firstArg, 'name');
            if (nameVal) tableName = nameVal;
        }
    }

    const columns: ColumnSchema[] = [];
    const relations: RelationSchema[] = [];
    const primaryKeys: string[] = [];

    for (const prop of cls.getProperties()) {
        const propName = prop.getName();
        const astProp = properties.get(propName) ?? { tsType: 'string', nullable: false };

        const fieldDec = prop.getDecorator('field');
        if (fieldDec) {
            const arg = fieldDec.getArguments()[0];
            let colName = toSnakeCase(propName);
            let primaryKey = false;
            let generated = false;
            let sqlTypeOverride: string | undefined;
            let nullable = astProp.nullable;
            let unique = false;
            let defaultVal: string | undefined;

            if (arg && Node.isStringLiteral(arg)) {
                colName = arg.getLiteralValue();
            } else if (arg && Node.isObjectLiteralExpression(arg)) {
                colName = getStringProp(arg, 'name') ?? colName;
                primaryKey = getBoolProp(arg, 'primaryKey') ?? false;
                generated = getBoolProp(arg, 'generated') ?? false;
                sqlTypeOverride = getStringProp(arg, 'sqlType');
                nullable = getBoolProp(arg, 'nullable') ?? nullable;
                unique = getBoolProp(arg, 'unique') ?? false;
                defaultVal = getStringProp(arg, 'default');
            }

            if (primaryKey) {
                primaryKeys.push(propName);
                nullable = false;
            }

            const sqlType = resolveSqlType(
                { name: colName, sqlType: sqlTypeOverride, primaryKey, generated },
                astProp.tsType,
                primaryKey
            );

            columns.push({
                property: propName,
                name: colName,
                sqlType,
                tsType: astProp.tsType,
                nullable,
                primaryKey,
                generated: generated || (primaryKey && sqlType === 'SERIAL'),
                unique,
                default: defaultVal
            });
            continue;
        }

        const relMap: Record<string, 'manyToOne' | 'oneToMany' | 'oneToOne'> = {
            manyToOne: 'manyToOne',
            many_to_one: 'manyToOne',
            oneToMany: 'oneToMany',
            one_to_many: 'oneToMany',
            oneToOne: 'oneToOne',
            one_to_one: 'oneToOne'
        };

        for (const dec of prop.getDecorators()) {
            const kind = relMap[dec.getName()];
            if (!kind) continue;

            const arg = dec.getArguments()[0];
            if (!arg || !Node.isObjectLiteralExpression(arg)) continue;

            const targetClassName = extractTargetEntityName(arg) ?? propName;
            const localField = getStringProp(arg, 'localField') ?? 'id';
            const foreignField = getStringProp(arg, 'foreignField') ?? 'id';
            const alias = getStringProp(arg, 'alias') ?? propName;

            relations.push({
                property: propName,
                type: kind,
                targetTable: toSnakeCase(targetClassName),
                targetClassName,
                localField,
                foreignField,
                alias
            });
        }
    }

    return {
        name: tableName,
        className,
        filePath,
        primaryKeys,
        columns,
        relations
    };
}

function getStringProp(obj: ObjectLiteralExpression, key: string): string | undefined {
    const p = obj.getProperty(key);
    if (!p || !Node.isPropertyAssignment(p)) return undefined;
    const init = p.getInitializer();
    if (init && Node.isStringLiteral(init)) {
        return init.getLiteralValue();
    }
    return undefined;
}

function getBoolProp(obj: ObjectLiteralExpression, key: string): boolean | undefined {
    const p = obj.getProperty(key);
    if (!p || !Node.isPropertyAssignment(p)) return undefined;
    const text = p.getInitializer()?.getText();
    if (text === 'true') return true;
    if (text === 'false') return false;
    return undefined;
}

function extractTargetEntityName(obj: ObjectLiteralExpression): string | undefined {
    const p = obj.getProperty('entity');
    if (!p || !Node.isPropertyAssignment(p)) return undefined;
    const init = p.getInitializer();
    if (!init) return undefined;
    const text = init.getText();
    const arrowMatch = /=>\s*([A-Za-z0-9_]+)/.exec(text);
    if (arrowMatch) return arrowMatch[1];
    return /^[A-Za-z0-9_]+$/.test(text) ? text : undefined;
}

function toSnakeCase(value: string): string {
    return value
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/[-\s]+/g, '_')
        .toLowerCase();
}
