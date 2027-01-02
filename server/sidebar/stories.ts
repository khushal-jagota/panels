/** Append in publication order. The permanent id also names the folder beside this file. */
export type Story = {
  id: string;
  title: string;
  line: string;
  relevant: (audience: { managers: number; wide: boolean }) => boolean;
};

export const stories: readonly Story[] = [
  {
    id: 'manager',
    title: 'What a Manager is for',
    line: 'A project, or a whole area',
    relevant: () => true,
  },
  {
    id: 'reviews',
    title: 'Shape your reviews',
    line: 'See it your way before you say yes',
    relevant: () => true,
  },
  {
    id: 'schedules',
    title: 'Work that starts itself',
    line: 'You say what wakes your staff',
    relevant: () => true,
  },
  {
    id: 'pages',
    title: 'Pages are yours to change',
    line: 'Say what you want to see',
    relevant: ({ managers }) => managers > 0,
  },
  {
    id: 'computers',
    title: 'More than one computer',
    line: 'Each does what it is good at',
    relevant: () => true,
  },
];
