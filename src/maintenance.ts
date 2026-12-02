import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { UnionError } from './errors.js';

// Shared request leases drain before the updater takes an exclusive lease across restart/recovery.
export function maintenanceLease(stateDirectory: string, exclusive = false): DatabaseSync {
  const database = new DatabaseSync(path.join(stateDirectory, 'maintenance.sqlite'));
  try {
    database.exec(exclusive ? 'BEGIN EXCLUSIVE' : 'BEGIN; SELECT count(*) FROM sqlite_schema;');
    return database;
  } catch (error) {
    database.close();
    if ([5, 6].includes((error as { errcode?: number }).errcode ?? 0)) {
      throw new UnionError('UPDATE_IN_PROGRESS', 'An update is draining or restarting this runtime; retry after maintenance finishes.');
    }
    throw error;
  }
}
