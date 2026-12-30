import { isIP } from 'node:net';
import type { SetupStep } from '../shared/connections.ts';

/** Google's setup for personal use. Google first asks for the account, because only the account that makes the ID can sign in with it. */
const GOOGLE_PAGE =
  'https://accounts.google.com/AccountChooser?continue=' +
  encodeURIComponent(
    'https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=web&isAgent=true',
  );
const OTHER_PAGE = 'Google shows another page? Go back to step 1 and press Open Google again.';

const step = (text: string, rest: Partial<SetupStep> = {}): SetupStep => ({
  text,
  page: null,
  copy: null,
  after_copy: null,
  fields: false,
  help: null,
  ...rest,
});

const GOOGLE_APIS: Record<string, readonly [string, string][]> = {
  google_search_console: [['Google Search Console API', 'searchconsole']],
  youtube: [['YouTube Data API v3', 'youtube']],
  google_analytics: [
    ['Google Analytics Admin API', 'analyticsadmin'],
    ['Google Analytics Data API', 'analyticsdata'],
  ],
  googleads: [['Google Ads API', 'googleads']],
  googlephotos: [
    ['Photos Library API', 'photoslibrary'],
    ['Google Photos Picker API', 'photospicker'],
  ],
  google_bigquery: [['BigQuery API', 'bigquery']],
  googleforms: [['Google Forms API', 'forms']],
  googlemeet: [['Google Meet REST API', 'meet']],
};

function google_api_steps(service: string): SetupStep[] {
  return (GOOGLE_APIS[service] ?? []).map(([name, id]) =>
    step(
      `Open **${name}**. Choose the project that holds your client ID. If you see **Enable**, press it and wait a few minutes. If you see **Manage**, continue.`,
      {
        page: {
          label: 'Open ' + name,
          address: `https://console.cloud.google.com/apis/library/${id}.googleapis.com`,
        },
        for_saved_setup: true,
      },
    ),
  );
}

/** Google takes only https and no plain IP address, except on the same computer. */
function google_takes(address: string): boolean {
  const { protocol, hostname } = new URL(address);
  if (['localhost', '127.0.0.1', '[::1]'].includes(hostname)) return true;
  return protocol === 'https:' && !hostname.startsWith('[') && isIP(hostname) === 0;
}

/** The words of the sheet for a person who makes an own ID and secret. `**` marks the words that stand on the page of the service. */
export function setup_steps(
  { service, name, google }: { service: string; name: string; google: boolean },
  return_address: string,
): { steps: SetupStep[]; setup_problem: string | null } {
  if (!google) return { steps: [own_app_step(service, name, return_address)], setup_problem: null };
  if (!google_takes(return_address))
    return {
      steps: [],
      setup_problem: `Google does not accept the address that you use now. Open Regular Staff at its https address, and connect ${name} there.`,
    };
  return {
    steps: [
      step('Press Open Google. Choose the Google account that you want to connect.', {
        page: { label: 'Open Google', address: GOOGLE_PAGE },
        help: 'Wrong account at the top right? Press Open Google again and choose the other one. If Google asks for 2-Step Verification or its terms, finish that first.',
      }),
      step(
        'If Google asks for a project, choose **Create a new project**. In each **Name** box, type Regular Staff. Leave **Web application** as it is.',
        {
          help: 'Google does not let you make a project? For a company account, ask its administrator.',
        },
      ),
      step('Below **Authorized redirect URIs**, press **+ Add URI** and paste this address:', {
        copy: return_address,
        after_copy: 'If you see **Authorized JavaScript origins**, leave it empty.',
        help: OTHER_PAGE,
      }),
      step(
        'Leave **Use this client for an AI-powered agent** on. Tick **I agree to the Google API Services: User Data Policy**. Press **Continue** and wait. It can take a minute.',
        { help: OTHER_PAGE },
      ),
      step('Google shows **OAuth client created**. Copy both lines to here.', {
        fields: true,
        help: 'Google shows the secret only once. Closed it too early? Start again at step 1.',
      }),
      ...google_api_steps(service),
      step(
        `Press Sign in with Google and choose the same account. Tick all that Google lists, and press **Continue** until ${name} is connected.`,
        {
          help: 'Google shows an error? Start again at step 1. Check the account, and copy the address in step 3 again. For a company account, its administrator can need to allow this first.',
        },
      ),
    ],
    setup_problem: null,
  };
}

function own_app_step(service: string, name: string, return_address: string): SetupStep {
  const after_copy = 'Then copy the ID and the secret of the app to here.';
  // Strava takes only the domain.
  if (service === 'strava')
    return step(
      'At **strava.com/settings/api**, make an app and fill in what Strava asks. In **Authorization Callback Domain**, paste this:',
      { copy: new URL(return_address).hostname, after_copy, fields: true },
    );
  return step(
    `Open the page for developers of ${name} and make an app. Fill in what it asks, and agree to its terms. Paste this address in the box **Redirect URI**, **Redirect URL** or **Callback URL**:`,
    {
      copy: return_address,
      after_copy,
      fields: true,
      help: 'The page can be named Dashboard, Apps or Developer Portal. If it asks for the kind of app, choose Web. If the secret is hidden, press to show it.',
    },
  );
}
