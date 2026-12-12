// Spending per month (per person, per place, the last six months) and items whose price changed.
import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { localDate } from '../../core/factory.ts';
import { monthlySpending, monthsEnding, monthsWithData, shiftMonth, type MonthSpending, type Place } from '../../core/insights.ts';
import { formatMoney } from '../../core/money.ts';
import { priceInsights, type PriceRecord } from '../../core/prices.ts';
import type { Member, Session } from '../../core/types.ts';
import { db } from '../../storage/db.ts';
import { usePeople } from '../../app/data.ts';
import { useT, type T } from '../../app/i18n.ts';
import { Page } from '../../app/Shell.tsx';
import { homeTrail } from '../common.tsx';
import { Badge, Card, IconButton, MemberChip, Sheet } from '../../components/ui.tsx';

const shortDate = (d: string) => d.slice(5).replace('-', '/');

export function InsightsPage() {
  const t = useT();
  // Overviews say which months have trips; only the trips of the months shown are read (and settled).
  const overviews = useLiveQuery(() => db.overviews.toArray(), []);
  const prices = useLiveQuery(async () => priceInsights(await db.prices.toArray()), []);
  const people = usePeople();
  const [picked, setMonth] = useState<string | null>(null);
  const [item, setItem] = useState<string | null>(null);
  const months = monthsWithData(overviews ?? []);
  const month = picked ?? months[0] ?? localDate().slice(0, 7);
  // The chart ends at the latest month (or the one shown, if later), so picking a column only moves the highlight.
  const latest = months[0] && months[0] > month ? months[0] : month;
  const chart = monthsEnding(month < shiftMonth(latest, -5) ? month : latest, 6);
  const shown = [...new Set([...chart, month, shiftMonth(month, -1)])].sort();
  // The months' trips, with the month each counts in as stored in its overview (see monthlySpending). The page shows the
  // month these were read for: after a step it shows the new month once its trips are in, never the new month
  // computed from the old month's trips (an empty month for a moment).
  const view = useLiveQuery(async () => {
    const rows = await db.overviews.where('month').anyOf(shown).toArray();
    const sessions = (await db.sessions.bulkGet(rows.map((o) => o.id))).filter((s): s is Session => !!s);
    const monthOf = new Map(rows.map((o) => [o.id, o.month]));
    const spending = new Map(shown.map((m) => [m, monthlySpending(sessions, m, (s) => monthOf.get(s.id) ?? '')]));
    return { month, chart, spending };
  }, [shown.join(), month]);
  if (!overviews || !view || !prices) return null;

  const trend = view.chart.map((m) => view.spending.get(m)!).filter((m) => m.sessions || m.month === view.month);
  const current = view.spending.get(view.month)!;
  const previous = view.spending.get(shiftMonth(view.month, -1))!;
  // Steps count from the month asked for, so quick taps add up even before the last one's trips are read.
  const step = (n: number) => setMonth(shiftMonth(month, n));
  const isLatest = month >= (months[0] ?? month);
  // Names and colours as they are now; a person no longer in the directory keeps the latest snapshot.
  const memberOf = (personId: string): Pick<Member, 'name' | 'initials' | 'color'> => {
    const p = people?.find((x) => x.id === personId);
    if (p) return p;
    const snap = overviews.flatMap((o) => o.members).find((m) => m.personId === personId);
    return snap ?? { name: '?', initials: '?', color: 'var(--color-muted)' };
  };
  const { changes, histories } = prices;

  return (
    <Page title={t('insights.title')} trail={homeTrail(t)}>
      <div className="flex items-center justify-between gap-2">
        <IconButton icon="back" label={t('insights.prevMonth')} onClick={() => step(-1)} />
        <h2 className="text-lg font-semibold tabular-nums" aria-live="polite">{monthLabel(view.month, t)}</h2>
        <IconButton icon="back" className="rotate-180" label={t('insights.nextMonth')} disabled={isLatest} onClick={() => step(1)} />
      </div>

      <Card className="flex flex-col gap-3">
        <div>
          <div className="text-sm text-secondary">{t('insights.total')}</div>
          <div className="text-3xl font-semibold tabular-nums">{formatMoney(current.total)}</div>
          <div className="text-sm text-secondary">
            {t('insights.sessions', { n: current.sessions })}
            {previous.sessions > 0 && current.sessions > 0 && ` · ${delta(current.total - previous.total, t)}`}
          </div>
        </div>
        {trend.length > 1 ? (
          <TrendChart trend={trend} month={view.month} onPick={setMonth} t={t} />
        ) : <p className="text-sm text-secondary">{t('insights.trendHint')}</p>}
      </Card>

      {current.sessions === 0 ? (
        <p className="px-1 text-sm text-muted">{t('insights.empty')}</p>
      ) : (
        <>
          <Card className="flex flex-col gap-2">
            <h2 className="font-semibold">{t('insights.people')}</h2>
            <Bars rows={current.people.map((p) => ({ key: p.personId, label: memberOf(p.personId).name, amount: p.amount, lead: <MemberChip member={memberOf(p.personId)} size="sm" active /> }))} />
          </Card>
          <Card className="flex flex-col gap-2">
            <h2 className="font-semibold">{t('insights.places')}</h2>
            <Bars rows={current.places.map((p) => ({ key: placeName(p.place, t), label: placeName(p.place, t), amount: p.amount }))} />
          </Card>
        </>
      )}
      {current.unsettled > 0 && <p className="px-1 text-[13px] text-secondary">{t('insights.unsettled', { n: current.unsettled })}</p>}

      <Card className="flex flex-col gap-1">
        <h2 className="font-semibold">{t('insights.prices')}</h2>
        {changes.length === 0 && <p className="text-sm text-muted">{t('insights.pricesEmpty')}</p>}
        <ul className="flex flex-col">
          {changes.map(({ latest, previous, change }) => (
            <li key={latest.key} className="border-b border-line-soft last:border-b-0">
              <button type="button" className="flex min-h-12 w-full items-center gap-2 py-1 text-left focus-visible:outline-2 focus-visible:outline-focus" onClick={() => setItem(latest.key)}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{latest.description || latest.sku}</span>
                  <span className="block text-[13px] text-secondary">
                    {shortDate(previous.date)} {formatMoney(previous.unitPrice)} → {shortDate(latest.date)}
                  </span>
                </span>
                <span className="flex flex-col items-end gap-0.5">
                  <span className="tabular-nums">{formatMoney(latest.unitPrice)}</span>
                  <Badge tone={change > 0 ? 'amber' : 'green'}>{t(change > 0 ? 'insights.up' : 'insights.down', { amount: formatMoney(Math.abs(change)) })}</Badge>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Card>

      {item && <PriceSheet records={histories.get(item) ?? []} onClose={() => setItem(null)} t={t} />}
    </Page>
  );
}

function monthLabel(month: string, t: T) {
  const [y, m] = month.split('-');
  return t('insights.month', { y: y!, m: Number(m) });
}

function delta(change: number, t: T) {
  if (change === 0) return t('insights.same');
  return t(change > 0 ? 'insights.more' : 'insights.less', { amount: formatMoney(Math.abs(change)) });
}

function placeName(p: Place, t: T) {
  return p.kind === 'section' ? t(`section.${p.section}`) : p.name;
}

/**
 * Available months of totals as columns: one hue, the month shown in full colour and the others dimmed. Each column is a
 * button that picks its month; its value is in the label (and on the shown month's cap).
 */
function TrendChart({ trend, month, onPick, t }: { trend: MonthSpending[]; month: string; onPick: (m: string) => void; t: T }) {
  const max = Math.max(1, ...trend.map((m) => m.total));
  return (
    <div role="group" aria-label={t('insights.trend')}>
      <div className="mb-1 text-sm text-secondary">{t('insights.trend')}</div>
      <div className="flex h-32 items-end gap-1 border-b border-line">
        {trend.map((m) => {
          const on = m.month === month;
          const label = `${monthLabel(m.month, t)}：${formatMoney(m.total)}`;
          return (
            <button
              key={m.month}
              type="button"
              onClick={() => onPick(m.month)}
              aria-label={label}
              aria-pressed={on}
              title={label}
              className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-t-md focus-visible:outline-2 focus-visible:outline-focus"
            >
              {on && m.total > 0 && <span className="mb-1 text-[13px] font-semibold tabular-nums text-ink">{formatMoney(m.total)}</span>}
              <span
                className={`w-full max-w-6 rounded-t-[4px] transition-[height] ${on ? 'bg-chart' : 'bg-chart-dim group-hover:bg-chart/60'}`}
                style={{ height: `${(Math.max(0, m.total) / max) * 80}%` }} // room above for the shown month's value
              />
            </button>
          );
        })}
      </div>
      <div className="mt-1 flex gap-1" aria-hidden>
        {trend.map((m) => (
          <span key={m.month} className={`flex-1 text-center text-xs tabular-nums ${m.month === month ? 'font-semibold text-ink' : 'text-muted'}`}>
            {Number(m.month.slice(5))}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Horizontal bars from one baseline, largest first; the value sits at the tip in text colour. */
function Bars({ rows }: { rows: { key: string; label: string; amount: number; lead?: React.ReactNode }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.amount));
  return (
    <ul className="flex flex-col gap-2">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[6.5rem_1fr] items-center gap-2 text-sm">
          <span className="flex min-w-0 items-center gap-1.5">
            {r.lead}
            <span className="truncate">{r.label}</span>
          </span>
          <span className="flex min-w-0 items-center gap-2">
            <span className="h-3 rounded-r-[4px] bg-chart" style={{ width: `${(Math.max(0, r.amount) / max) * 70}%` }} />
            <span className="shrink-0 tabular-nums">{formatMoney(r.amount)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Every price of one item, newest first, with the change from the trip before. */
function PriceSheet({ records, onClose, t }: { records: PriceRecord[]; onClose: () => void; t: T }) {
  const first = records[0];
  return (
    <Sheet open onClose={onClose} title={first?.description || first?.sku || t('insights.priceHistory')}>
      <div className="flex flex-col gap-2">
        {first?.sku && <div className="text-[13px] text-secondary">#{first.sku}</div>}
        <table className="w-full text-sm tabular-nums">
          <thead>
            <tr className="text-left text-[13px] text-secondary">
              <th className="py-1 font-medium">{t('insights.colDate')}</th>
              <th className="py-1 text-right font-medium">{t('insights.colPrice')}</th>
              <th className="py-1 text-right font-medium">{t('insights.colChange')}</th>
            </tr>
          </thead>
          <tbody>
            {records.map((r, i) => {
              const before = records[i + 1];
              const change = before ? r.unitPrice - before.unitPrice : 0;
              return (
                <tr key={r.id} className="border-t border-line-soft">
                  <td className="py-2">{r.date}</td>
                  <td className="py-2 text-right">{formatMoney(r.unitPrice)}</td>
                  <td className={`py-2 text-right ${change > 0 ? 'text-warn-deep' : change < 0 ? 'text-positive' : 'text-muted'}`}>{before ? (change === 0 ? '—' : formatMoney(change, { sign: true })) : ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Sheet>
  );
}

