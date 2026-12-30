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
export interface SavedSkillSummary {
  inactive?: 'standard' | 'invalid';
  name: string;
  revision: string;
  files: string[];
  computer: string;
}
export interface SavedSkill extends SavedSkillSummary {
  description: string;
  body: string;
  text: string;
}
export interface PersonalSkills {
  mine: SavedSkillSummary[];
  found: FoundSkill[];
  away: string[];
}

export interface SkillPreview<File = Pick<SkillFile, 'path' | 'executable'>> {
  name: string;
  description: string;
  text: string;
  revision: string;
  attachments: File[];
  skipped: string[];
}
export type ImportChoice<File = Pick<SkillFile, 'path' | 'executable'>> =
  SkillPreview<File> | { label: string; error: string };
