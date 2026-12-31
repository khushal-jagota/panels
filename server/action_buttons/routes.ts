import { isDeepStrictEqual } from 'node:util';
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { require_user_rights } from '../core/authority/user_rights.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import { dictionaryBody } from '../list_reads/http.ts';
import { read_page } from '../managers/pages.ts';
import { read_review_final_page } from '../managers/review_final_page.ts';
import { read_supervisor } from '../managers/data.ts';
import { CHIEF_ID } from '../managers/supervisors.ts';
import { ANSWER } from './configuration.ts';
import type { Holder } from './contracts.ts';
import { saved_answer } from './data/presses.ts';
import { ACTION_KINDS } from './kinds/index.ts';
import { missing_manager } from './missing.ts';
import { OnePress } from './logic/one_press.ts';
import { page_actions } from './logic/page_actions.ts';

/** The final page of Review, which The Boss keeps. */
const REVIEW_PAGE = '/managers/chief/review-page';

/** An app writes the same number in another way, such as 1 for 1.0. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

/** A press names a saved action. What it does stands on the page of the Manager, never in the press.
 *  The action in a press is only the one that the User saw, to refuse a button that changed. */
export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const { database, clock } = services;
  const presses = new OnePress();
  for (const path of ['/managers/:item_id', '/managers/chief', REVIEW_PAGE])
    app.post<{ Params: { item_id?: string; name: string } }>(
      `${path}/buttons/:name/press`,
      async (request, reply) => {
        const presser = services.identity(request);
        require_user_rights(
          services,
          request,
          'Only the User or The Boss can press a button on a page.',
        );
        if (!dictionaryBody(request.body, reply)) return;
        const { press_id, answer = '', action: seen, ...rest } = request.body;
        if (typeof press_id !== 'string' || !press_id.trim() || press_id.length > 100)
          throw new PlannerError('validation', 'press_id must name this press.');
        if (
          typeof answer !== 'string' ||
          (seen !== undefined && !is_record(seen)) ||
          Object.keys(rest).length
        )
          throw new PlannerError(
            'validation',
            'A press takes a press_id, an answer and the action that the User saw.',
          );
        const before = database.read((sql) => saved_answer(sql, press_id));
        if (before) return before;
        const { item_id, name } = request.params;
        const actions = database.read((sql) =>
          path === REVIEW_PAGE
            ? (read_review_final_page(sql).page?.actions ?? [])
            : page_actions(read_page(sql, item_id ?? CHIEF_ID).page),
        );
        const action = actions.find((one) => one.name === name);
        // An app from before this check does not send the action. A button with a new name is gone.
        if (seen !== undefined && (!action || !isDeepStrictEqual(plain(seen), plain(action))))
          throw new PlannerError(
            'revision_conflict',
            `This button changed after you opened it. ${answer.trim() ? 'Copy your answer, close' : 'Close'} this box and press the button again.`,
          );
        if (!action) throw new PlannerError('not_found', 'This button is no longer on the page.');
        const manager_id = item_id ?? ('to' in action ? action.to : undefined);
        const holder: Holder =
          manager_id === undefined
            ? { kind: 'chief', id: CHIEF_ID }
            : { kind: 'manager', id: manager_id };
        const said = answer.trim();
        if (action.ask !== undefined && !said)
          throw new PlannerError('validation', `${action.ask}: the answer is missing.`);
        return presses.run(
          database,
          press_id,
          JSON.stringify([holder.id, action, said]),
          clock.nowUnix(),
          async () => {
            database.read((sql) => {
              const missing =
                ('to' in action && action.to ? missing_manager(sql, action.to) : null) ??
                ACTION_KINDS[action.do.kind]!.missing?.(sql, action.do);
              if (!missing) return;
              const keeper =
                item_id === undefined
                  ? 'The Boss'
                  : `the Manager "${read_supervisor(sql, item_id).title}"`;
              throw new PlannerError(
                'validation',
                `This button does not work now. ${missing} Ask ${keeper} to repair the button.`,
              );
            });
            return ACTION_KINDS[action.do.kind]!.press({
              services,
              presser,
              holder,
              action,
              press_id,
              fill: (text) => text.replaceAll(ANSWER, () => said),
            });
          },
        );
      },
    );
};
