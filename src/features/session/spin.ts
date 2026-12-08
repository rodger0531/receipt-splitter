// The who-pays roulette's spin, as steps (pure, so it can be tested).

/** How long a whole spin takes, however many go round. */
const SPIN_MS = 2600;

/**
 * The steps of one spin: which member is lit at each step, and how long it stays lit (ms). Round and round (at least
 * about 18 steps, so a pair still spins a while), quick at first and slowing to a stop on `winner`, in about SPIN_MS:
 * each step lasts 1 to 10 parts, rising with the cube of how far through it is.
 */
export function spinSteps(members: number, winner: number): { index: number; ms: number }[] {
  const rounds = Math.max(2, Math.ceil(18 / members));
  const total = rounds * members + winner + 1;
  const weight = (i: number) => 1 + 9 * (i / (total - 1)) ** 3;
  let sum = 0;
  for (let i = 0; i < total; i++) sum += weight(i);
  return Array.from({ length: total }, (_, i) => ({ index: i % members, ms: Math.round((weight(i) * SPIN_MS) / sum) }));
}
