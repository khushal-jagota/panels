import type { DiscoveredSkill, SkillFile } from '../executor/wire.generated.ts';
export type {
  DiscoveryRequest,
  DiscoveryResult,
  DiscoveredSkill,
  SkillFile,
} from '../executor/wire.generated.ts';
export interface FoundSkill extends DiscoveredSkill {
  machine_id: string;
  computer: string;
}
export interface SavedSkill {
  inactive?: 'standard' | 'invalid';
  name: string;
  description: string;
  body: string;
  text: string;
  revision: string;
  files: string[];
  computer: string;
}
export interface PersonalSkills {
  mine: SavedSkill[];
  found: FoundSkill[];
  away: string[];
}

export interface SkillPreview {
  name: string;
  description: string;
  text: string;
  revision: string;
  attachments: SkillFile[];
  skipped: string[];
}
export type ImportChoice = SkillPreview | { label: string; error: string };
