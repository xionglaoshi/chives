const paths = {
  trends: 'M13 3c1 5 6 6 6 12a7 7 0 0 1-14 0c0-3 2-6 4-8 0 4 1 5 2 5 2-2 3-5 2-9z',
  surge: 'M3 18 10 11 14 15 21 6M14 6H21V13',
};

export function BoardIcon({board, size = 18}: {board: keyof typeof paths; size?: number}) {
  return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
    strokeWidth={board === 'trends' ? 1.6 : 1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[board]} />
  </svg>;
}
