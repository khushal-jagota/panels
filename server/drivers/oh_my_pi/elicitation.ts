/**
 * Oh My Pi's askDialog form, decoded to Regular Staff questions and back. This vendor schema lives in the
 * Oh My Pi driver; the shared ACP layer owns only transport and lifecycle.
 *
 * askDialog sends, per question, a property `qN` and an optional companion `qN__other`:
 *   - single choice: `qN` = { type:"string", title, description?, oneOf:[{const,title,description?}], default? }
 *   - multi choice:  `qN` = { type:"array", title, description?, items:{ anyOf:[{const,title}] } }
 *   - free text:     `qN__other` = { type:"string", title:"Other (type your own)" }
 * For askDialog an option's wire value is its `const`, and `const` equals the option label.
 *
 * Every property must be a `qN` question or its `qN__other` companion. Any other shape — a bare
 * `enum` (plan approval), a boolean, a number, a lone string, an unknown or leftover property, a
 * duplicate option label, or a companion with no question — fails the decode, so the shared layer
 * cancels the whole form. Nothing is shown as a question, and no accept can be built for it.
 */
import type {
  CreateElicitationRequest,
  ElicitationContentValue,
} from '@agentclientprotocol/sdk/unstable';
import { UserInputAnswer, UserInputOption, UserInputQuestion } from '../../conversation/events.ts';
import { is_record } from '../../core/records.ts';
import type { AcpElicitation, DecodedElicitationForm } from '../acp/flavor.ts';

const QUESTION_KEY = /^q\d+$/;
const COMPANION_SUFFIX = '__other';

interface DecodedQuestion {
  readonly key: string;
  readonly companion_key: string | null;
  readonly multi_select: boolean;
  /** Option label to its wire `const` value. */
  readonly values: ReadonlyMap<string, string>;
}

function non_empty_text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

/**
 * Whether a schema node holds only the keys that askDialog writes. The node arrives as the agent
 * sent it. Any other key can carry a constraint that Regular Staff does not show or check, so it makes the
 * form unsupported.
 */
function only_keys(node: Record<string, unknown>, ...known: string[]): boolean {
  return Object.keys(node).every((key) => known.includes(key));
}
/** One option: a record with a string `const` and a non-empty string `title`. */
function option_of(value: unknown): { label: string; description: string; value: string } | null {
  if (!is_record(value) || !only_keys(value, 'const', 'title', 'description')) return null;
  const label = non_empty_text(value.title);
  if (label === null || typeof value.const !== 'string') return null;
  return { label, description: non_empty_text(value.description) ?? label, value: value.const };
}

/** The option list of a `qN` field: `oneOf` for single choice, `items.anyOf` for multi. */
function options_of(field: Record<string, unknown>): {
  multi_select: boolean;
  options: readonly { label: string; description: string; value: string }[];
} | null {
  let raw: unknown;
  let multi_select: boolean;
  if (
    field.type === 'string' &&
    Array.isArray(field.oneOf) &&
    only_keys(field, 'type', 'title', 'description', 'oneOf', 'default')
  ) {
    raw = field.oneOf;
    multi_select = false;
  } else if (
    field.type === 'array' &&
    is_record(field.items) &&
    Array.isArray(field.items.anyOf) &&
    only_keys(field.items, 'anyOf') &&
    only_keys(field, 'type', 'title', 'description', 'items')
  ) {
    raw = field.items.anyOf;
    multi_select = true;
  } else return null;
  const list = raw as unknown[];
  if (list.length === 0) return null;
  const options: { label: string; description: string; value: string }[] = [];
  for (const entry of list) {
    const option = option_of(entry);
    if (option === null) return null;
    options.push(option);
  }
  return { multi_select, options };
}

function decode(request: CreateElicitationRequest): DecodedElicitationForm | null {
  const req = request as unknown as Record<string, unknown>;
  if (req.mode !== 'form' || !is_record(req.requestedSchema)) return null;
  const schema = req.requestedSchema;
  if (schema.type !== 'object' || !only_keys(schema, 'type', 'properties')) return null;
  if (!is_record(schema.properties)) return null;
  const properties = schema.properties;

  const question_keys: string[] = [];
  const companion_keys = new Set<string>();
  for (const key of Object.keys(properties)) {
    if (QUESTION_KEY.test(key)) question_keys.push(key);
    else if (
      key.endsWith(COMPANION_SUFFIX) &&
      QUESTION_KEY.test(key.slice(0, -COMPANION_SUFFIX.length))
    )
      companion_keys.add(key);
    // Any other property means a shape this driver does not support. Reject the whole form.
    else return null;
  }
  if (question_keys.length === 0) return null;

  const questions: UserInputQuestion[] = [];
  const decoded: DecodedQuestion[] = [];
  for (const key of question_keys) {
    const field = properties[key];
    if (!is_record(field)) return null;
    const question_text = non_empty_text(field.title);
    if (question_text === null) return null;
    const parsed = options_of(field);
    if (parsed === null) return null;
    const values = new Map<string, string>();
    for (const option of parsed.options) {
      // Two options with the same label cannot be told apart on reply. Reject, do not guess.
      if (values.has(option.label)) return null;
      values.set(option.label, option.value);
    }
    const companion_key = `${key}${COMPANION_SUFFIX}`;
    let allow_other = false;
    if (companion_keys.has(companion_key)) {
      const companion = properties[companion_key];
      // Free text only. An `enum`, `const`, `pattern` or any other rule is not one Regular Staff honors.
      if (
        !is_record(companion) ||
        companion.type !== 'string' ||
        !only_keys(companion, 'type', 'title')
      )
        return null;
      companion_keys.delete(companion_key);
      allow_other = true;
    }
    questions.push(
      new UserInputQuestion({
        question_id: key,
        header: non_empty_text(field.description) ?? `Question ${questions.length + 1}`,
        question: question_text,
        options: parsed.options.map(
          (option) => new UserInputOption({ label: option.label, description: option.description }),
        ),
        multi_select: parsed.multi_select,
        allow_other,
        // The wire carries strings only, and one companion holds one typed answer.
        text_only: true,
      }),
    );
    decoded.push({
      key,
      companion_key: allow_other ? companion_key : null,
      multi_select: parsed.multi_select,
      values,
    });
  }
  // A companion with no question is a shape this driver does not support.
  if (companion_keys.size > 0) return null;

  return { questions, encode: (answers) => encode(decoded, answers) };
}

function encode(
  decoded: readonly DecodedQuestion[],
  answers: readonly UserInputAnswer[],
): Record<string, ElicitationContentValue> | null {
  if (answers.length !== decoded.length) return null;
  const content: Record<string, ElicitationContentValue> = {};
  for (let index = 0; index < decoded.length; index += 1) {
    const question = decoded[index]!;
    const answer = answers[index]!;
    if (answer.question_id !== question.key) return null;
    // The wire carries text, number, boolean and string array only. A file has no place here.
    if (answer.attachments?.length) return null;
    const chosen: string[] = [];
    const typed: string[] = [];
    for (const value of answer.answers) {
      const wire = question.values.get(value);
      if (wire !== undefined) chosen.push(wire);
      else typed.push(value);
    }
    if (question.multi_select) {
      if (chosen.length > 0) content[question.key] = chosen;
      if (typed.length > 0) {
        // One typed "other" is unambiguous. More than one, or no companion, is not: reject safely.
        if (question.companion_key === null || typed.length > 1) return null;
        content[question.companion_key] = typed[0]!;
      }
      if (chosen.length === 0 && typed.length === 0) return null;
    } else {
      if (answer.answers.length !== 1) return null;
      if (chosen.length === 1) content[question.key] = chosen[0]!;
      else if (question.companion_key !== null && typed.length === 1)
        content[question.companion_key] = typed[0]!;
      else return null;
    }
  }
  return content;
}

export const oh_my_pi_elicitation: AcpElicitation = { advertise_form: true, decode };
