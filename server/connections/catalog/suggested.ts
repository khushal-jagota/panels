import type { ServiceCatalog } from '../../shared/connections.ts';

export const SUGGESTED =
  'whatsapp_personal imessage googlecalendar slack googledrive stripe resend airtable sentry hubspot asana mailchimp shopify typeform xero dropbox discord zoom'.split(
    ' ',
  );
export const GROUPS: ServiceCatalog['groups'] = [
  {
    name: 'Communication',
    first: [
      'whatsapp_personal',
      'imessage',
      'gmail',
      'slack',
      'discord',
      'resend',
      'zoom',
      'outlook',
    ],
  },
  {
    name: 'Productivity',
    first: ['googlecalendar', 'notion', 'googledrive', 'airtable', 'asana', 'dropbox'],
  },
  { name: 'Developer Tools', first: ['github', 'linear', 'sentry', 'supabase', 'vercel'] },
  { name: 'Social', first: ['zernio'] },
  { name: 'Marketing', first: ['hubspot', 'mailchimp', 'typeform'] },
  { name: 'Finance', first: ['stripe', 'xero', 'quickbooks', 'paypal'] },
  { name: 'Data & Analytics', first: ['posthog', 'mixpanel', 'amplitude', 'datadog'] },
];
