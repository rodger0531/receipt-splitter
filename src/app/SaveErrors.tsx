import { Button } from '../components/ui.tsx';
import { dismissFailedEdit, useFailedEdits } from './data.ts';
import { useT } from './i18n.ts';

export function SaveErrors({ id, inline = false }: { id: string; inline?: boolean }) {
  const edits = useFailedEdits((state) => state[id]);
  const t = useT();
  if (!edits?.length) return null;
  return (
    <aside
      data-inline-save-errors={inline || undefined}
      data-floating-save-errors={!inline || undefined}
      className={inline ? 'flex flex-col gap-2' : 'fixed inset-x-0 top-[max(0.75rem,env(safe-area-inset-top))] z-40 mx-auto flex max-h-[40dvh] w-full max-w-lg flex-col gap-2 overflow-y-auto px-4'}
    >
      {edits.map(({ key, issue, retry }) => (
        <div key={key} className="rounded-control bg-danger-soft p-3 text-sm text-danger-deep">
          <p role="alert">{t(issue === 'refund' ? 'return.tooMuch' : `save.${issue}`)}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {['quota', 'missing', 'unavailable'].includes(issue) && <Button onClick={() => void retry()}>{t('save.retry')}</Button>}
            <Button variant="ghost" onClick={() => dismissFailedEdit(id, key)}>{t('save.dismiss')}</Button>
          </div>
        </div>
      ))}
    </aside>
  );
}
