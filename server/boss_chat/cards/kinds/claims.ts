/** The claims that the memory found in the night, and that wait for the User. */
import { read_claims_card } from '../../../review_skips/claims.ts';
import type { WaitingClaim } from '../../../memory/contracts.ts';
import type { CardField } from '../../place.ts';
import type { CardKind, CardServices, SourceOf } from '../contracts.ts';
import { paragraphs } from '../logic.ts';

export function claims_kind({ app }: CardServices): CardKind<SourceOf<'claims'>> {
  const waiting = () => app.memory()?.claims() ?? [];
  return {
    async view({ newest }) {
      const claims = waiting().filter(({ id }) => id <= newest);
      return {
        text: paragraphs(
          `**${claims.length === 1 ? '1 claim' : `${claims.length} claims`} of the night**`,
          claims.map(claim_line).join('\n'),
        ),
        files: [],
        buttons: [
          { id: 'accept', label: claims.length === 1 ? 'Accept' : 'Accept all', look: 'yes' },
          ...(claims.length === 1 ? [] : [{ id: 'choose', label: 'Choose' }]),
          { id: 'reject', label: claims.length === 1 ? 'Reject' : 'Reject all', look: 'no' },
        ],
        link: null,
      };
    },
    result(sql, { newest }) {
      const now = read_claims_card(sql);
      if (now && now.newest <= newest) return null;
      return {
        text: now ? 'A newer card has all claims that wait.' : 'No claim waits any more.',
        final: true,
      };
    },
    async press({ newest }, button_id, values) {
      const claims = waiting().filter(({ id }) => id <= newest);
      const ids = claims.map(({ id }) => id);
      const give = (chosen: readonly number[], accepted: boolean) => {
        if (chosen.length) app.memory()?.judge(chosen, accepted);
      };
      if (button_id !== 'choose') {
        give(ids, button_id === 'accept');
        return { answered: button_id === 'accept' ? 'Accepted.' : 'Rejected.' };
      }
      if (!values)
        return {
          form: {
            title: 'Claims of the night',
            submit: 'Save',
            fields: [field('accept', 'Accept', claims), field('reject', 'Reject', claims)],
          },
        };
      const chosen = (name: string) => values[name]?.chosen.map(Number) ?? [];
      const accepted = chosen('accept');
      const rejected = chosen('reject');
      if (accepted.some((id) => rejected.includes(id)))
        return { notice: 'You chose the same claim to accept and to reject.' };
      if (!accepted.length && !rejected.length) return { notice: 'You chose no claim.' };
      give(accepted, true);
      give(rejected, false);
      const said = [
        accepted.length ? `Accepted: ${accepted.length}.` : '',
        rejected.length ? `Rejected: ${rejected.length}.` : '',
      ];
      return { answered: said.filter(Boolean).join(' ') };
    },
  };
}
const claim_line = ({ text, holder, page, problem }: WaitingClaim, index: number) =>
  `${index + 1}. ${text} (${holder}, ${page})${problem ? ` **${problem}**` : ''}`;
const field = (id: string, label: string, claims: readonly WaitingClaim[]): CardField => ({
  id,
  label,
  choices: claims.map((claim, index) => ({
    id: String(claim.id),
    label: `${index + 1}. ${claim.text}`,
  })),
  several: true,
  words: false,
  files: false,
  optional: true,
});
