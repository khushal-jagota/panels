/** The one place that says if a tool reads or changes. */
import type { ToolEffect } from '../../shared/connections.ts';

/**
 * The connector marks these as reading, but a person who reads their descriptions sees a change, a
 * payment, a key for others, or code that can do anything. `tools/doubtful_reads.ts` finds more.
 */
const NOT_ONLY_READING = new Set([
  'alipay.create_mobile_payment',
  'alipay.create_web_payment',
  'aliyun_ack.get_temporary_kubeconfig',
  'aliyun_oss.generate_presigned_url',
  'aws_s3.generate_presigned_url',
  'cloudflare.generate_presigned_url',
  'docparser.fetch_document_from_url',
  'google_bigquery.query',
  'habitica.score_task',
  'harpa_ai.run_ai_prompt',
  'keygen.check_in_license',
  'keygen.ping_machine',
  'keygen.ping_process',
  'mistral_ai.reprocess_document',
  'mistral_ai.restart_conversation',
  'okta.lifecycle_user',
  'oracle_cloud.instance_action',
  'pagerduty.resolve_incident',
  'paystack.initialize_transaction',
  'pinata.pin_by_cid',
  'tailscale.rotate_webhook_secret',
  'telegram.answer_callback_query',
  'twitter.hide_replies',
  'twitter.pin_list',
  'vapi.test_code_tool_execution',
]);

/**
 * The connector calls an MCP tool "destructive" also when the service said nothing. Only its other
 * two words are the service's own.
 */
export function tool_effect(
  service: string,
  tool: string,
  operation: string,
  is_mcp: boolean,
): ToolEffect {
  if (NOT_ONLY_READING.has(`${service}.${tool}`)) return 'change';
  if (operation === 'read') return 'read';
  if (operation === 'write') return 'change';
  if (operation === 'destructive') return is_mcp ? 'unknown' : 'delete';
  return 'unknown';
}
