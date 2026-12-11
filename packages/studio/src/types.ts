import type { PoolConfig } from 'pg';

export interface StudioConfig {
    entities: string[];
    migrationsDir: string;
    entitiesDir?: string;
    tableName: string;
    connection?: PoolConfig | string;
    port: number;
}

export interface ColumnSchema {
    /** Property name in TypeScript class (e.g. createdAt) */
    property: string;
    /** Real column name in PostgreSQL (e.g. created_at) */
    name: string;
    /** Normalized PostgreSQL type (e.g. INTEGER, VARCHAR(255), BOOLEAN, TIMESTAMP, JSONB) */
    sqlType: string;
    /** TypeScript type string (e.g. number, string, boolean, Date) */
    tsType: string;
    nullable: boolean;
    primaryKey: boolean;
    generated: boolean;
    unique: boolean;
    default?: string;
}

export type RelationKind = 'oneToMany' | 'manyToOne' | 'oneToOne' | 'manyToMany';

export interface RelationSchema {
    property: string;
    type: RelationKind;
    targetTable: string;
    targetClassName: string;
    localField: string;
    foreignField: string;
    alias?: string;
    through?: string;
    throughLocalField?: string;
    throughForeignField?: string;
}

export interface TableSchema {
    /** Real table name in PostgreSQL */
    name: string;
    /** TypeScript class name (e.g. User) */
    className: string;
    /** Absolute path to the .entity.ts file */
    filePath?: string;
    primaryKeys: string[];
    columns: ColumnSchema[];
    relations: RelationSchema[];
}

export interface SchemaSnapshot {
    tables: TableSchema[];
}

export type DiffIntent =
    | {
        type: 'RENAME_TABLE';
        oldName: string;
        newName: string;
    }
    | {
        type: 'RENAME_COLUMN';
        tableName: string;
        oldColumn: string;
        newColumn: string;
    };

export interface MigrationPlan {
    upSql: string;
    downSql: string;
    statementsUp: string[];
    statementsDown: string[];
    hasChanges: boolean;
}
