import type { Speak, Step, Sent, CalendarService } from '../contracts.ts';
import { calendar_tools, get_calendar } from './calendars.ts';
import { fields, etag } from './events.ts';
import { ask, failure, Failure, key_property, refused, type Row, type Input } from './graph.ts';
import { find, one } from './read.ts';

const answers = { yes: 'accept_event', maybe: 'tentatively_accept_event', no: 'decline_event' };
export const tools_for: CalendarService['tools_for'] = (change) => {
  if ('calendar' in change) return calendar_tools(change.calendar);
  const step = change.step;
  const reads = ['get_event', 'get_calendar', 'list_events'];
  switch (step.is) {
    case 'make':
      return [...reads, 'create_event'];
    case 'change':
      return [...reads, 'update_event'];
    case 'delete':
      return [...reads, 'delete_event'];
    case 'answer':
      return [...reads, answers[step.answer]];
    default:
      return [];
  }
};
export async function send(speak: Speak, step: Step): Promise<Sent> {
  let sent = false;
  const write = (tool: string, input: Input) => {
    sent = true;
    return ask<Row | undefined>(speak, tool, input);
  };
  try {
    if (step.is === 'move') return refused('Outlook cannot move an event between calendars here.');
    if (step.is === 'import')
      return refused('Outlook cannot import a private copy without inviting guests here.');
    const data = step.is === 'make' ? step.fields : step.is === 'change' ? step.after : null;
    if (data?.call?.is === 'of_service') {
      const id = step.is === 'make' ? step.calendar_id : step.outside.calendar_id;
      if (
        !(await get_calendar(speak, id)).allowedOnlineMeetingProviders?.includes('teamsForBusiness')
      )
        return refused('This calendar cannot make a Teams link.');
    }
    if (step.is === 'make') {
      const prior = await find(speak, { calendar_id: step.calendar_id, made_with: step.key });
      if (prior.is === 'yes') return { is: 'done', now: prior.now };
      if (prior.is !== 'no') return prior;
      const body = {
        ...fields(step.fields, undefined, [{ id: key_property, value: step.key }]),
        transactionId: step.key,
      };
      const row = await write('create_event', { calendarId: step.calendar_id, body });
      if (!row?.id) return { is: 'done', now: null };
      const actual = await find(speak, {
        calendar_id: step.calendar_id,
        event_id: row.id,
        day: null,
      });
      return { is: 'done', now: actual.is === 'yes' ? actual.now : null };
    }
    const current = await one(speak, step.outside);
    if (!current)
      return step.is === 'delete'
        ? { is: 'done', now: { is: 'deleted', outside: step.outside } }
        : { is: 'changed_since', now: null };
    const event = current.event;
    const eventId = (event.raw as Row).id;
    if (step.is === 'answer') {
      if (event.my_answer === null) return refused('The organizer cannot answer an invitation.');
      await write(answers[step.answer], {
        eventId,
        body: { sendResponse: true, ...(step.message !== null ? { comment: step.message } : {}) },
      });
    } else {
      if (step.version !== null && step.version !== event.version)
        return { is: 'changed_since', now: current };
      const checked = { eventId, ifMatch: etag(event.raw as Row) };
      if (step.is === 'delete') {
        await write('delete_event', checked);
        return { is: 'done', now: { is: 'deleted', outside: step.outside } };
      }
      await write('update_event', { ...checked, body: fields(step.after, event) });
    }
    const actual = await find(speak, step.outside);
    return {
      is: 'done',
      now:
        actual.is === 'yes'
          ? actual.now
          : actual.is === 'no' && step.is === 'answer' && step.answer === 'no'
            ? { is: 'deleted', outside: step.outside }
            : null,
    };
  } catch (e) {
    if (
      sent &&
      e instanceof Failure &&
      e.status === 412 &&
      (step.is === 'change' || step.is === 'delete')
    ) {
      const actual = await find(speak, step.outside);
      return { is: 'changed_since', now: actual.is === 'yes' ? actual.now : null };
    }
    return failure(e, sent, step.is === 'answer');
  }
}
