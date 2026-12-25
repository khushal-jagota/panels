/** The main repository is in every Ticket too, in the folder `worktree`. */
export type RepositoryTicketUse = 'main' | 'every_ticket' | 'when_needed';
export interface ProjectRepository {
  id: string;
  /** Its folder in a Ticket has this name. */
  name: string;
  repository_url: string;
  default_branch: string | null;
  ticket_use: RepositoryTicketUse;
}
export interface Project {
  id: string;
  name: string;
  summary: string;
  folder_path: string | null;
  /** These two are the ones of the main repository. */
  repository_url: string | null;
  default_branch: string | null;
  repositories: ProjectRepository[];
  created_at: number;
  updated_at: number;
}
export interface CreateProjectBody {
  name: string;
  summary: string;
  folder_path?: string | null;
  repository_url?: string | null;
  default_branch?: string | null;
}
export interface UpdateProjectBody {
  name?: string;
  summary?: string;
  folder_path?: string | null;
  repository_url?: string | null;
  default_branch?: string | null;
}
export interface AddRepositoryBody {
  repository_url: string;
  default_branch?: string | null;
  ticket_use?: RepositoryTicketUse;
}
export interface UpdateRepositoryBody {
  default_branch?: string | null;
  ticket_use?: RepositoryTicketUse;
}
