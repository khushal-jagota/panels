import type { ReadSql } from '../core/database/contracts.ts';
import type { ManagerPageDocument as PageDocument } from './contracts.ts';
export interface PageReadingsPart {
  part?: string;
  ranges?: string;
  chart_ranges?: string;
}
export interface ManagerDocumentDependencies {
  prepare_rich_document(document: unknown): PageDocument;
  validate_page_bindings(sql: ReadSql, document: PageDocument): void;
  document_readings(
    sql: ReadSql,
    subject: { id: string; page: PageDocument; revision: number },
    now: Date,
    calendar_iso?: string,
    part?: PageReadingsPart,
  ): Record<string, unknown>;
  document_readings_revision(
    sql: ReadSql,
    subject: { id: string; page: PageDocument; revision: number },
    now: Date,
    calendar_iso?: string,
  ): string;
}
let dependencies: ManagerDocumentDependencies | undefined;
export function configure_manager_documents(value: ManagerDocumentDependencies): void {
  dependencies = value;
}
export function manager_document_dependencies(): ManagerDocumentDependencies {
  if (!dependencies)
    throw new Error(
      'Manager page chart, measure, formula, and dataset dependencies are not composed',
    );
  return dependencies;
}
