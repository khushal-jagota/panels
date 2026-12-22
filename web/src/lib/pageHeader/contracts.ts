export type PageMenuEntry = {
  id: string;
  label: string;
  value?: string;
  disabled?: boolean;
  destructive?: boolean;
} & (
  | {
    run: () => void;
    confirm?: string;
  }
  | { field: { value: string; placeholder: string; save: (value: string) => void } }
);

export type RecapTimes = {
  updatedAt: number | null;
  requestedAt: number | null;
};
