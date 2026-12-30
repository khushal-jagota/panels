import type { CanonicalSkillSnapshot } from '../../wire.generated.ts';
import type { SkillForm } from '../../../drivers/core/manifest.ts';
import type { ROLE_SKILL_NAMES } from '../../skills.ts';
export interface SkillInstallation {
  snapshot: CanonicalSkillSnapshot;
  root: string;
  native_home: string;
  legacy_server_skill_parent?: string;
  native_skills_directory: string;
  skill_form: SkillForm;
  owner_kind: keyof typeof ROLE_SKILL_NAMES;
}
export type PersonalUpdate = {
  root: string;
  homes: import('./legacy_server_links.ts').AccountSkillHome[];
  copies: import('./transfer.ts').PersonalCopy[];
};
export type SkillRequest =
  | { id: number; install: SkillInstallation }
  | { id: number; update: PersonalUpdate }
  | { stop: true };
export type SkillReply =
  | { id: number; generation: string; issues: string[] }
  | { id: number; error: { name: string; message: string; code?: string }; fatal?: boolean }
  | { cleanup_error: { name: string; message: string } };
export const SKILL_LOCK_RETRY_MS = 50;
