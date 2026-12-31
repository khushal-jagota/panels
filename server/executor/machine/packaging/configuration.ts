import { OLD_NAME_HINT } from '../../../installation/commands.ts';

export const MAC_RUNTIME_CONSOLE = `#!/bin/sh
set -eu
case "$0" in */*) script_dir=\${0%/*};; *) script_dir=.;; esac
root=$(CDPATH= cd -- "$script_dir/.." && pwd -P)
unset NODE_OPTIONS NODE_PATH
${OLD_NAME_HINT}exec "$root/node/bin/node" "$root/server/executor/mac/entrypoint.ts" "$@"
`;
