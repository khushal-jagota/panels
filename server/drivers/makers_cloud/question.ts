/** A yes-or-no question of a cloud, on its way to the chat and back. The program and the home use it. */
import {
  ONLY_THE_USER_QUESTION,
  UserInputOption,
  UserInputQuestion,
} from '../../conversation/events.ts';
import { is_record } from '../../core/records.ts';
import type { AcpElicitation } from '../acp/flavor.ts';
import type { PersonQuestion } from './contracts.ts';

const FIELD = ONLY_THE_USER_QUESTION;
const YES = 'yes';

export const question_form = ({ title, question, yes, yes_means, no }: PersonQuestion) => ({
  mode: 'form',
  message: question,
  requestedSchema: {
    type: 'object',
    title,
    properties: {
      [FIELD]: {
        type: 'string',
        oneOf: [option(YES, yes, yes_means), option('no', no, 'Nothing starts.')],
      },
    },
  },
});
const option = (value: string, title: string, description: string) => ({
  const: value,
  title,
  description,
});

/** The home ends the question itself, for example at a Stop. Nobody answered it. */
export const is_cancelled = (result: unknown): boolean =>
  is_record(result) && result.action === 'cancel';
export const is_yes = (result: unknown): boolean =>
  is_record(result) &&
  result.action === 'accept' &&
  is_record(result.content) &&
  result.content[FIELD] === YES;

/** Only our own program writes this form. */
export const person_questions: AcpElicitation = {
  advertise_form: true,
  decode(request) {
    const { message, requestedSchema } = request as unknown as ReturnType<typeof question_form>;
    const options = requestedSchema.properties[FIELD]!.oneOf;
    return {
      questions: [
        new UserInputQuestion({
          question_id: FIELD,
          header: requestedSchema.title,
          question: message,
          options: options.map(
            ({ title, description }) => new UserInputOption({ label: title, description }),
          ),
          multi_select: false,
          allow_other: false,
          text_only: true,
        }),
      ],
      encode([given]) {
        const chosen = options.find(({ title }) => title === given?.answers[0]);
        return chosen ? { [FIELD]: chosen.const } : null;
      },
    };
  },
};
