import { INSTALL, Terminal } from './lib.mjs';
const t = new Terminal('arm'); await t.open('sudo login -f sam');
await t.run('arm-refusal', INSTALL, { title: 'Another processor (ARM)' });
t.close(); process.exit(0);
