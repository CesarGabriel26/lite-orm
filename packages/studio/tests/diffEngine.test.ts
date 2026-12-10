import test from 'node:test';
import assert from 'node:assert/strict';
import { computeSchemaDiff } from '../src/diff/diffEngine.ts';
import type { SchemaSnapshot } from '../src/types.ts';

test('computeSchemaDiff generates CREATE TABLE and FOREIGN KEY for new tables', () => {
    const prev: SchemaSnapshot = { tables: [] };
    const next: SchemaSnapshot = {
        tables: [
            {
                name: 'users',
                className: 'User',
                primaryKeys: ['id'],
                columns: [
                    {
                        property: 'id',
                        name: 'id',
                        sqlType: 'SERIAL',
                        tsType: 'number',
                        nullable: false,
                        primaryKey: true,
                        generated: true,
                        unique: false
                    },
                    {
                        property: 'email',
                        name: 'email',
                        sqlType: 'VARCHAR(255)',
                        tsType: 'string',
                        nullable: false,
                        primaryKey: false,
                        generated: false,
                        unique: true
                    }
                ],
                relations: []
            },
            {
                name: 'posts',
                className: 'Post',
                primaryKeys: ['id'],
                columns: [
                    {
                        property: 'id',
                        name: 'id',
                        sqlType: 'SERIAL',
                        tsType: 'number',
                        nullable: false,
                        primaryKey: true,
                        generated: true,
                        unique: false
                    },
                    {
                        property: 'authorId',
                        name: 'author_id',
                        sqlType: 'INTEGER',
                        tsType: 'number',
                        nullable: false,
                        primaryKey: false,
                        generated: false,
                        unique: false
                    }
                ],
                relations: [
                    {
                        property: 'author',
                        type: 'manyToOne',
                        targetTable: 'users',
                        targetClassName: 'User',
                        localField: 'authorId',
                        foreignField: 'id'
                    }
                ]
            }
        ]
    };

    const plan = computeSchemaDiff(prev, next);
    assert.equal(plan.hasChanges, true);
    assert.match(plan.upSql, /CREATE TABLE IF NOT EXISTS "users"/);
    assert.match(plan.upSql, /"email" VARCHAR\(255\) NOT NULL UNIQUE/);
    assert.match(plan.upSql, /ADD CONSTRAINT "fk_posts_author_id_users" FOREIGN KEY \("author_id"\) REFERENCES "users" \("id"\)/);
    assert.match(plan.downSql, /DROP TABLE IF EXISTS "users" CASCADE/);
});

test('computeSchemaDiff uses RENAME_COLUMN intent instead of DROP + ADD', () => {
    const prev: SchemaSnapshot = {
        tables: [
            {
                name: 'users',
                className: 'User',
                primaryKeys: ['id'],
                columns: [
                    {
                        property: 'id',
                        name: 'id',
                        sqlType: 'SERIAL',
                        tsType: 'number',
                        nullable: false,
                        primaryKey: true,
                        generated: true,
                        unique: false
                    },
                    {
                        property: 'nome',
                        name: 'nome',
                        sqlType: 'VARCHAR(255)',
                        tsType: 'string',
                        nullable: false,
                        primaryKey: false,
                        generated: false,
                        unique: false
                    }
                ],
                relations: []
            }
        ]
    };

    const next: SchemaSnapshot = {
        tables: [
            {
                ...prev.tables[0],
                columns: [
                    prev.tables[0].columns[0],
                    {
                        ...prev.tables[0].columns[1],
                        property: 'fullName',
                        name: 'full_name'
                    }
                ]
            }
        ]
    };

    const plan = computeSchemaDiff(prev, next, [
        {
            type: 'RENAME_COLUMN',
            tableName: 'users',
            oldColumn: 'nome',
            newColumn: 'full_name'
        }
    ]);

    assert.match(plan.upSql, /ALTER TABLE "users" RENAME COLUMN "nome" TO "full_name";/);
    assert.doesNotMatch(plan.upSql, /DROP COLUMN/);
    assert.match(plan.downSql, /ALTER TABLE "users" RENAME COLUMN "full_name" TO "nome";/);
});
