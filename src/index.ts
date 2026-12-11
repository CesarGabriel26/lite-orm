import {
    Repository,
    GenericRepository,
    getRepository,
    QueryExecutor
} from './driver/repository';

import {
    EntityConstructor,
    EntityResolver,
    FieldStructure,
    FieldType,
    RelationStructure,
    RelationType,
    TableStructure
} from './types/structure';

import {
    FindOptions,
    PaginateOptions,
    PaginatedResult,
    FindResult,
    BuiltQuery,
    PaginationConfig
} from './types/query';

import {
    Filter,
    FilterOperations,
    Sort,
    Fields
} from './types/filter';

import {
    field,
    table,
    getTableStructure,
    getRegisteredTables,
    getTableStructureByName,
    clearRegisteredTables,
    many_to_one,
    manyToOne,
    many_to_many,
    manyToMany,
    one_to_many,
    oneToMany,
    one_to_one,
    oneToOne,
    resolveEntityStructure,
    resolveRelatedStructure
} from './decorators';

import {
    runMigrations,
    ensureMigrationsTable,
    parseMigrationSql,
    computeMigrationChecksum,
    RunMigrationsOptions,
    AppliedMigrationRecord,
    ParsedMigrationSql
} from './migrations';

import {
    database,
    pool,
    initDatabase,
    getPool,
    getDatabase,
    closeDatabase,
    checkConnection,
    checkDatabaseHealth
} from './pool';

import {
    PgDatabase,
    TransactionContext
} from './driver/pg.driver';

import {
    SqlBuilder
} from './builders/sqlBuilder';

import {
    FilterBuilder
} from './builders/filterBuilder';

export {
    // Repositório e Execução
    Repository,
    GenericRepository,
    getRepository,
    QueryExecutor,

    // Database e Pool
    database,
    pool,
    initDatabase,
    getPool,
    getDatabase,
    closeDatabase,
    checkConnection,
    checkDatabaseHealth,
    PgDatabase,
    TransactionContext,

    // Decorators
    table,
    field,
    many_to_one,
    manyToOne,
    many_to_many,
    manyToMany,
    one_to_many,
    oneToMany,
    one_to_one,
    oneToOne,
    getTableStructure,
    getRegisteredTables,
    getTableStructureByName,
    clearRegisteredTables,
    resolveEntityStructure,
    resolveRelatedStructure,

    // Migrations
    runMigrations,
    ensureMigrationsTable,
    parseMigrationSql,
    computeMigrationChecksum,
    RunMigrationsOptions,
    AppliedMigrationRecord,
    ParsedMigrationSql,

    // Query & Filter Types
    FindOptions,
    PaginateOptions,
    PaginatedResult,
    FindResult,
    BuiltQuery,
    PaginationConfig,
    Filter,
    FilterOperations,
    Sort,
    Fields,

    // Metadados & Estruturas
    EntityConstructor,
    EntityResolver,
    FieldStructure,
    FieldType,
    RelationStructure,
    RelationType,
    TableStructure,

    // Builders internos
    SqlBuilder,
    FilterBuilder
};
