import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { StudioApiService } from './services/studio-api.service';
import {
  ColumnSchema,
  DiffIntent,
  MigrationPlan,
  MigrationStatusItem,
  RelationKind,
  RelationSchema,
  SchemaSnapshot,
  TableSchema
} from './models/schema.models';

interface NodePosition {
  x: number;
  y: number;
}

interface VisualEdge {
  id: string;
  path: string;
  labelX: number;
  labelY: number;
  label: string;
  sourceTable: string;
  targetTable: string;
}

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css'
})
export class AppComponent implements OnInit {
  private readonly api = inject(StudioApiService);

  activeTab = signal<'canvas' | 'migrations'>('canvas');
  loading = signal(false);
  saving = signal(false);
  toast = signal<{ type: 'success' | 'error'; text: string } | null>(null);

  dbConnected = signal(false);
  dbError = signal<string | undefined>(undefined);

  baseline = signal<SchemaSnapshot>({ tables: [] });
  schema = signal<SchemaSnapshot>({ tables: [] });
  intents = signal<DiffIntent[]>([]);

  selectedTableName = signal<string | null>(null);
  positions = signal<Record<string, NodePosition>>({});

  // Canvas pan & zoom
  panX = signal(40);
  panY = signal(40);
  zoom = signal(1);

  private draggingNode: string | null = null;
  private dragStartX = 0;
  private dragStartY = 0;
  private nodeStartX = 0;
  private nodeStartY = 0;
  private panning = false;
  private panStartX = 0;
  private panStartY = 0;

  // Drag-to-connect relation state
  connectingFrom = signal<{
    table: string;
    column: ColumnSchema;
    startX: number;
    startY: number;
    currX: number;
    currY: number;
  } | null>(null);

  pendingRelationModal = signal<{
    sourceTable: string;
    sourceCol: ColumnSchema;
    targetTable: string;
    targetCol: ColumnSchema;
    type: RelationKind;
    property: string;
    through: string;
    throughLocalField: string;
    throughForeignField: string;
  } | null>(null);

  // Save & Migration Modal
  showSaveModal = signal(false);
  syncEntities = signal(true);
  migrationMode = signal<'create' | 'update' | 'none'>('create');
  migrationName = signal('schema_update');
  existingFileName = signal('');
  previewPlan = signal<MigrationPlan>({
    upSql: '',
    downSql: '',
    statementsUp: [],
    statementsDown: [],
    hasChanges: false
  });
  editableUpSql = signal('');
  editableDownSql = signal('');
  sqlPreviewTab = signal<'up' | 'down'>('up');

  // Migrations Tab
  migrations = signal<MigrationStatusItem[]>([]);
  selectedMigrationName = signal<string | null>(null);
  selectedMigrationContent = signal('');

  readonly sqlTypes = [
    'SERIAL',
    'BIGSERIAL',
    'INTEGER',
    'BIGINT',
    'VARCHAR(255)',
    'VARCHAR(120)',
    'TEXT',
    'BOOLEAN',
    'TIMESTAMP',
    'TIMESTAMPTZ',
    'DATE',
    'UUID',
    'NUMERIC(10,2)',
    'JSONB',
    'TEXT[]',
    'INTEGER[]'
  ];

  selectedTable = computed(() => {
    const name = this.selectedTableName();
    if (!name) return null;
    return this.schema().tables.find(t => t.name === name) ?? null;
  });

  edges = computed<VisualEdge[]>(() => {
    const tables = this.schema().tables;
    const posMap = this.positions();
    const tableMap = new Map(tables.map(t => [t.name, t]));
    const result: VisualEdge[] = [];

    for (const table of tables) {
      const srcPos = posMap[table.name] ?? { x: 0, y: 0 };
      for (const rel of table.relations) {
        const target = tableMap.get(rel.targetTable);
        if (!target) continue;
        const tgtPos = posMap[target.name] ?? { x: 300, y: 0 };

        const srcColIdx = Math.max(
          0,
          table.columns.findIndex(
            c => c.property === rel.localField || c.name === rel.localField
          )
        );
        const tgtColIdx = Math.max(
          0,
          target.columns.findIndex(
            c => c.property === rel.foreignField || c.name === rel.foreignField
          )
        );

        const nodeWidth = 270;
        const headerHeight = 44;
        const rowHeight = 30;

        const srcOnLeft = tgtPos.x < srcPos.x;
        const x1 = srcOnLeft ? srcPos.x : srcPos.x + nodeWidth;
        const y1 = srcPos.y + headerHeight + srcColIdx * rowHeight + 15;
        const x2 = srcOnLeft ? tgtPos.x + nodeWidth : tgtPos.x;
        const y2 = tgtPos.y + headerHeight + tgtColIdx * rowHeight + 15;

        const dx = Math.max(60, Math.abs(x2 - x1) * 0.5);
        const c1x = srcOnLeft ? x1 - dx : x1 + dx;
        const c2x = srcOnLeft ? x2 + dx : x2 - dx;

        const path = `M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}`;
        const label =
          rel.type === 'manyToOne' ? 'N:1'
            : rel.type === 'oneToMany' ? '1:N'
            : rel.type === 'manyToMany' ? 'N:N'
            : '1:1';

        result.push({
          id: `${table.name}.${rel.property}->${target.name}`,
          path,
          labelX: (x1 + x2) / 2,
          labelY: (y1 + y2) / 2,
          label,
          sourceTable: table.name,
          targetTable: target.name
        });
      }
    }

    return result;
  });

  ngOnInit(): void {
    this.reloadAll();
  }

  reloadAll(): void {
    this.loading.set(true);
    this.api.loadSchema().subscribe({
      next: res => {
        this.baseline.set(structuredClone(res.entities));
        this.schema.set(structuredClone(res.entities));
        this.intents.set([]);
        this.dbConnected.set(res.dbConnected);
        this.dbError.set(res.dbError);
        this.ensureNodePositions(res.entities.tables);
        if (!this.selectedTableName() && res.entities.tables.length > 0) {
          this.selectedTableName.set(res.entities.tables[0].name);
        }
        this.loading.set(false);
      },
      error: err => {
        this.loading.set(false);
        this.showToast('error', err?.error?.error ?? 'Failed to load schema');
      }
    });

    this.loadMigrationsList();
  }

  loadMigrationsList(): void {
    this.api.listMigrations().subscribe({
      next: res => {
        this.migrations.set(res.migrations);
        if (!this.existingFileName() && res.migrations.length > 0) {
          this.existingFileName.set(res.migrations[res.migrations.length - 1].name);
        }
      }
    });
  }

  ensureNodePositions(tables: TableSchema[]): void {
    const current = { ...this.positions() };
    let idx = 0;
    for (const t of tables) {
      if (!current[t.name]) {
        const col = idx % 3;
        const row = Math.floor(idx / 3);
        current[t.name] = {
          x: 40 + col * 340,
          y: 40 + row * 280
        };
      }
      idx++;
    }
    this.positions.set(current);
  }

  autoLayout(): void {
    const next: Record<string, NodePosition> = {};
    this.schema().tables.forEach((t, idx) => {
      const col = idx % 3;
      const row = Math.floor(idx / 3);
      next[t.name] = {
        x: 40 + col * 340,
        y: 40 + row * 280
      };
    });
    this.positions.set(next);
    this.panX.set(30);
    this.panY.set(30);
    this.zoom.set(1);
  }

  // Canvas interactions
  onCanvasMouseDown(event: MouseEvent): void {
    if (event.target !== event.currentTarget) return;
    this.panning = true;
    this.panStartX = event.clientX - this.panX();
    this.panStartY = event.clientY - this.panY();
  }

  onCanvasMouseMove(event: MouseEvent): void {
    const conn = this.connectingFrom();
    if (conn) {
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
      const x = (event.clientX - rect.left - this.panX()) / this.zoom();
      const y = (event.clientY - rect.top - this.panY()) / this.zoom();
      this.connectingFrom.set({ ...conn, currX: x, currY: y });
      return;
    }

    if (this.draggingNode) {
      const dx = (event.clientX - this.dragStartX) / this.zoom();
      const dy = (event.clientY - this.dragStartY) / this.zoom();
      const pos = { ...this.positions() };
      pos[this.draggingNode] = {
        x: Math.round(this.nodeStartX + dx),
        y: Math.round(this.nodeStartY + dy)
      };
      this.positions.set(pos);
      return;
    }

    if (this.panning) {
      this.panX.set(event.clientX - this.panStartX);
      this.panY.set(event.clientY - this.panStartY);
    }
  }

  onCanvasMouseUp(): void {
    this.draggingNode = null;
    this.panning = false;
    if (this.connectingFrom()) {
      this.connectingFrom.set(null);
    }
  }

  onWheel(event: WheelEvent): void {
    event.preventDefault();
    const delta = event.deltaY < 0 ? 0.08 : -0.08;
    const next = Math.min(2, Math.max(0.35, Number((this.zoom() + delta).toFixed(2))));
    this.zoom.set(next);
  }

  onNodeMouseDown(event: MouseEvent, tableName: string): void {
    event.stopPropagation();
    this.selectedTableName.set(tableName);
    this.draggingNode = tableName;
    this.dragStartX = event.clientX;
    this.dragStartY = event.clientY;
    const current = this.positions()[tableName] ?? { x: 0, y: 0 };
    this.nodeStartX = current.x;
    this.nodeStartY = current.y;
  }

  // Drag-to-connect relation handles
  startConnect(event: MouseEvent, tableName: string, col: ColumnSchema, colIndex: number): void {
    event.stopPropagation();
    event.preventDefault();
    const pos = this.positions()[tableName] ?? { x: 0, y: 0 };
    const startX = pos.x + 270;
    const startY = pos.y + 44 + colIndex * 30 + 15;
    this.connectingFrom.set({
      table: tableName,
      column: col,
      startX,
      startY,
      currX: startX,
      currY: startY
    });
  }

  completeConnect(event: MouseEvent, targetTable: string, targetCol: ColumnSchema): void {
    event.stopPropagation();
    const conn = this.connectingFrom();
    if (!conn || conn.table === targetTable) {
      this.connectingFrom.set(null);
      return;
    }

    this.connectingFrom.set(null);
    this.pendingRelationModal.set({
      sourceTable: conn.table,
      sourceCol: conn.column,
      targetTable,
      targetCol,
      type: 'manyToOne',
      property: this.toCamelCase(targetTable),
      through: `${conn.table}_${targetTable}`,
      throughLocalField: `${conn.table}_${conn.column.name}`,
      throughForeignField: `${targetTable}_${targetCol.name}`
    });
  }

  confirmCreateRelation(): void {
    const req = this.pendingRelationModal();
    if (!req) return;

    const next = structuredClone(this.schema());
    const srcTable = next.tables.find(t => t.name === req.sourceTable);
    const tgtTable = next.tables.find(t => t.name === req.targetTable);
    if (!srcTable || !tgtTable) return;

    const rel: RelationSchema = {
      property: req.property || this.toCamelCase(tgtTable.name),
      type: req.type,
      targetTable: tgtTable.name,
      targetClassName: tgtTable.className,
      localField: req.sourceCol.property,
      foreignField: req.targetCol.property,
      alias: req.property || this.toCamelCase(tgtTable.name),
      through: req.type === 'manyToMany' ? req.through : undefined,
      throughLocalField: req.type === 'manyToMany' ? req.throughLocalField : undefined,
      throughForeignField: req.type === 'manyToMany' ? req.throughForeignField : undefined
    };

    srcTable.relations.push(rel);
    this.schema.set(next);
    this.pendingRelationModal.set(null);
  }

  // Table & Column CRUD
  addNewTable(): void {
    const next = structuredClone(this.schema());
    const idx = next.tables.length + 1;
    const name = `new_table_${idx}`;
    const className = `NewTable${idx}`;

    const newTable: TableSchema = {
      name,
      className,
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
        }
      ],
      relations: []
    };

    next.tables.push(newTable);
    this.schema.set(next);
    this.ensureNodePositions(next.tables);
    this.selectedTableName.set(name);
  }

  deleteTable(tableName: string): void {
    const next = structuredClone(this.schema());
    next.tables = next.tables.filter(t => t.name !== tableName);
    this.schema.set(next);
    if (this.selectedTableName() === tableName) {
      this.selectedTableName.set(next.tables[0]?.name ?? null);
    }
  }

  renameTable(table: TableSchema, newName: string): void {
    const trimmed = newName.trim();
    if (!trimmed || trimmed === table.name) return;

    const oldName = table.name;
    const next = structuredClone(this.schema());
    const target = next.tables.find(t => t.name === oldName);
    if (!target) return;

    target.name = trimmed;
    for (const t of next.tables) {
      for (const rel of t.relations) {
        if (rel.targetTable === oldName) {
          rel.targetTable = trimmed;
        }
      }
    }

    const pos = { ...this.positions() };
    if (pos[oldName]) {
      pos[trimmed] = pos[oldName];
      delete pos[oldName];
      this.positions.set(pos);
    }

    this.intents.set([
      ...this.intents(),
      { type: 'RENAME_TABLE', oldName, newName: trimmed }
    ]);
    this.schema.set(next);
    this.selectedTableName.set(trimmed);
  }

  addColumn(table: TableSchema): void {
    const next = structuredClone(this.schema());
    const target = next.tables.find(t => t.name === table.name);
    if (!target) return;

    const colName = `column_${target.columns.length + 1}`;
    target.columns.push({
      property: this.toCamelCase(colName),
      name: colName,
      sqlType: 'VARCHAR(255)',
      tsType: 'string',
      nullable: true,
      primaryKey: false,
      generated: false,
      unique: false
    });
    this.schema.set(next);
  }

  renameColumn(table: TableSchema, col: ColumnSchema, newColName: string): void {
    const trimmed = newColName.trim();
    if (!trimmed || trimmed === col.name) return;

    const oldCol = col.name;
    const next = structuredClone(this.schema());
    const target = next.tables.find(t => t.name === table.name);
    const targetCol = target?.columns.find(c => c.name === oldCol);
    if (!targetCol) return;

    targetCol.name = trimmed;
    targetCol.property = this.toCamelCase(trimmed);

    this.intents.set([
      ...this.intents(),
      { type: 'RENAME_COLUMN', tableName: table.name, oldColumn: oldCol, newColumn: trimmed }
    ]);
    this.schema.set(next);
  }

  updateColumnSqlType(col: ColumnSchema, sqlType: string): void {
    col.sqlType = sqlType;
    col.tsType = this.mapSqlTypeToTs(sqlType);
    this.schema.set(structuredClone(this.schema()));
  }

  removeColumn(table: TableSchema, colName: string): void {
    const next = structuredClone(this.schema());
    const target = next.tables.find(t => t.name === table.name);
    if (!target) return;
    target.columns = target.columns.filter(c => c.name !== colName);
    this.schema.set(next);
  }

  removeRelation(table: TableSchema, property: string): void {
    const next = structuredClone(this.schema());
    const target = next.tables.find(t => t.name === table.name);
    if (!target) return;
    target.relations = target.relations.filter(r => r.property !== property);
    this.schema.set(next);
  }

  // Save & Migration Flow
  openSaveModal(): void {
    this.api.previewDiff(this.baseline(), this.schema(), this.intents()).subscribe({
      next: plan => {
        this.previewPlan.set(plan);
        this.editableUpSql.set(plan.upSql);
        this.editableDownSql.set(plan.downSql);
        this.showSaveModal.set(true);
      },
      error: err => {
        this.showToast('error', err?.error?.error ?? 'Failed to compute diff');
      }
    });
  }

  confirmSave(): void {
    this.saving.set(true);
    this.api
      .saveChanges({
        baseline: this.baseline(),
        nextSchema: this.schema(),
        intents: this.intents(),
        syncEntities: this.syncEntities(),
        migrationMode: this.migrationMode(),
        migrationName: this.migrationName(),
        existingFileName: this.existingFileName(),
        customUpSql: this.editableUpSql(),
        customDownSql: this.editableDownSql()
      })
      .subscribe({
        next: res => {
          this.saving.set(false);
          this.showSaveModal.set(false);
          const msgParts: string[] = [];
          if (res.entities.updatedFiles.length || res.entities.createdFiles.length) {
            msgParts.push(
              `Entities synced (${res.entities.updatedFiles.length + res.entities.createdFiles.length})`
            );
          }
          if (res.migration) {
            msgParts.push(`Migration: ${res.migration.fileName}`);
          }
          this.showToast('success', msgParts.join(' • ') || 'Saved');
          this.reloadAll();
        },
        error: err => {
          this.saving.set(false);
          this.showToast('error', err?.error?.error ?? 'Save failed');
        }
      });
  }

  // Migrations Manager
  selectMigration(item: MigrationStatusItem): void {
    this.selectedMigrationName.set(item.name);
    this.api.readMigration(item.name).subscribe({
      next: res => {
        this.selectedMigrationContent.set(res.content);
      }
    });
  }

  saveMigrationRaw(): void {
    const name = this.selectedMigrationName();
    if (!name) return;
    this.api.updateMigrationRaw(name, this.selectedMigrationContent()).subscribe({
      next: () => {
        this.showToast('success', `Updated ${name}`);
        this.loadMigrationsList();
      },
      error: err => this.showToast('error', err?.error?.error ?? 'Failed to update migration')
    });
  }

  runPending(): void {
    this.api.runPendingMigrations().subscribe({
      next: res => {
        this.showToast(
          'success',
          res.applied.length ? `Applied: ${res.applied.join(', ')}` : 'No pending migrations'
        );
        this.loadMigrationsList();
        this.reloadAll();
      },
      error: err => this.showToast('error', err?.error?.error ?? 'Migration execution failed')
    });
  }

  rollbackLast(): void {
    this.api.rollbackLastMigration().subscribe({
      next: res => {
        this.showToast(
          'success',
          res.rolledBack ? `Rolled back: ${res.rolledBack}` : 'Nothing to roll back'
        );
        this.loadMigrationsList();
        this.reloadAll();
      },
      error: err => this.showToast('error', err?.error?.error ?? 'Rollback failed')
    });
  }

  private showToast(type: 'success' | 'error', text: string): void {
    this.toast.set({ type, text });
    setTimeout(() => {
      if (this.toast()?.text === text) {
        this.toast.set(null);
      }
    }, 4500);
  }

  private toCamelCase(value: string): string {
    return value.replace(/_([a-z0-9])/g, (_, ch) => ch.toUpperCase());
  }

  private mapSqlTypeToTs(sqlType: string): string {
    const upper = sqlType.toUpperCase();
    if (upper.includes('INT') || upper.includes('SERIAL') || upper.includes('NUMERIC')) {
      return 'number';
    }
    if (upper.includes('BOOL')) return 'boolean';
    if (upper.includes('TIMESTAMP') || upper === 'DATE') return 'Date';
    if (upper.includes('JSON')) return 'Record<string, any>';
    if (upper.endsWith('[]')) return upper.includes('INT') ? 'number[]' : 'string[]';
    return 'string';
  }
}
