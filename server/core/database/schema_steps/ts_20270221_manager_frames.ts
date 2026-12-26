/** The goal of a Manager moves into its own instruction files. This column holds it until then. */
import type { SchemaStepBody } from './contracts.ts';

const OLD_GOAL =
  'This was your goal in Regular Staff. Keep what the User said they want, and take out each limit that did not come from them.';

export const manager_frames_step: SchemaStepBody = {
  revision: 'ts_20270221_manager_frames',
  apply(tx) {
    tx.run('ALTER TABLE managers RENAME COLUMN goal TO unwritten_frame');
    tx.run(
      `UPDATE managers SET unwritten_frame=CASE WHEN trim(unwritten_frame,char(9,10,13,32))='' THEN '' ELSE '${OLD_GOAL}'||char(10,10)||unwritten_frame END WHERE unwritten_frame<>''`,
    );
    // The server refuses a package with a part that it does not know, so an old draft could not go out.
    tx.run(
      "UPDATE manager_packages SET draft=json_remove(draft,'$.goal') WHERE json_type(draft,'$.goal') IS NOT NULL",
    );
  },
};
