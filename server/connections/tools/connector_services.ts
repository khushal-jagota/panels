import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { getConnectorAssetDirectory } from '@oomol-lab/open-connector';
import { IMESSAGE, PERSONAL_WHATSAPP } from '../../shared/message_replies.ts';
import type { ConnectWay } from '../../shared/connections.ts';
import { circleback } from '../connector/circleback.ts';
import { google_contacts } from '../connector/google_contacts.ts';
import { SIGN_IN_ADDRESSES } from '../catalog/sign_in_addresses.ts';

interface Provider {
  service: string;
  displayName: string;
  auth: ReadonlyArray<{ type: string; authorizationUrl?: string }>;
}
/** The services of the installed connector that a person can connect, and how. */
export function connector_services(): Array<{
  service: string;
  name: string;
  ways: ConnectWay[];
}> {
  const folder = join(getConnectorAssetDirectory(), 'catalog', 'apps');
  return (
    readdirSync(folder)
      .sort()
      .map((file) => JSON.parse(readFileSync(join(folder, file), 'utf8')) as Provider)
      .concat(google_contacts.definition, circleback.definition)
      .map((provider) => ({
        service: provider.service,
        name:
          provider.service === 'whatsapp' ? 'WhatsApp Business Cloud API' : provider.displayName,
        ways: connect_ways(provider),
      }))
      // A few public services need no account, so there is nothing to connect.
      .filter(({ ways }) => ways.length > 0)
      .concat({ service: 'zernio', name: 'Zernio', ways: ['sign_in', 'key'] })
      .concat({ service: IMESSAGE, name: 'iMessage', ways: ['sign_in'] })
      .concat({ service: PERSONAL_WHATSAPP, name: 'WhatsApp', ways: ['sign_in'] })
  );
}
function connect_ways({ service, auth }: Provider): ConnectWay[] {
  const has = (type: string): boolean => auth.some((way) => way.type === type);
  const own_app = auth.find((way) => way.type === 'oauth2');
  const ways: ConnectWay[] = [];
  if (service === 'github') ways.push('github');
  else if (own_app?.authorizationUrl?.startsWith('https://accounts.google.com/'))
    ways.push('google');
  if (service in SIGN_IN_ADDRESSES) ways.push('sign_in');
  if (has('api_key') || has('custom_credential')) ways.push('key');
  if (own_app && !ways.includes('google') && !ways.includes('github')) ways.push('service_setup');
  return ways;
}
