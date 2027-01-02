import { readFileSync } from 'node:fs';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { FileSet, StartingFile } from './contracts.ts';

const SEEDS = new URL('./seeds/', import.meta.url);

export function read_starting_files(sql: ReadSql, file_set?: FileSet): StartingFile[] {
  const columns = 'SELECT file_set,path,read_when,text FROM starting_files';
  return file_set === undefined
    ? sql.all<StartingFile>(`${columns} ORDER BY file_set,path`)
    : sql.all<StartingFile>(`${columns} WHERE file_set=? ORDER BY path`, [file_set]);
}
export function find_starting_file(
  sql: ReadSql,
  file_set: FileSet,
  path: string,
): StartingFile | null {
  return (
    sql.get<StartingFile>(
      'SELECT file_set,path,read_when,text FROM starting_files WHERE file_set=? AND path=?',
      [file_set, path],
    ) ?? null
  );
}
export function write_starting_file(
  tx: TransactionSql,
  { file_set, path, read_when, text }: StartingFile,
  now: number,
): void {
  tx.run(
    'INSERT INTO starting_files(file_set,path,read_when,text,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(file_set,path) DO UPDATE SET read_when=excluded.read_when,text=excluded.text,updated_at=excluded.updated_at',
    [file_set, path, read_when, text, now],
  );
}
export function remove_starting_file(tx: TransactionSql, file_set: FileSet, path: string): void {
  tx.run('DELETE FROM starting_files WHERE file_set=? AND path=?', [file_set, path]);
}
export function remove_starting_files_of_type(tx: TransactionSql, worker_type: string): void {
  tx.run('DELETE FROM starting_files WHERE file_set=?', [`worker-type:${worker_type}`]);
}

interface Seed {
  sets: FileSet[];
  path: string;
  read_when: string;
  seed: string;
}
export function seed_starting_files(tx: TransactionSql): void {
  const seeds = JSON.parse(readFileSync(new URL('index.json', SEEDS), 'utf8')) as Seed[];
  for (const { sets, path, read_when, seed } of seeds) {
    const text = readFileSync(new URL(seed, SEEDS), 'utf8');
    for (const file_set of sets) write_starting_file(tx, { file_set, path, read_when, text }, 0);
  }
}
