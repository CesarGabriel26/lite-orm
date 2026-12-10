import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import {
  DiffIntent,
  MigrationPlan,
  MigrationStatusItem,
  SaveSchemaRequest,
  SaveSchemaResponse,
  SchemaLoadResponse,
  SchemaSnapshot
} from '../models/schema.models';

@Injectable({ providedIn: 'root' })
export class StudioApiService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = '';

  loadSchema(): Observable<SchemaLoadResponse> {
    return this.http.get<SchemaLoadResponse>(`${this.baseUrl}/api/schema`);
  }

  previewDiff(
    baseline: SchemaSnapshot,
    nextSchema: SchemaSnapshot,
    intents: DiffIntent[]
  ): Observable<MigrationPlan> {
    return this.http.post<MigrationPlan>(`${this.baseUrl}/api/diff`, {
      baseline,
      nextSchema,
      intents
    });
  }

  saveChanges(payload: SaveSchemaRequest): Observable<SaveSchemaResponse> {
    return this.http.post<SaveSchemaResponse>(`${this.baseUrl}/api/save`, payload);
  }

  listMigrations(): Observable<{
    dbConnected: boolean;
    dbError?: string;
    migrations: MigrationStatusItem[];
  }> {
    return this.http.get<{
      dbConnected: boolean;
      dbError?: string;
      migrations: MigrationStatusItem[];
    }>(`${this.baseUrl}/api/migrations`);
  }

  readMigration(name: string): Observable<{ name: string; content: string }> {
    return this.http.get<{ name: string; content: string }>(
      `${this.baseUrl}/api/migrations/${encodeURIComponent(name)}`
    );
  }

  updateMigrationRaw(name: string, content: string): Observable<{ ok: boolean; name: string }> {
    return this.http.put<{ ok: boolean; name: string }>(
      `${this.baseUrl}/api/migrations/${encodeURIComponent(name)}`,
      { content }
    );
  }

  runPendingMigrations(): Observable<{ applied: string[]; skipped: string[] }> {
    return this.http.post<{ applied: string[]; skipped: string[] }>(
      `${this.baseUrl}/api/migrations/run`,
      {}
    );
  }

  rollbackLastMigration(): Observable<{ rolledBack: string | null }> {
    return this.http.post<{ rolledBack: string | null }>(
      `${this.baseUrl}/api/migrations/rollback`,
      {}
    );
  }
}
