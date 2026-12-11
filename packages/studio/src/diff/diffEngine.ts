import type {
    ColumnSchema,
    DiffIntent,
    MigrationPlan,
    SchemaSnapshot,
    TableSchema
} from '../types';

export function computeSchemaDiff(
    prev: SchemaSnapshot,
    next: SchemaSnapshot,
    intents: DiffIntent[] = []
): MigrationPlan {
    const statementsUp: string[] = [];
    const statementsDown: string[] = [];

    const tableRenameMap = new Map<string, string>(); // newName -> oldName
    const colRenameMap = new Map<string, Map<string, string>>(); // newTableName -> (newCol -> oldCol)

    for (const intent of intents) {
        if (intent.type === 'RENAME_TABLE') {
            tableRenameMap.set(intent.newName, intent.oldName);
            statementsUp.push(
                `ALTER TABLE "${intent.oldName}" RENAME TO "${intent.newName}";`
            );
            statementsDown.push(
                `ALTER TABLE "${intent.newName}" RENAME TO "${intent.oldName}";`
            );
        } else if (intent.type === 'RENAME_COLUMN') {
            if (!colRenameMap.has(intent.tableName)) {
                colRenameMap.set(intent.tableName, new Map());
            }
            colRenameMap.get(intent.tableName)!.set(intent.newColumn, intent.oldColumn);
        }
    }

    const prevByName = new Map(prev.tables.map(t => [t.name, t]));
    const nextByName = new Map(next.tables.map(t => [t.name, t]));
    const consumedPrevTables = new Set<string>();

    // 1. New or modified tables
    for (const nextTable of next.tables) {
        const oldTableName = tableRenameMap.get(nextTable.name) ?? nextTable.name;
        const prevTable = prevByName.get(oldTableName);

        if (!prevTable) {
            statementsUp.push(buildCreateTableSql(nextTable));
            statementsDown.push(`DROP TABLE IF EXISTS "${nextTable.name}" CASCADE;`);
            continue;
        }

        consumedPrevTables.add(prevTable.name);

        const renamedCols = colRenameMap.get(nextTable.name) ?? new Map<string, string>();
        diffTableColumns(
            prevTable,
            nextTable,
            renamedCols,
            statementsUp,
            statementsDown
        );

        diffTableForeignKeys(
            prevTable,
            nextTable,
            nextByName,
            statementsUp,
            statementsDown
        );
    }

    // 2. Foreign keys for newly created tables (after all CREATE TABLEs)
    for (const nextTable of next.tables) {
        const oldTableName = tableRenameMap.get(nextTable.name) ?? nextTable.name;
        if (!prevByName.has(oldTableName)) {
            diffTableForeignKeys(
                undefined,
                nextTable,
                nextByName,
                statementsUp,
                statementsDown
            );
        }
    }

    // 3. Many-to-many junction tables
    diffManyToManyTables(prevByName, nextByName, statementsUp, statementsDown);

    // 4. Dropped tables
    for (const prevTable of prev.tables) {
        if (!consumedPrevTables.has(prevTable.name) && !nextByName.has(prevTable.name)) {
            statementsUp.push(`DROP TABLE IF EXISTS "${prevTable.name}" CASCADE;`);
            statementsDown.push(buildCreateTableSql(prevTable));
        }
    }

    const upSql = statementsUp.join('\n\n');
    const downSql = [...statementsDown].reverse().join('\n\n');

    return {
        upSql,
        downSql,
        statementsUp,
        statementsDown: [...statementsDown].reverse(),
        hasChanges: statementsUp.length > 0
    };
}

function diffTableColumns(
    prevTable: TableSchema,
    nextTable: TableSchema,
    renamedCols: Map<string, string>,
    statementsUp: string[],
    statementsDown: string[]
): void {
    const prevColsByName = new Map(prevTable.columns.map(c => [c.name, c]));
    const nextColsByName = new Map(nextTable.columns.map(c => [c.name, c]));
    const consumedPrevCols = new Set<string>();

    for (const nextCol of nextTable.columns) {
        const oldColName = renamedCols.get(nextCol.name) ?? nextCol.name;
        const prevCol = prevColsByName.get(oldColName);

        if (renamedCols.has(nextCol.name) && prevCol) {
            statementsUp.push(
                `ALTER TABLE "${nextTable.name}" RENAME COLUMN "${oldColName}" TO "${nextCol.name}";`
            );
            statementsDown.push(
                `ALTER TABLE "${nextTable.name}" RENAME COLUMN "${nextCol.name}" TO "${oldColName}";`
            );
        }

        if (!prevCol) {
            statementsUp.push(
                `ALTER TABLE "${nextTable.name}" ADD COLUMN ${buildColumnDefinition(nextCol)};`
            );
            statementsDown.push(
                `ALTER TABLE "${nextTable.name}" DROP COLUMN IF EXISTS "${nextCol.name}";`
            );
            continue;
        }

        consumedPrevCols.add(prevCol.name);

        // Check type change (ignore SERIAL <-> INTEGER equivalence if both PK)
        if (!areSqlTypesEquivalent(prevCol.sqlType, nextCol.sqlType)) {
            statementsUp.push(
                `ALTER TABLE "${nextTable.name}" ALTER COLUMN "${nextCol.name}" TYPE ${nextCol.sqlType};`
            );
            statementsDown.push(
                `ALTER TABLE "${nextTable.name}" ALTER COLUMN "${nextCol.name}" TYPE ${prevCol.sqlType};`
            );
        }

        // Check nullability change
        if (prevCol.nullable !== nextCol.nullable && !nextCol.primaryKey) {
            if (nextCol.nullable) {
                statementsUp.push(
                    `ALTER TABLE "${nextTable.name}" ALTER COLUMN "${nextCol.name}" DROP NOT NULL;`
                );
                statementsDown.push(
                    `ALTER TABLE "${nextTable.name}" ALTER COLUMN "${nextCol.name}" SET NOT NULL;`
                );
            } else {
                statementsUp.push(
                    `ALTER TABLE "${nextTable.name}" ALTER COLUMN "${nextCol.name}" SET NOT NULL;`
                );
                statementsDown.push(
                    `ALTER TABLE "${nextTable.name}" ALTER COLUMN "${nextCol.name}" DROP NOT NULL;`
                );
            }
        }

        // Check default change
        const prevDef = prevCol.default ?? '';
        const nextDef = nextCol.default ?? '';
        if (prevDef !== nextDef) {
            if (nextDef) {
                statementsUp.push(
                    `ALTER TABLE "${nextTable.name}" ALTER COLUMN "${nextCol.name}" SET DEFAULT ${nextDef};`
                );
            } else {
                statementsUp.push(
                    `ALTER TABLE "${nextTable.name}" ALTER COLUMN "${nextCol.name}" DROP DEFAULT;`
                );
            }

            if (prevDef) {
                statementsDown.push(
                    `ALTER TABLE "${nextTable.name}" ALTER COLUMN "${nextCol.name}" SET DEFAULT ${prevDef};`
                );
            } else {
                statementsDown.push(
                    `ALTER TABLE "${nextTable.name}" ALTER COLUMN "${nextCol.name}" DROP DEFAULT;`
                );
            }
        }
    }

    for (const prevCol of prevTable.columns) {
        if (!consumedPrevCols.has(prevCol.name) && !nextColsByName.has(prevCol.name)) {
            statementsUp.push(
                `ALTER TABLE "${nextTable.name}" DROP COLUMN IF EXISTS "${prevCol.name}";`
            );
            statementsDown.push(
                `ALTER TABLE "${nextTable.name}" ADD COLUMN ${buildColumnDefinition(prevCol)};`
            );
        }
    }
}

function diffTableForeignKeys(
    prevTable: TableSchema | undefined,
    nextTable: TableSchema,
    allNextTables: Map<string, TableSchema>,
    statementsUp: string[],
    statementsDown: string[]
): void {
    const prevFkKeys = new Set(
        (prevTable?.relations ?? [])
            .filter(r => r.type === 'manyToOne')
            .map(r => `${r.localField}->${r.targetTable}.${r.foreignField}`)
    );

    for (const rel of nextTable.relations) {
        if (rel.type !== 'manyToOne') continue;

        const targetTable = allNextTables.get(rel.targetTable);
        if (!targetTable) continue;

        const localCol = nextTable.columns.find(
            c => c.property === rel.localField || c.name === rel.localField
        );
        const foreignCol = targetTable.columns.find(
            c => c.property === rel.foreignField || c.name === rel.foreignField
        );

        if (!localCol || !foreignCol) continue;

        const key = `${rel.localField}->${rel.targetTable}.${rel.foreignField}`;
        if (prevFkKeys.has(key)) continue;

        const constraintName = `fk_${nextTable.name}_${localCol.name}_${targetTable.name}`;
        statementsUp.push(
            `ALTER TABLE "${nextTable.name}" ADD CONSTRAINT "${constraintName}" FOREIGN KEY ("${localCol.name}") REFERENCES "${targetTable.name}" ("${foreignCol.name}");`
        );
        statementsDown.push(
            `ALTER TABLE "${nextTable.name}" DROP CONSTRAINT IF EXISTS "${constraintName}";`
        );
    }
}

function buildCreateTableSql(table: TableSchema): string {
    const colLines = table.columns.map(c => `    ${buildColumnDefinition(c)}`);
    const pkCols = table.columns.filter(c => c.primaryKey).map(c => `"${c.name}"`);

    if (pkCols.length > 1 || (pkCols.length === 1 && !table.columns.some(c => c.primaryKey && isSerialType(c.sqlType)))) {
        // Inline PRIMARY KEY is already added on single PK if needed, or composite PK here
        if (pkCols.length > 1) {
            colLines.push(`    PRIMARY KEY (${pkCols.join(', ')})`);
        }
    }

    return `CREATE TABLE IF NOT EXISTS "${table.name}" (\n${colLines.join(',\n')}\n);`;
}

function buildColumnDefinition(col: ColumnSchema): string {
    const parts = [`"${col.name}"`, col.sqlType];

    if (col.primaryKey) {
        parts.push('PRIMARY KEY');
    } else if (!col.nullable) {
        parts.push('NOT NULL');
    }

    if (col.unique && !col.primaryKey) {
        parts.push('UNIQUE');
    }

    if (col.default && !isSerialType(col.sqlType)) {
        parts.push(`DEFAULT ${col.default}`);
    }

    return parts.join(' ');
}

function isSerialType(sqlType: string): boolean {
    const upper = sqlType.toUpperCase();
    return upper === 'SERIAL' || upper === 'BIGSERIAL' || upper === 'SMALLSERIAL';
}

function areSqlTypesEquivalent(a: string, b: string): boolean {
    const normA = normalizeSqlType(a);
    const normB = normalizeSqlType(b);
    if (normA === normB) return true;
    if (
        (normA === 'SERIAL' && normB === 'INTEGER') ||
        (normA === 'INTEGER' && normB === 'SERIAL')
    ) {
        return true;
    }
    if (
        (normA === 'BIGSERIAL' && normB === 'BIGINT') ||
        (normA === 'BIGINT' && normB === 'BIGSERIAL')
    ) {
        return true;
    }
    return false;
}

function normalizeSqlType(value: string): string {
    const upper = value.trim().toUpperCase();
    if (upper === 'INT4' || upper === 'INT') return 'INTEGER';
    if (upper === 'INT8' ) return 'BIGINT';
    if (upper === 'INT2' ) return 'SMALLINT';
    if (upper === 'BOOL' ) return 'BOOLEAN';
    if (upper === 'CHARACTER VARYING' ) return 'VARCHAR';
    return upper;
}

function diffManyToManyTables(
    prevByName: Map<string, TableSchema>,
    nextByName: Map<string, TableSchema>,
    statementsUp: string[],
    statementsDown: string[]
): void {
    const junctionKeys = new Set<string>();

    for (const nextTable of nextByName.values()) {
        for (const rel of nextTable.relations) {
            if (rel.type !== 'manyToMany' || !rel.through) continue;

            const key = `${rel.through}:${nextTable.name}:${rel.targetTable}`;
            if (junctionKeys.has(key)) continue;
            junctionKeys.add(key);

            const targetTable = nextByName.get(rel.targetTable);
            if (!targetTable) continue;

            const sourceColumn = nextTable.columns.find(c =>
                c.property === rel.throughLocalField || c.name === rel.throughLocalField
            );
            const targetColumn = targetTable.columns.find(c =>
                c.property === rel.throughForeignField || c.name === rel.throughForeignField
            );

            if (!sourceColumn || !targetColumn) continue;

            const alreadyExists = Array.from(prevByName.values()).some(table => table.name === rel.through);
            if (alreadyExists) continue;

            statementsUp.push(
                `CREATE TABLE IF NOT EXISTS "${rel.through}" (\n` +
                `    "${rel.throughLocalField}" ${sourceColumn.sqlType} NOT NULL,\n` +
                `    "${rel.throughForeignField}" ${targetColumn.sqlType} NOT NULL,\n` +
                `    PRIMARY KEY ("${rel.throughLocalField}", "${rel.throughForeignField}"),\n` +
                `    CONSTRAINT "fk_${rel.through}_${nextTable.name}" FOREIGN KEY ("${rel.throughLocalField}") REFERENCES "${nextTable.name}" ("${sourceColumn.name}"),\n` +
                `    CONSTRAINT "fk_${rel.through}_${targetTable.name}" FOREIGN KEY ("${rel.throughForeignField}") REFERENCES "${targetTable.name}" ("${targetColumn.name}")\n` +
                `);`
            );
            statementsDown.push(`DROP TABLE IF EXISTS "${rel.through}" CASCADE;`);
        }
    }
}
