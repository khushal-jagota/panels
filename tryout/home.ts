// An invented home: 15 Managers with pictures and working crews, and one long page. No real data.
const R = import.meta.dirname + '/..';
const { startServer } = await import(`${R}/tests/e2e/support/server.ts`);
const { api, bindConversation, connectedMessage, startConversation } = await import(`${R}/tests/e2e/support/fixtures.ts`);
const { AVATAR_CHARACTERS, AVATAR_EYES } = await import(`${R}/server/managers/logic/avatar.ts`);
const names = ['Garden atlas','Harbour lights','Paper boats','Quiet kitchen','Red bicycle','Stone bridge','Tide tables','Umbrella shop','Violin lessons','Winter market','Yellow door','Zebra crossing','Orchard map','Night train','Morning bread'];
const jobs = ['Draw the first plan','Check the numbers','Write the short guide'];
const long = (n: number) => Array.from({ length: 6 }, (_, i) => `## Part ${n}.${i + 1}\n\nThe garden has twelve beds along the north wall. Each bed holds a plant that likes the shade, and a small sign tells its name. **Water** goes in the morning, before the sun comes over the roof, and the paths stay dry for the people who walk there.\n\n- Moss and fern by the gate\n- Mint in the old sink\n- Beans on the long string\n\n| Bed | Plant | Water |\n|---|---|---|\n| 1 | Fern | Daily |\n| 2 | Mint | Weekly |\n`).join('\n');
export async function home() {
  const server = await startServer({ host: 'test_host', databaseName: 'rail-proof.db', fakeNow: undefined });
  const project = await api.post(server, '/api/projects', { name: 'Invented studio' });
  const managers: string[] = [], tickets: string[] = [];
  for (const [i, title] of names.entries()) {
    const { id } = await api.post(server, '/api/managers', { title, project_id: project.id });
    await api.patch(server, `/api/managers/${id}`, { avatar: { character: AVATAR_CHARACTERS[i % AVATAR_CHARACTERS.length], eyes: AVATAR_EYES[i % AVATAR_EYES.length] }, colour: `colour-${(i % 8) + 1}` });
    managers.push(id);
  }
  await Promise.all(managers.flatMap((id, i) => jobs.map(async (job, j) => {
    const made = await api.post(server, '/api/tickets', { title: job, worker_type: 'coding', brief: 'Agreed brief.', manager: { kind: 'manager', id }, ceiling_holder: { kind: 'manager', id } });
    tickets.push(made.id ?? made.ticket?.id); await api.post(server, `/api/test/signals/crew-${i}-${j}/start`, { ticket_id: made.id ?? made.ticket?.id });
  })));
  await startConversation(server, 'long-page');
  await bindConversation(server, 'agent', `manager_${managers[0]}`, 'long-page');
  for (let n = 1; n <= 8; n++) await connectedMessage(server, 'long-page', { kind: 'manager', id: managers[0] }, long(n));
  return { server, managers, tickets };
}
