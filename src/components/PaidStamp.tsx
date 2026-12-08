// The red rubber stamp: a double-ruled box (the outer rule a ring that follows the corners), tilted as a hand would
// press it, its big line over a small spaced-out English one. On the splash (a different one each visit) and on Settle
// once everything is paid (已結清, Settle's alone). `landing`: it slams down (big, a little squash, its size); still with
// reduced motion.
import type { StampWords } from '../app/stamps.ts';

export function PaidStamp({ words, landing, className = '', testId }: { words: StampWords; landing?: boolean; className?: string; testId?: string }) {
  return (
    <span
      data-testid={testId}
      className={`flex w-max -rotate-12 flex-col items-center rounded-lg border-[3px] border-stamp px-3 pb-1 pt-0.5 text-stamp shadow-[0_0_0_2px_var(--color-card),0_0_0_4px_var(--color-stamp)] ${landing ? 'animate-stamp motion-reduce:animate-none' : ''} ${className}`}
    >
      {/* Longer words set smaller, so the stamp stays about as wide and covers only the dotted leaders on a narrow phone. */}
      <span className={`whitespace-nowrap pl-[0.15em] font-black leading-tight tracking-[0.15em] ${[...words.zh].length >= 4 ? 'text-[23px]' : 'text-[28px]'}`}>{words.zh}</span>
      <span className={`whitespace-nowrap font-bold ${words.en.length > 9 ? 'pl-[0.2em] text-[10px] tracking-[0.2em]' : 'pl-[0.4em] text-xs tracking-[0.4em]'}`}>{words.en}</span>
    </span>
  );
}
