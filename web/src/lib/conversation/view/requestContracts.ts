export type ViewPageRequestOwner = Readonly<{
    kind: 'restoration' | 'restoration-fallback';
    signal: AbortSignal;
    isCurrent: () => boolean;
}>;
