import { parseMarkdown } from '../markdownPipeline';
import { prepareAgentText } from './agentText';
import { repairStreamingText } from './streamingText';
import type { MarkdownParseReply, MarkdownParseRequest } from './contracts';
import type { ViewRowBody } from '../conversation/view/contracts';

type WorkerParseRequest = MarkdownParseRequest & { agentText?: boolean; streaming?: boolean };

self.onmessage = (event: MessageEvent<WorkerParseRequest>) => {
  const { id, source, kind, agentText, streaming } = event.data;
  let reply: MarkdownParseReply;
  try {
    if (kind === 'markdown') {
      let prepared = agentText ? prepareAgentText(source) : source;
      if (agentText && streaming) prepared = repairStreamingText(prepared);
      reply = { id, document: parseMarkdown(prepared) };
    } else {
      reply = { id, body: JSON.parse(source) as ViewRowBody };
    }
  } catch (error) { reply = { id, error: error instanceof Error ? error.message : String(error) }; }
  self.postMessage(reply);
};
