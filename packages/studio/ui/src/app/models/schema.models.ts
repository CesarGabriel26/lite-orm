export interface ColumnSchema {
  property: string;
  name: string;
  sqlType: string;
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
  name: string;
  className: string;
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

export interface SchemaLoadResponse {
  entities: SchemaSnapshot;
  database: SchemaSnapshot;
  dbConnected: boolean;
  dbError?: string;
  diff: MigrationPlan;
}

export interface MigrationStatusItem {
  name: string;
  status: 'applied' | 'pending';
  checksum: string;
  executedAt?: string;
  checksumChanged?: boolean;
}

export interface SaveSchemaRequest {
  baseline?: SchemaSnapshot;
  nextSchema: SchemaSnapshot;
  intents?: DiffIntent[];
  syncEntities?: boolean;
  migrationMode: 'create' | 'update' | 'none';
  migrationName?: string;
  existingFileName?: string;
  customUpSql?: string;
  customDownSql?: string;
}

export interface SaveSchemaResponse {
  ok: boolean;
  entities: {
    updatedFiles: string[];
    createdFiles: string[];
  };
  migration: {
    fileName: string;
    filePath: string;
    content: string;
  } | null;
  diff: MigrationPlan;
}
