import { Kind, parse } from 'graphql';
import type { DocumentNode } from 'graphql';

/** Null means that this is not a GraphQL text. */
export function graphql_document(query: unknown): DocumentNode | null {
  if (typeof query !== 'string') return null;
  try {
    return parse(query, { noLocation: true });
  } catch {
    return null;
  }
}
/** The changes that a GraphQL text asks for. Null means that the text is not clear. */
export function mutations(query: unknown): string[] | null {
  const document = graphql_document(query);
  if (document === null) return null;
  const found: string[] = [];
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) continue;
    if (definition.kind !== Kind.OPERATION_DEFINITION) return null;
    if (definition.operation === 'query') continue;
    for (const selection of definition.selectionSet.selections) {
      // A fragment can hold changes that this does not follow.
      if (selection.kind !== Kind.FIELD) return null;
      found.push(selection.name.value);
    }
  }
  return found;
}
