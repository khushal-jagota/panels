/** Append in publication order. The permanent id also names the folder beside this file. */
export type Story = {
  id: string;
  title: string;
  line: string;
  relevant: (audience: { managers: number; wide: boolean }) => boolean;
};

export const stories: readonly Story[] = [];
