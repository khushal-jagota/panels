const [source, url, folder] = process.argv.slice(2);
const { smoke_file_turn } = await import(source + '/server/tools/smoke/steps.ts');
const { finish_home_setup } = await import(source + '/server/environments/release/testing/finish_home_setup.ts');
const { HOME_MACHINE_ID } = await import(source + '/server/execution_identity.ts');
await finish_home_setup(url).catch((e) => console.log('setup', String(e)));
await smoke_file_turn(url, { workspace: folder, model: 'TEST', reply: 'native output' }, HOME_MACHINE_ID); console.log('the agent answered'); process.exit(0);
