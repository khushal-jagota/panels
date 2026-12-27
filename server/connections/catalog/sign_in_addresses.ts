/**
 * Services whose own MCP address lets a home register itself, so that a person signs in with no
 * setup. Each address answered with a registration address on 25 December 2026.
 */
export const SIGN_IN_ADDRESSES: Readonly<Record<string, string>> = {
  airtable: 'https://mcp.airtable.com/mcp',
  cloudflare: 'https://mcp.cloudflare.com/mcp',
  confluence: 'https://mcp.atlassian.com/v1/mcp',
  intercom: 'https://mcp.intercom.com/mcp',
  jira: 'https://mcp.atlassian.com/v1/mcp',
  linear: 'https://mcp.linear.app/mcp',
  monday: 'https://mcp.monday.com/mcp',
  neon: 'https://mcp.neon.tech/mcp',
  notion: 'https://mcp.notion.com/mcp',
  posthog: 'https://mcp.posthog.com/mcp',
  sentry: 'https://mcp.sentry.dev/mcp',
  square: 'https://mcp.squareup.com/mcp',
  supabase: 'https://mcp.supabase.com/mcp',
  webflow: 'https://mcp.webflow.com/mcp',
};
