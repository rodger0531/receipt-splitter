// Accuracy benchmark against hand-transcribed ground truth.
//   bun bench/run.ts [--engine paddle|tesseract] [--ink sat|max|none] [--no-localize] [--no-flatten] [--no-marks] [--no-cache] [--verbose] [photo[+photo...][=truth photo]...]
// Photos live in bench/samples (gitignored); ground truth in bench/truth.ts.
// Env: DET_SHORT=<px> text detection short side (0 = full size, the old setting); PADDLE_PADDED=1 pads every text box
// to the widest (the library default) instead of reading each at its own width.
// OCR results are cached in bench/.cache (keyed by photo bytes + options) so parser
// changes can be re-scored in seconds.

import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanPhotos } from '../src/ocr/pipeline.ts';
import { levenshtein } from '../src/ocr/merge.ts';
import type { InkFilter } from '../src/ocr/image.ts';
import type { Entry, ReceiptExtraction } from '../src/ocr/types.ts';
import { createNodeEngine, loadPhoto } from './engine-node.ts';
import { truth, type TruthLine, type TruthReceipt } from './truth.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const take = (name: string) => {
  const i = args.indexOf(name);
  if (i < 0) return null;
  const v = args[i + 1]!;
  args.splice(i, 2);
  return v;
};
const has = (name: string) => {
  const i = args.indexOf(name);
  if (i >= 0) args.splice(i, 1);
  return i >= 0;
};
const engineName = (take('--engine') ?? 'paddle') as 'paddle' | 'tesseract';
const ink = (take('--ink') ?? 'sat') as InkFilter;
const localize = !has('--no-localize');
const flatten = !has('--no-flatten');
const marks = !has('--no-marks');
const noCache = has('--no-cache');
const verbose = has('--verbose');
const photos = args.length ? args : Object.keys(truth);

/** Align OCR entries to truth lines (LCS on SKU, falling back to kind+amount). */
function align(found: Entry[], want: TruthLine[]): [Entry | null, TruthLine | null][] {
  const same = (e: Entry, t: TruthLine) => e.sku === t[1] || (e.kind === t[0] && e.amount === t[5] && (e.sku ?? '').length > 0 && levenshtein(e.sku!, t[1]) <= 2);
  const n = found.length, m = want.length;
  const dp = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i]![j] = same(found[i]!, want[j]!) ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: [Entry | null, TruthLine | null][] = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && same(found[i]!, want[j]!)) out.push([found[i++]!, want[j++]!]);
    else if (j < m && (i >= n || dp[i]![j + 1]! >= dp[i + 1]![j]!)) out.push([null, want[j++]!]);
    else out.push([found[i++]!, null]);
  }
  return out;
}

const normName = (s: string) => s.replace(/\s+/g, '').toUpperCase();

type Score = { lines: number; found: number; extra: number; skuOk: number; amountOk: number; kindOk: number; nameErr: number; nameLen: number; review: number; totalOk: boolean; matched: boolean; dateOk: boolean | null; sectionOk: boolean };

function score(r: ReceiptExtraction | undefined, t: TruthReceipt): Score {
  const s: Score = { lines: t.lines.length, found: 0, extra: 0, skuOk: 0, amountOk: 0, kindOk: 0, nameErr: 0, nameLen: 0, review: 0, totalOk: false, matched: false, dateOk: null, sectionOk: false };
  if (!r) return { ...s, nameErr: t.lines.reduce((a, l) => a + normName(l[2]).length, 0), nameLen: t.lines.reduce((a, l) => a + normName(l[2]).length, 0) };
  for (const [e, l] of align(r.entries, t.lines)) {
    if (e && !l) s.extra++;
    if (!l) continue;
    const want = normName(l[2]);
    s.nameLen += want.length;
    if (!e) {
      s.nameErr += want.length;
      continue;
    }
    s.found++;
    if (e.sku === l[1]) s.skuOk++;
    if (e.amount === l[5]) s.amountOk++;
    if (e.kind === l[0]) s.kindOk++;
    if (e.needsReview) s.review++;
    s.nameErr += Math.min(want.length, levenshtein(normName(e.description), want));
  }
  s.totalOk = r.reconciliation.printedTotal === t.total;
  s.matched = r.reconciliation.status === 'matched' && r.reconciliation.computedTotal === t.total;
  s.dateOk = t.date ? r.date === t.date : null;
  s.sectionOk = r.section === t.section;
  return s;
}

const engine = await createNodeEngine({ cacheDir: noCache ? null : join(root, 'bench/.cache'), engine: engineName });
const rows: string[][] = [];
const all: Score[] = [];
let totalMs = 0;
for (const arg of photos) {
  // "close.jpg=costco-1.jpg": another photo (a crop, a retake) scored against an existing receipt's truth.
  // "top.jpg+bottom.jpg=costco-1.jpg": a long receipt photographed in parts, scanned together as on the phone.
  const [name, truthKey = name] = arg.split('=') as [string, string?];
  const want = truth[truthKey];
  if (!want) throw new Error(`no truth for ${truthKey}`);
  const t0 = performance.now();
  const images = await Promise.all(name.split('+').map((n) => loadPhoto(join(root, 'bench/samples', n))));
  const res = await scanPhotos(engine, images, { ink, localize, flatten, marks });
  totalMs += performance.now() - t0;
  // Pair receipts by order; report extra or missing receipts.
  want.forEach((t, k) => {
    const r = res.receipts[k];
    const sc = score(r, t);
    all.push(sc);
    rows.push([
      `${name}#${k + 1}`, t.section, `${sc.found}/${sc.lines}${sc.extra ? ` +${sc.extra}` : ''}`, `${sc.amountOk}/${sc.lines}`, `${sc.skuOk}/${sc.lines}`, `${sc.kindOk}/${sc.lines}`,
      `${Math.round((100 * sc.nameErr) / Math.max(1, sc.nameLen))}%`, String(sc.review), sc.totalOk ? 'yes' : 'NO', sc.matched ? 'MATCH' : r?.reconciliation.status ?? 'missing',
      sc.dateOk === null ? '-' : sc.dateOk ? 'yes' : 'NO', sc.sectionOk ? 'yes' : 'NO',
    ]);
    if (verbose && r) {
      for (const [e, l] of align(r.entries, t.lines)) {
        const ok = e && l && e.amount === l[5] && e.sku === l[1] && e.kind === l[0];
        if (!ok) console.log(`  ${name}#${k + 1}  want ${l ? `${l[0]} ${l[1]} ${l[5]} ${l[2]}` : '-'}   got ${e ? `${e.kind} ${e.sku} ${e.amount} ${e.description} [${e.issues.join(',')}]` : '-'}`);
      }
      for (const w of r.warnings) console.log(`  ${name}#${k + 1}  • ${JSON.stringify(w)}`);
    }
  });
  if (res.receipts.length !== want.length) rows.push([`${name}`, `receipts found ${res.receipts.length}, expected ${want.length}`]);
}

const head = ['receipt', 'section', 'lines', 'amount', 'sku', 'kind', 'nameCER', 'review', 'total', 'reconcile', 'date', 'sect'];
const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => [...(r[i] ?? '')].length)));
const fmt = (r: string[]) => r.map((c, i) => c.padEnd(widths[i] ?? 0)).join('  ');
console.log(`engine=${engineName} ink=${ink} localize=${localize} flatten=${flatten} marks=${marks}${engine.paddleMs ? ` paddle ${Math.round(engine.paddleMs)} ms` : ''}\n`);
console.log(fmt(head));
for (const r of rows) console.log(fmt(r));
const sum = (k: keyof Score) => all.reduce((a, s) => a + Number(s[k]), 0);
const L = sum('lines');
console.log(
  `\nTOTAL lines ${sum('found')}/${L}  amounts ${sum('amountOk')}/${L}  skus ${sum('skuOk')}/${L}  kinds ${sum('kindOk')}/${L}  ` +
    `nameCER ${Math.round((100 * sum('nameErr')) / sum('nameLen'))}%  extra ${sum('extra')}  review ${sum('review')}  ` +
    `totals ${all.filter((s) => s.totalOk).length}/${all.length}  reconciled ${all.filter((s) => s.matched).length}/${all.length}  ` +
    `dates ${all.filter((s) => s.dateOk).length}/${all.filter((s) => s.dateOk !== null).length}  ${noCache ? `${Math.round(totalMs)} ms` : ''}`,
);
await engine.terminate();
