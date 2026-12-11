import fs from 'node:fs/promises';
import path from 'node:path';
import { Project, ClassDeclaration, PropertyDeclaration, SourceFile } from 'ts-morph';
import type {
    ColumnSchema,
    DiffIntent,
    RelationSchema,
    SchemaSnapshot,
    TableSchema
} from '../types';

export interface SyncEntitiesOptions {
    nextSchema: SchemaSnapshot;
    intents?: DiffIntent[];
    entitiesDir: string;
    ormPackageName?: string;
}

export interface SyncEntitiesResult {
    updatedFiles: string[];
    createdFiles: string[];
}

export async function syncEntitiesWithTsMorph(
    options: SyncEntitiesOptions
): Promise<SyncEntitiesResult> {
    const ormPkg = options.ormPackageName ?? '@raymondfox/lite-orm';
    const project = new Project({
        skipAddingFilesFromTsConfig: true
    });

    const updatedFiles: string[] = [];
    const createdFiles: string[] = [];

    const tableByName = new Map(options.nextSchema.tables.map(t => [t.name, t]));
    const colRenameByTable = new Map<string, Map<string, string>>();

    for (const intent of options.intents ?? []) {
        if (intent.type === 'RENAME_COLUMN') {
            if (!colRenameByTable.has(intent.tableName)) {
                colRenameByTable.set(intent.tableName, new Map());
            }
            colRenameByTable.get(intent.tableName)!.set(intent.newColumn, intent.oldColumn);
        }
    }

    await fs.mkdir(options.entitiesDir, { recursive: true });

    // First pass: resolve filePath for every table (new tables get a default filePath)
    for (const table of options.nextSchema.tables) {
        if (!table.filePath) {
            const fileName = `${toKebabCase(table.className || table.name)}.entity.ts`;
            table.filePath = path.join(options.entitiesDir, fileName);
        }
    }

    // Second pass: update existing files or create new ones
    for (const table of options.nextSchema.tables) {
        const filePath = path.resolve(table.filePath!);
        let exists = false;
        try {
            await fs.access(filePath);
            exists = true;
        } catch {
            exists = false;
        }

        if (!exists) {
            const sourceFile = project.createSourceFile(filePath, '', { overwrite: true });
            ensureOrmImports(sourceFile, ormPkg, table);
            ensureRelationImports(sourceFile, table, tableByName);

            const cls = sourceFile.addClass({
                name: table.className || toPascalCase(table.name),
                isExported: true
            });
            cls.addDecorator({
                name: 'table',
                arguments: [`'${table.name}'`]
            });

            for (const col of table.columns) {
                addColumnProperty(cls, col);
            }
            for (const rel of table.relations) {
                addRelationProperty(cls, rel);
            }

            await sourceFile.save();
            createdFiles.push(filePath);
            continue;
        }

        const sourceFile = project.addSourceFileAtPath(filePath);
        const cls = findTableClass(sourceFile, table.className);
        if (!cls) continue;

        ensureOrmImports(sourceFile, ormPkg, table);
        ensureRelationImports(sourceFile, table, tableByName);
        updateTableDecorator(cls, table.name);

        const renamedCols = colRenameByTable.get(table.name) ?? new Map<string, string>();
        syncClassColumns(cls, table.columns, renamedCols);
        syncClassRelations(cls, table.relations);

        await sourceFile.save();
        updatedFiles.push(filePath);
    }

    return { updatedFiles, createdFiles };
}

function findTableClass(
    sourceFile: SourceFile,
    className: string
): ClassDeclaration | undefined {
    const byName = sourceFile.getClass(className);
    if (byName) return byName;

    return sourceFile
        .getClasses()
        .find(c => c.getDecorators().some(d => d.getName() === 'table'));
}

function updateTableDecorator(cls: ClassDeclaration, tableName: string): void {
    const dec = cls.getDecorator('table');
    if (!dec) {
        cls.addDecorator({ name: 'table', arguments: [`'${tableName}'`] });
        return;
    }

    const args = dec.getArguments();
    if (args.length === 0) {
        dec.addArgument(`'${tableName}'`);
        return;
    }

    const firstArg = args[0];
    if (firstArg.getKindName() === 'StringLiteral') {
        firstArg.replaceWithText(`'${tableName}'`);
    }
}

function syncClassColumns(
    cls: ClassDeclaration,
    columns: ColumnSchema[],
    renamedCols: Map<string, string>
): void {
    const existingFieldProps = new Map<string, PropertyDeclaration>();
    for (const prop of cls.getProperties()) {
        if (prop.getDecorator('field')) {
            existingFieldProps.set(prop.getName(), prop);
        }
    }

    // Handle column renames first (find by old column name or camelCase property)
    for (const [newColName, oldColName] of renamedCols.entries()) {
        const nextCol = columns.find(c => c.name === newColName);
        if (!nextCol) continue;

        const oldProp =
            existingFieldProps.get(toCamelCase(oldColName)) ??
            existingFieldProps.get(oldColName);

        if (oldProp && oldProp.getName() !== nextCol.property) {
            const oldName = oldProp.getName();
            oldProp.rename(nextCol.property);
            existingFieldProps.delete(oldName);
            existingFieldProps.set(nextCol.property, oldProp);
        }
    }

    const desiredPropNames = new Set(columns.map(c => c.property));

    // Remove deleted @field properties
    for (const [propName, prop] of existingFieldProps.entries()) {
        if (!desiredPropNames.has(propName)) {
            prop.remove();
            existingFieldProps.delete(propName);
        }
    }

    // Add or update @field properties
    for (const col of columns) {
        const existing = existingFieldProps.get(col.property);
        if (!existing) {
            addColumnProperty(cls, col);
        } else {
            updateColumnProperty(existing, col);
        }
    }
}

function syncClassRelations(
    cls: ClassDeclaration,
    relations: RelationSchema[]
): void {
    const relationDecorators = new Set([
        'manyToOne',
        'many_to_one',
        'manyToMany',
        'many_to_many',
        'oneToMany',
        'one_to_many',
        'oneToOne',
        'one_to_one'
    ]);

    const existingRelProps = new Map<string, PropertyDeclaration>();
    for (const prop of cls.getProperties()) {
        if (prop.getDecorators().some(d => relationDecorators.has(d.getName()))) {
            existingRelProps.set(prop.getName(), prop);
        }
    }

    const desiredRelNames = new Set(relations.map(r => r.property));
    for (const [propName, prop] of existingRelProps.entries()) {
        if (!desiredRelNames.has(propName)) {
            prop.remove();
            existingRelProps.delete(propName);
        }
    }

    for (const rel of relations) {
        if (!existingRelProps.has(rel.property)) {
            addRelationProperty(cls, rel);
        }
    }
}

function addColumnProperty(cls: ClassDeclaration, col: ColumnSchema): void {
    const prop = cls.addProperty({
        name: col.property,
        type: col.tsType || 'string',
        hasQuestionToken: col.nullable,
        hasExclamationToken: !col.nullable
    });

    const argsText = buildFieldDecoratorArgs(col);
    prop.addDecorator({
        name: 'field',
        arguments: argsText ? [argsText] : []
    });
}

function updateColumnProperty(prop: PropertyDeclaration, col: ColumnSchema): void {
    prop.setType(col.tsType || 'string');
    prop.setHasQuestionToken(col.nullable);
    prop.setHasExclamationToken(!col.nullable);

    const dec = prop.getDecorator('field');
    const argsText = buildFieldDecoratorArgs(col);

    if (!dec) {
        prop.addDecorator({
            name: 'field',
            arguments: argsText ? [argsText] : []
        });
        return;
    }

    for (const arg of dec.getArguments()) {
        dec.removeArgument(arg);
    }
    if (argsText) {
        dec.addArgument(argsText);
    }
}

function buildFieldDecoratorArgs(col: ColumnSchema): string {
    const opts: string[] = [];

    if (col.name !== toSnakeCase(col.property)) {
        opts.push(`name: '${col.name}'`);
    }
    if (col.primaryKey) {
        opts.push(`primaryKey: true`);
    }
    if (col.generated) {
        opts.push(`generated: true`);
    }
    if (col.sqlType) {
        opts.push(`sqlType: '${col.sqlType}'`);
    }
    if (col.nullable) {
        opts.push(`nullable: true`);
    }
    if (col.unique) {
        opts.push(`unique: true`);
    }
    if (col.default) {
        opts.push(`default: ${JSON.stringify(col.default)}`);
    }

    if (opts.length === 0) return '';
    return `{ ${opts.join(', ')} }`;
}

function addRelationProperty(cls: ClassDeclaration, rel: RelationSchema): void {
    const tsType =
        rel.type === 'oneToMany' || rel.type === 'manyToMany'
            ? `${rel.targetClassName}[]`
            : rel.targetClassName;

    const prop = cls.addProperty({
        name: rel.property,
        type: tsType,
        hasQuestionToken: true
    });

    const aliasPart = rel.alias ? `, alias: '${rel.alias}'` : '';
    const throughName = rel.through ?? `${cls.getName() ?? 'source'}_${rel.targetTable}`;
    const throughPart = rel.type === 'manyToMany'
        ? `, through: '${throughName}', throughLocalField: '${rel.throughLocalField ?? rel.localField}', throughForeignField: '${rel.throughForeignField ?? rel.foreignField}'`
        : '';
    prop.addDecorator({
        name: rel.type,
        arguments: [
            `{ entity: () => ${rel.targetClassName}, localField: '${rel.localField}', foreignField: '${rel.foreignField}'${aliasPart}${throughPart} }`
        ]
    });
}

function ensureOrmImports(
    sourceFile: SourceFile,
    ormPkg: string,
    table: TableSchema
): void {
    const needed = new Set<string>(['table', 'field']);
    for (const rel of table.relations) {
        needed.add(rel.type);
    }

    const existing = sourceFile.getImportDeclaration(
        d =>
            d.getModuleSpecifierValue() === ormPkg ||
            d.getModuleSpecifierValue() === 'lite-orm'
    );

    if (!existing) {
        sourceFile.addImportDeclaration({
            moduleSpecifier: ormPkg,
            namedImports: Array.from(needed)
        });
        return;
    }

    const named = new Set(existing.getNamedImports().map(n => n.getName()));
    for (const sym of needed) {
        if (!named.has(sym)) {
            existing.addNamedImport(sym);
        }
    }
}

function ensureRelationImports(
    sourceFile: SourceFile,
    table: TableSchema,
    tableByName: Map<string, TableSchema>
): void {
    const currentFile = path.resolve(table.filePath!);
    for (const rel of table.relations) {
        const target = tableByName.get(rel.targetTable);
        if (!target?.filePath) continue;
        const targetFile = path.resolve(target.filePath);
        if (targetFile === currentFile) continue;

        let relPath = path
            .relative(path.dirname(currentFile), targetFile)
            .replace(/\\/g, '/')
            .replace(/\.ts$/, '');

        if (!relPath.startsWith('.')) {
            relPath = `./${relPath}`;
        }

        const existing = sourceFile.getImportDeclaration(
            d => d.getModuleSpecifierValue() === relPath
        );
        if (!existing) {
            sourceFile.addImportDeclaration({
                moduleSpecifier: relPath,
                namedImports: [target.className]
            });
        } else if (!existing.getNamedImports().some(n => n.getName() === target.className)) {
            existing.addNamedImport(target.className);
        }
    }
}

function toSnakeCase(value: string): string {
    return value
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/[-\s]+/g, '_')
        .toLowerCase();
}

function toCamelCase(value: string): string {
    return value.replace(/_([a-z0-9])/g, (_, ch) => ch.toUpperCase());
}

function toPascalCase(value: string): string {
    const camel = toCamelCase(value);
    return camel.charAt(0).toUpperCase() + camel.slice(1);
}

function toKebabCase(value: string): string {
    return toSnakeCase(value).replace(/_/g, '-');
}
