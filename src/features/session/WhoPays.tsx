// 今天誰請客: a roulette of the session's members, found by long-pressing the session's total. It lights them in turn,
// slowing down, and lands on one. Just for fun: it changes nothing in the session.
import { useEffect, useState } from 'react';
import type { Member } from '../../core/types.ts';
import { useT } from '../../app/i18n.ts';
import { Button, MemberChip, Sheet } from '../../components/ui.tsx';
import { spinSteps } from './spin.ts';

export function WhoPays({ open, onClose, members: listed }: { open: boolean; onClose: () => void; members: readonly Member[] }) {
  const t = useT();
  // One chip per person (an old backup can list someone twice).
  const members = listed.filter((m, i) => listed.findIndex((x) => x.personId === m.personId) === i);
  // One spin: its number (a new one restarts), where the light is, and whether it has stopped.
  const [spin, setSpin] = useState(0);
  const [lit, setLit] = useState<number | null>(null);
  const [stopped, setStopped] = useState(false);
  useEffect(() => {
    if (!open || members.length === 0) return;
    const winner = Math.floor(Math.random() * members.length);
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const steps = still ? [{ index: winner, ms: 0 }] : spinSteps(members.length, winner);
    let timer: number | undefined;
    let i = 0;
    const next = () => {
      const step = steps[i++];
      if (!step) return setStopped(true);
      setLit(step.index);
      timer = window.setTimeout(next, step.ms);
    };
    timer = window.setTimeout(next, 0);
    return () => window.clearTimeout(timer);
  }, [open, spin, members.length]);

  const winner = stopped && lit !== null ? members[lit] : undefined;
  // A new spin (again, or the next time it opens) starts from nothing lit.
  const reset = () => {
    setStopped(false);
    setLit(null);
  };
  const close = () => {
    reset();
    onClose();
  };
  return (
    <Sheet open={open} onClose={close} title={t('whoPays.title')}>
      <div className="flex flex-col items-center gap-5 py-2">
        <ul className="flex flex-wrap justify-center gap-4" aria-hidden>
          {members.map((m, i) => (
            <li key={m.personId} className={`flex flex-col items-center gap-1 transition-transform duration-100 motion-reduce:transition-none ${lit === i ? 'scale-125' : 'opacity-60'}`}>
              <MemberChip member={m} active={lit === i} />
              <span className="max-w-20 truncate text-xs">{m.name}</span>
            </li>
          ))}
        </ul>
        <p role="status" data-testid="who-pays-result" className={`text-center text-2xl font-black ${winner ? 'text-stamp' : 'text-muted'}`}>
          {winner ? t('whoPays.result', { name: winner.name }) : t('whoPays.spinning')}
        </p>
        <div className="flex gap-2">
          <Button
            disabled={!stopped}
            onClick={() => {
              reset();
              setSpin((n) => n + 1);
            }}
          >
            {t('whoPays.again')}
          </Button>
          <Button variant="primary" onClick={close}>
            {t('common.close')}
          </Button>
        </div>
        <p className="text-xs text-muted">{t('whoPays.note')}</p>
      </div>
    </Sheet>
  );
}
