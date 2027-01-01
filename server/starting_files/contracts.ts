/** `worker-type:<worker_type>` names the extra files of one Worker type. */
export type FileSet = 'worker' | 'manager' | 'chief' | `worker-type:${string}`;
export interface StartingFile {
  file_set: FileSet;
  path: string;
  /** When the agent reads the file, in words. An empty text keeps it out of the list. */
  read_when: string;
  text: string;
}
