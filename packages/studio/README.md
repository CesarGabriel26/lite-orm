# lite-orm Studio

Editor visual de schemas e gerenciador de migrations para `@raymondfox/lite-orm`.

## Instalação

```bash
npm install @raymondfox/lite-orm-studio @raymondfox/lite-orm pg
```

## Configuração

Crie `lite-orm.config.ts` na raiz do projeto:

```ts
export default {
  entities: ['src/**/*.entity.ts'],
  entitiesDir: 'src/entities',
  migrationsDir: 'src/migrations',
  tableName: '_lite_orm_migrations',
  port: 4983,
  connection: {
    host: 'localhost',
    port: 5432,
    user: 'postgres',
    password: 'postgres',
    database: 'app'
  }
};
```

## Uso

```bash
npx lite-orm-studio
npx lite-orm-studio status
npx lite-orm-studio migrate
npx lite-orm-studio rollback
```

Use `npx lite-orm-studio --no-open` para iniciar sem abrir o navegador automaticamente.

## Desenvolvimento deste repositório

Na raiz da ORM:

```bash
npm run test:editor
npm run build:editor
npm run studio:local
npm run pack:editor
npm run publish:editor
```

O comando `studio:local` compila o backend e a UI Angular antes de iniciar o Studio.
