/** What the test home with invented emails uses of Connections. Nothing else comes in here. */
export { insert_account } from '../accounts/data.ts';
export { insert_draft, write_draft } from '../drafts/data.ts';
export { input_refusal } from '../drafts/input_rules.ts';
export { write_permissions } from '../permissions/data.ts';
export { connection_paths } from '../vault.ts';
export { answer_of, InventedConnector } from './invented_connector.ts';
export type { ConnectorAnswer, InventedAction } from './invented_connector.ts';
