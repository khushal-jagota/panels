export const IMESSAGE = 'imessage';
export const FILE_ACCEPTED = 'Messages took the file. Delivery is not confirmed.';
export const PERSONAL_WHATSAPP = 'whatsapp_personal';
export const WRITE_ANSWER = 'write_answer';

export function message_service(service: string): boolean {
  return service === PERSONAL_WHATSAPP || service === IMESSAGE;
}
export function personal_reply(card: {
  type: string;
  service?: string;
  tool?: string | null;
}): boolean {
  return (
    card.type === 'action' && message_service(card.service ?? '') && card.tool === WRITE_ANSWER
  );
}
