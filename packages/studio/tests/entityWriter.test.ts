import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { syncEntitiesWithTsMorph } from '../src/generator/entityWriter.ts';
import type { SchemaSnapshot } from '../src/types.ts';

test('syncEntitiesWithTsMorph preserves constructor, helper functions, and interfaces', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lite-orm-studio-test-'));
    const userFile = path.join(tmpDir, 'user.entity.ts');

    const initialCode = `import { table, field } from '@raymondfox/lite-orm';

export interface SafeUser {
    id: number;
    email: string;
}

@table('users')
export class User {
    constructor(data?: Partial<User>) {
        if (data) Object.assign(this, data);
    }

    @field({ primaryKey: true })
    id!: number;

    @field()
    email!: string;

    sanitizeUser(): SafeUser {
        return { id: this.id, email: this.email };
    }
}
`;
    await fs.writeFile(userFile, initialCode, 'utf8');

    const nextSchema: SchemaSnapshot = {
        tables: [
            {
                name: 'users',
                className: 'User',
                filePath: userFile,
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
                    },
                    {
                        property: 'isActive',
                        name: 'is_active',
                        sqlType: 'BOOLEAN',
                        tsType: 'boolean',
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

    const res = await syncEntitiesWithTsMorph({
        nextSchema,
        entitiesDir: tmpDir
    });

    assert.equal(res.updatedFiles.length, 1);
    const updated = await fs.readFile(userFile, 'utf8');

    assert.match(updated, /export interface SafeUser/);
    assert.match(updated, /constructor\(data\?: Partial<User>\)/);
    assert.match(updated, /sanitizeUser\(\): SafeUser/);
    assert.match(updated, /isActive!: boolean;/);
    assert.match(updated, /unique: true/);

    await fs.rm(tmpDir, { recursive: true, force: true });
});
