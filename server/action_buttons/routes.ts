import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { dictionaryBody } from '../list_reads/http.ts';
import { read_page } from '../managers/pages.ts';
import { CHIEF_ID } from '../managers/supervisors.ts';
import { ANSWER } from './configuration.ts';
import type { Holder } from './contracts.ts';
import { ACTION_KINDS } from './kinds/index.ts';
import { OnePress } from './logic/one_press.ts';
import { page_actions } from './logic/page_actions.ts';

/** A press names a saved action. What it does stands on the page of the Manager, never in the press. */
export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const { database, clock } = services;
  const presses = new OnePress();
  for (const path of ['/managers/:item_id', '/managers/chief'])
    app.post<{ Params: { item_id?: string; name: string } }>(
      `${path}/buttons/:name/press`,
      async (request, reply) => {
        const presser = services.identity(request);
        if (presser.principal.kind !== 'owner')
          throw new PlannerError('agent_forbidden', 'Only the User can press a button on a page.');
        if (!dictionaryBody(request.body, reply)) return;
        const { press_id, answer = '', ...rest } = request.body;
        if (typeof press_id !== 'string' || !press_id.trim() || press_id.length > 100)
          throw new PlannerError('validation', 'press_id must name this press.');
        if (typeof answer !== 'string' || Object.keys(rest).length)
          throw new PlannerError('validation', 'A press takes a press_id and an answer.');
        const { item_id, name } = request.params;
        const holder: Holder =
          item_id === undefined
            ? { kind: 'chief', id: CHIEF_ID }
            : { kind: 'manager', id: item_id };
        const { page } = database.read((sql) => read_page(sql, holder.id));
        const action = page_actions(page).find((one) => one.name === name);
        if (!action) throw new PlannerError('not_found', 'This button is no longer on the page.');
        const said = answer.trim();
        if (action.ask !== undefined && !said)
          throw new PlannerError('validation', `${action.ask}: the answer is missing.`);
        return presses.run(
          press_id,
          JSON.stringify([holder.id, action, said]),
          clock.nowUnix(),
          () =>
            ACTION_KINDS[action.do.kind]!.press({
              services,
              presser,
              holder,
              action,
              press_id,
              fill: (text) => text.replaceAll(ANSWER, () => said),
            }),
        );
      },
    );
};
