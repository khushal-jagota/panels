import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../../core/authority/register.ts';
import { PlannerError } from '../../core/contracts.ts';
import { is_record } from '../../core/records.ts';
import type { SlackTokens } from './contracts.ts';
import type { SlackPlace } from './index.ts';

const PATH = '/boss-chat/slack';

/** The three requests of Settings. An agent that read the code could link another person. */
export const slack_routes =
  (slack: SlackPlace): FastifyPluginAsync<AreaServices> =>
  async (app, services) => {
    const only_the_user = async (request: FastifyRequest) => {
      const caller = services.identity(request).principal;
      if (caller.kind !== 'owner')
        throw new PlannerError('agent_forbidden', 'Only the User can connect Slack', {
          principal_kind: caller.kind,
        });
    };
    // An error must never reflect a malformed token.
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, raw, done) => done(null, raw));
    app.addHook('preHandler', only_the_user);
    app.get(PATH, async () => slack.state());
    app.post(PATH, (request) => slack.connect(tokens(request.body)));
    app.delete(PATH, async () => {
      slack.disconnect();
      return slack.state();
    });
  };

function tokens(raw: unknown): SlackTokens {
  let body: unknown;
  try {
    body = JSON.parse(String(raw));
  } catch {
    body = null;
  }
  if (!is_record(body) || typeof body.bot_token !== 'string' || typeof body.app_token !== 'string')
    throw new PlannerError('validation', 'Slack needs a bot token and an app-level token');
  return { bot_token: body.bot_token.trim(), app_token: body.app_token.trim() };
}
