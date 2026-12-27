/**
 * Finds the tools that the connector marks as reading while their words do not clearly say so. A
 * reading tool runs without a question, so a person must look at each of them one time.
 *   node server/connections/tools/doubtful_reads.ts          prints the ones that nobody looked at
 *   node server/connections/tools/doubtful_reads.ts --write  saves all of them as looked at
 * Put a tool that changes something in `connector/tool_effect.ts` before you save.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConnectorAssetDirectory } from '@oomol-lab/open-connector';

const LOOKED_AT = fileURLToPath(new URL('./looked_at_reads.txt', import.meta.url));
const CHANGES =
  'activate|add|append|apply|approve|archive|assign|attach|block|book|bulk|call|cancel|change|charge|clear|clone|close|complete|connect|copy|create|deactivate|delete|deploy|disable|dismiss|draft|edit|enable|enqueue|execute|expire|finish|follow|generate|grant|hide|import|initiate|insert|install|invite|invoke|issue|join|launch|leave|lifecycle|like|link|lock|log|manage|mark|merge|modify|move|mute|open|order|patch|pause|pay|perform|pin|post|process|publish|purge|push|put|queue|record|refresh|regenerate|register|reject|remove|rename|replace|reply|request|reserve|reset|restart|restore|resume|retry|revoke|rotate|run|save|schedule|send|set|share|sign|start|stop|store|submit|subscribe|suspend|sync|tag|terminate|track|transfer|trigger|unarchive|unassign|unblock|unfollow|unhide|unlink|unlock|unpin|unsubscribe|update|upload|upsert|vote|write';
const READS =
  'analyze|analyzes|autocomplete|batch|browse|calculate|check|compare|convert|count|crawl|current|describe|detect|discover|download|estimate|explore|export|extract|fetch|filter|find|geocode|get|gets|has|identify|inspect|is|list|lists|look|lookup|obtain|parse|preview|query|quote|read|retrieve|retrieves|return|returns|reverse|scrape|search|searches|select|show|suggest|summarize|test|top|translate|validate|verify|view|wait|who|whoami';
const change_name = new RegExp(`^(?:${CHANGES}|check_?in)(?:_|$)`);
const change_words = new RegExp(`^(?:${CHANGES}|check in)(?:s|es)?\\b`, 'i');
const read_name = new RegExp(`^(?:${READS})(?:_|$)`);
const read_words = new RegExp(`^(?:${READS})\\b`, 'i');

function doubtful_reads(): string[] {
  const folder = join(getConnectorAssetDirectory(), 'catalog', 'apps');
  return readdirSync(folder).flatMap((file) => {
    const { service, actions } = JSON.parse(readFileSync(join(folder, file), 'utf8')) as {
      service: string;
      actions: Array<{ name: string; description: string; operationType: string }>;
    };
    return actions
      .filter(
        ({ name, description, operationType }) =>
          operationType === 'read' &&
          (change_name.test(name) ||
            change_words.test(description) ||
            !(read_name.test(name) || read_words.test(description))),
      )
      .map(({ name }) => `${service}.${name}`);
  });
}
export function reads_that_nobody_looked_at(): string[] {
  const looked_at = new Set(readFileSync(LOOKED_AT, 'utf8').split('\n'));
  return doubtful_reads().filter((tool) => !looked_at.has(tool));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--write'))
    writeFileSync(LOOKED_AT, doubtful_reads().sort().join('\n') + '\n');
  else console.log(reads_that_nobody_looked_at().join('\n'));
}
