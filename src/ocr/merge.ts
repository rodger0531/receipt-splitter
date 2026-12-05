// Multi-photo merge, coupon/void linking and total reconciliation. Pure.

import type { Entry, Footer, ParsedImage, ReceiptExtraction, Reconciliation } from './types.ts';

export function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length]!;
}

/** Two readings of the same printed line? Tolerates one unreadable field. */
export function sameLine(a: Entry, b: Entry): boolean {
  if (a.kind !== b.kind) return false;
  if (a.sku && b.sku && a.sku !== b.sku) return false;
  if (a.amount !== null && b.amount !== null && a.amount !== b.amount) {
    if (!a.altAmounts.includes(b.amount!) && !b.altAmounts.includes(a.amount)) return false;
  }
  return Boolean((a.sku && a.sku === b.sku) || (a.amount !== null && a.amount === b.amount));
}

export type Overlap = { k: number; trimA: number; trimB: number };

/**
 * Candidate overlaps between consecutive photos: the last k entries of A equal
 * the first k entries of B, optionally ignoring one cut-off entry at the edge.
 * Sorted best-first (largest k, then fewest trims).
 */
export function overlapCandidates(a: Entry[], b: Entry[]): Overlap[] {
  const out: Overlap[] = [];
  for (const trimA of [0, 1]) {
    for (const trimB of [0, 1]) {
      if (trimA && !a[a.length - 1]?.needsReview) continue;
      if (trimB && !b[0]?.needsReview) continue;
      const aa = a.slice(0, a.length - trimA);
      const bb = b.slice(trimB);
      for (let k = Math.min(aa.length, bb.length); k >= 1; k--) {
        let ok = true;
        for (let i = 0; i < k && ok; i++) ok = sameLine(aa[aa.length - k + i]!, bb[i]!);
        if (ok) out.push({ k, trimA, trimB });
      }
    }
  }
  out.sort((x, y) => y.k - x.k || x.trimA + x.trimB - (y.trimA + y.trimB));
  return out;
}

function pickBetter(a: Entry, b: Entry): Entry {
  const score = (e: Entry) => e.issues.length * 10 + (e.description ? 0 : 5) - e.confidence / 100;
  return score(b) < score(a) ? b : a;
}

function concat(images: ParsedImage[], choice: (Overlap | null)[]): Entry[] {
  let merged = [...(images[0]?.entries ?? [])];
  for (let i = 1; i < images.length; i++) {
    const next = images[i]!.entries;
    const ov = choice[i - 1];
    if (!ov) {
      merged = merged.concat(next);
      continue;
    }
    const head = merged.slice(0, merged.length - ov.trimA - ov.k);
    const shared = merged.slice(merged.length - ov.trimA - ov.k, merged.length - ov.trimA);
    const tail = next.slice(ov.trimB + ov.k);
    const sharedBest = shared.map((e, j) => pickBetter(e, next[ov.trimB + j]!));
    merged = head.concat(sharedBest, tail);
  }
  return merged;
}

/** Link coupons/voids to the item they reduce. Hints only; shown for review. */
export function linkCredits(entries: Entry[]): Entry[] {
  const out = entries.map((e) => ({ ...e, issues: [...e.issues] }));
  const voided = new Set<string>();
  for (let i = 0; i < out.length; i++) {
    const e = out[i]!;
    if (e.kind === 'item') continue;
    const before = out.slice(0, i).filter((x) => x.kind === 'item').reverse(); // nearest first
    let target: Entry | undefined;
    if (e.kind === 'void') {
      target =
        before.find((x) => x.sku === e.sku && x.amount === -(e.amount ?? NaN) && !voided.has(x.id)) ??
        before.find((x) => x.sku === e.sku && !voided.has(x.id));
      if (target) voided.add(target.id);
    } else {
      const ref = e.relatedSku;
      const adjacent = (x: Entry | undefined) => !!x && out[i - 1]?.id === x.id;
      if (ref) {
        target = before.find((x) => x.sku === ref);
        if (!target) {
          // Approximate SKU (OCR digit errors). Several plausible items, or one that is not
          // directly above the coupon, means the discount could go to the wrong person: review.
          const fuzzy = before.filter((x) => x.sku && (levenshtein(x.sku, ref) <= 2 || (ref.length >= 4 && x.sku.includes(ref))));
          target = fuzzy[0];
          if (target) {
            e.issues.push('link_fuzzy');
            if (new Set(fuzzy.map((x) => x.sku)).size > 1) {
              e.issues.push('link_ambiguous');
              e.needsReview = true;
            } else if (!adjacent(target)) e.needsReview = true;
          }
        }
      }
      if (!target && before[0]) {
        // Costco prints a coupon directly under its item; only a non-adjacent guess needs review.
        target = before[0];
        e.issues.push('link_adjacent');
        // A printed reference that matches nothing contradicts the position guess.
        if (!adjacent(target) || ref) e.needsReview = true;
      }
    }
    if (target) e.relatedEntryId = target.id;
    else {
      e.issues.push('link_missing');
      e.needsReview = true;
    }
  }
  return out;
}

export function sumAmounts(entries: Entry[]): number | null {
  let total = 0;
  for (const e of entries) {
    if (e.amount === null) return null;
    total += e.amount;
  }
  return total;
}

type TotalSource = NonNullable<Reconciliation['totalSource']>;

/** Distinct total readings worth testing line readings against (weak unlabeled/first-pass ones only if nothing better). */
export function totalCandidates(footer: Footer | undefined): number[] {
  if (!footer) return [];
  const strong: number[] = [];
  if (footer.tenders.length) strong.push(footer.tenders.reduce((s, t) => s + t.amount, 0) - (footer.change ?? 0));
  if (footer.barcode?.total != null) strong.push(footer.barcode.total);
  if (footer.rereadTotal !== null) strong.push(footer.rereadTotal);
  const weak = [footer.printedTotal, ...footer.unlabeledAmounts].filter((v): v is number => v !== null);
  return [...new Set(strong.length ? strong : weak)];
}

/**
 * The receipt total, voted from independent readings: the total box (first pass,
 * or a second inverted read), payment minus change, and the barcode digits.
 * The value most readings agree on wins; disagreement is reported, never hidden.
 */
export function printedTotalOf(footer: Footer | undefined, computed: number | null = null): Pick<Reconciliation, 'printedTotal' | 'totalSource' | 'agreeing'> & { warning?: string } {
  if (!footer) return { printedTotal: null, totalSource: null, agreeing: [] };
  const readings: { source: TotalSource; value: number; rank: number }[] = [];
  // Ranks break ties only. The inverted total box is the least reliable reading
  // (often cut to its last digits), so plain-print readings rank first.
  if (footer.tenders.length) {
    const paid = footer.tenders.reduce((s, t) => s + t.amount, 0);
    // Card payments (聯名卡, 信用卡) give no change, so a missing 找零 line is not a doubt there.
    const allCard = footer.tenders.every((t) => /卡|聯名|信用/.test(t.label));
    readings.push({ source: 'tender_minus_change', value: paid - (footer.change ?? 0), rank: footer.change === null && !allCard ? 3 : 0 });
  }
  if (footer.barcode?.total != null) readings.push({ source: 'barcode', value: footer.barcode.total, rank: 1 });
  if (footer.rereadTotal !== null) readings.push({ source: 'printed_total', value: footer.rereadTotal, rank: 2 });
  if (footer.printedTotal !== null && footer.printedTotal !== footer.rereadTotal) {
    readings.push({ source: 'printed_total', value: footer.printedTotal, rank: 4 });
  }
  // An unlabeled footer number (subtotal, tax, points, a misread line) is no evidence of the total: it is
  // used only when nothing else was read, never to tie or outvote payment, barcode or the total box.
  if (!readings.length) for (const v of footer.unlabeledAmounts) readings.push({ source: 'unlabeled', value: v, rank: 5 });
  // The left edge of the black total box is often read as a leading "1" ("14941" for 4,941).
  const known = new Set([computed, ...readings.filter((r) => r.source !== 'printed_total').map((r) => r.value)].filter((v): v is number => v !== null));
  for (const r of readings) {
    const rest = String(r.value).slice(1);
    // "1" + a whole amount: "10" is not the edge plus "0", and "1049" is not "049".
    if (r.source === 'printed_total' && /^1[1-9]\d/.test(String(r.value)) && known.has(Number(rest)) && !known.has(r.value)) r.value = Number(rest);
  }
  // Single digits are fragments (a cut box, a stray mark) once any longer reading exists.
  if (readings.some((r) => r.value >= 10)) readings.splice(0, readings.length, ...readings.filter((r) => r.value >= 10));
  // One source, one vote: the total box read twice (first pass and inverted re-read, possibly equal only after the
  // edge correction) or an amount repeated in the footer must not outvote two independent sources.
  const seen = new Set<string>();
  readings.splice(0, readings.length, ...readings.sort((a, b) => a.rank - b.rank).filter((r) => !seen.has(`${r.source}|${r.value}`) && seen.add(`${r.source}|${r.value}`)));
  if (!readings.length) return { printedTotal: null, totalSource: null, agreeing: [] };

  const votes = new Map<number, typeof readings>();
  for (const r of readings) votes.set(r.value, [...(votes.get(r.value) ?? []), r]);
  // Most votes; then the reading equal to the sum of the lines; then rank. (A single reading that equals the
  // sum must not outvote readings that agree with each other: a missed line can make the sum match a stray amount.)
  const best = [...votes.entries()].sort(
    (a, b) =>
      b[1].length - a[1].length ||
      Number(b[0] === computed) - Number(a[0] === computed) ||
      Math.min(...a[1].map((r) => r.rank)) - Math.min(...b[1].map((r) => r.rank)),
  )[0]!;
  const [value, group] = best;
  const top = group.sort((a, b) => a.rank - b.rank)[0]!;
  const others = readings.filter((r) => r.value !== value);
  let warning: string | undefined;
  if (group.length === 1 && top.rank >= 4) {
    warning = `Total uncertain: ${readings.map((r) => `${r.source}=${r.value}`).join(', ')}. Using ${value}; please check.`;
  } else if (others.length) {
    warning = `Total readings disagree: ${readings.map((r) => `${r.source}=${r.value}`).join(', ')}. Using ${value}; please check.`;
  } else if (readings.length === 1 && top.rank >= 2) {
    warning = `Total taken from ${top.source === 'barcode' ? 'the barcode digits' : top.source === 'tender_minus_change' ? 'payment lines only' : top.source === 'unlabeled' ? 'an unlabeled footer amount' : 'a second read of the total box'}; please check it.`;
  }
  return { printedTotal: value, totalSource: top.source, agreeing: group.map((r) => r.source), warning };
}

function reconcile(entries: Entry[], footer: Footer | undefined): { rec: Reconciliation; warning?: string } {
  const computedTotal = sumAmounts(entries);
  const { printedTotal, totalSource, agreeing, warning } = printedTotalOf(footer, computedTotal);
  const difference = computedTotal !== null && printedTotal !== null ? computedTotal - printedTotal : null;
  const status: Reconciliation['status'] =
    computedTotal === null ? 'incomplete' : printedTotal === null ? 'unverified' : difference === 0 ? 'matched' : 'mismatch';
  return { rec: { computedTotal, printedTotal, totalSource, agreeing, difference, status }, warning };
}

const key = (e: Entry) => `${e.kind}|${e.sku ?? '?'}|${e.amount ?? '?'}`;

/** Masks over flagged entries whose alternative readings make the sum hit the target. */
function altSolutions(entries: Entry[], target: number): { flagged: Entry[]; masks: number[] } {
  const flagged = entries.filter((e) => e.altAmounts.length && e.amount !== null).slice(0, 10);
  const base = sumAmounts(entries);
  const masks: number[] = [];
  if (base === null) return { flagged, masks };
  for (let mask = 0; mask < 1 << flagged.length; mask++) {
    let total = base;
    flagged.forEach((e, i) => {
      if (mask & (1 << i)) total += e.altAmounts[0]! - e.amount!;
    });
    if (total === target) masks.push(mask);
  }
  return { flagged, masks };
}

function applyAlternatives(entries: Entry[], flagged: Entry[], mask: number): Entry[] {
  const pick = new Set(flagged.filter((_, i) => mask & (1 << i)).map((e) => e.id));
  return entries.map((e) =>
    pick.has(e.id)
      ? { ...e, amount: e.altAmounts[0]!, altAmounts: [e.amount!, ...e.altAmounts.slice(1)], issues: [...e.issues, 'resolved_by_total'], needsReview: true }
      : e,
  );
}

/**
 * Split the ordered photo segments into receipts: a segment showing a store
 * header starts a new receipt, as does any segment after one showing the total.
 * Segments without a header continue the previous receipt (long receipt, several photos).
 */
export function groupSegments(segments: ParsedImage[]): ParsedImage[][] {
  const groups: ParsedImage[][] = [];
  for (const seg of segments) {
    const current = groups[groups.length - 1];
    const closed = current?.some((s) => s.hasFooter);
    if (!current || seg.hasHeader || seg.separate || closed) groups.push([seg]);
    else current.push(seg);
  }
  return groups;
}

export function buildExtraction(images: ParsedImage[]): ReceiptExtraction {
  const warnings = images.flatMap((im) => im.warnings);
  const last = images[images.length - 1];
  images.forEach((im, i) => {
    if (i > 0 && im.hasHeader) warnings.push(`Photo ${i + 1} shows the receipt header; photos may be out of order.`);
    if (i < images.length - 1 && im.hasFooter) warnings.push(`Photo ${i + 1} shows the total; photos may be out of order.`);
  });
  if (images.length && !images[0]!.hasHeader) warnings.push('Receipt header not found in the first photo; the top may be cut off.');
  if (last && !last.hasFooter) warnings.push('Total not found in the last photo; the bottom may be cut off.');

  // Overlap per boundary; if ambiguous, let the printed total pick, else take the largest.
  const footer = images.find((im) => im.hasFooter)?.footer;
  const options: (Overlap | null)[][] = [];
  for (let i = 1; i < images.length; i++) {
    const cands = overlapCandidates(images[i - 1]!.entries, images[i]!.entries);
    if (cands.length === 0) {
      warnings.push(`Photos ${i} and ${i + 1} share no recognizable line. Retake them with some overlap, or check for missing items.`);
      options.push([null]);
    } else {
      const pair = [images[i - 1]!, images[i]!];
      const seen = new Map<string, Overlap>();
      for (const c of cands) {
        const sig = concat(pair, [c]).map(key).join(',');
        if (!seen.has(sig)) seen.set(sig, c);
      }
      const distinct = [...seen.values()];
      // A short overlap made only of repeated items may be coincidence: also consider "no overlap".
      const onlyRepeats = distinct.length === 1 && distinct[0]!.k === 1;
      options.push(distinct.length > 1 || onlyRepeats ? [...distinct, null] : distinct);
    }
  }
  const targets = totalCandidates(footer);
  const combos: (Overlap | null)[][] = [];
  const walk = (i: number, acc: (Overlap | null)[]) => {
    if (combos.length >= 256) return;
    if (i === options.length) return void combos.push(acc);
    for (const o of options[i]!) walk(i + 1, [...acc, o]);
  };
  walk(0, []);
  const ambiguousOverlap = combos.length > 1;

  // Candidate arrangements = overlap choice x alternative readings. Apply only a unique exact match.
  let entries = concat(images, combos[0]!);
  let resolvedByTotal = false;
  const sum0 = sumAmounts(entries);
  if (targets.length && !(sum0 !== null && targets.includes(sum0))) {
    const solutions: { combo: (Overlap | null)[]; flagged: Entry[]; mask: number }[] = [];
    for (const target of targets) {
      for (const combo of combos) {
        const cand = concat(images, combo);
        const { flagged, masks } = altSolutions(cand, target);
        for (const mask of masks) if (mask !== 0 || combo !== combos[0]) solutions.push({ combo, flagged, mask });
      }
    }
    if (solutions.length === 1) {
      const sol = solutions[0]!;
      entries = applyAlternatives(concat(images, sol.combo), sol.flagged, sol.mask);
      resolvedByTotal = true;
      const names = sol.flagged.filter((_, i) => sol.mask & (1 << i)).map((e) => e.description || e.sku);
      if (names.length) warnings.push(`Used the alternative reading for ${names.join(', ')}: it is the only reading that matches the printed total. Please confirm.`);
      if (ambiguousOverlap) warnings.push('Photo overlap was ambiguous (repeated items at a boundary); chose the only arrangement that matches the printed total. Please confirm.');
    } else if (solutions.length > 1) {
      warnings.push(`Several readings match the printed total (${solutions.length}); review flagged lines.`);
    }
  } else if (ambiguousOverlap && targets.length) {
    const matching = combos.filter((c) => targets.includes(sumAmounts(concat(images, c)) ?? NaN));
    if (matching.length === 1) {
      entries = concat(images, matching[0]!);
      resolvedByTotal = true;
      warnings.push('Photo overlap was ambiguous (repeated items at a boundary); chose the only arrangement that matches the printed total. Please confirm.');
    }
  }
  if (ambiguousOverlap && !resolvedByTotal) {
    warnings.push('Photo overlap is ambiguous (repeated items at a boundary). Check for duplicated or missing lines.');
  }

  entries = linkCredits(entries);
  const { rec, warning } = reconcile(entries, footer);
  if (warning) warnings.push(warning);
  const unknown = entries.filter((e) => e.amount === null);
  const printedTotal = rec.printedTotal;
  if (unknown.length === 1 && printedTotal !== null && !entries.some((e) => e.altAmounts.length)) {
    const rest = entries.reduce((s, e) => s + (e.amount ?? 0), 0);
    const u = unknown[0]!;
    warnings.push(`The printed total implies ${printedTotal - rest} for "${u.description || u.sku}". Enter it only if it matches the photo.`);
  }

  // Printed counts as independent cross-checks of the line list.
  const checks: ReceiptExtraction['checks'] = [];
  if (footer?.couponCount != null) {
    const found = entries.filter((e) => e.kind === 'coupon').length;
    checks.push({ name: 'coupon_count', printed: footer.couponCount, found, ok: found === footer.couponCount });
  }
  if (footer?.itemCount != null) {
    const found = entries.filter((e) => e.kind === 'item').reduce((s, e) => s + (e.quantity ?? 1), 0);
    checks.push({ name: 'item_count', printed: footer.itemCount, found, ok: found === footer.itemCount });
  }
  for (const c of checks.filter((c) => !c.ok)) {
    warnings.push(`${c.name === 'coupon_count' ? 'Coupon count (折價券數量)' : 'Item count (商品數總計)'} is ${c.printed} on the receipt but ${c.found} were found.`);
  }

  return {
    schemaVersion: 1,
    source: 'ocr:costco-tw',
    merchant: 'Costco',
    section: images.map((im) => im.section).find(Boolean) ?? 'main',
    photoIndexes: [...new Set(images.map((im) => im.photoIndex))],
    date: images.map((im) => im.footer.date ?? im.footer.barcode?.date).find(Boolean) ?? null,
    currency: 'TWD',
    entries,
    reconciliation: rec,
    checks,
    warnings,
  };
}

/** Score of an entry reading: lower is better (fewest issues, a description, higher confidence). A single number read is weaker than two that disagree. */
const readingScore = (e: Entry) =>
  e.issues.reduce((s, i) => s + (i === 'quantity_inferred' ? 0 : i === 'unit_price_missing' ? 15 : 10), 0) + (e.description ? 0 : 5) - e.confidence / 100;

/** The better reading of one line; the description comes from whichever read saw it more clearly. */
function better(a: Entry, b: Entry): Entry {
  const win = readingScore(b) < readingScore(a) ? b : a, other = win === a ? b : a;
  if (other.description && other.descriptionConfidence > win.descriptionConfidence + 5) {
    return { ...win, description: other.description, descriptionConfidence: other.descriptionConfidence, rawLines: [other.rawLines[0] ?? '', ...win.rawLines.slice(1)] };
  }
  return win;
}

/** Two readings of the same printed line from two reads of the same image (looser than sameLine: one field may be misread). */
function sameReading(a: Entry, b: Entry): boolean {
  if (a.kind !== b.kind) return false;
  if (a.sku && b.sku && a.sku === b.sku) return true;
  const amountsAgree = a.amount !== null && (a.amount === b.amount || b.altAmounts.includes(a.amount) || a.altAmounts.includes(b.amount ?? NaN));
  if (!amountsAgree || !a.sku || !b.sku) return false;
  return levenshtein(a.sku, b.sku) <= 2 || (Math.min(a.sku.length, b.sku.length) >= 4 && (a.sku.includes(b.sku) || b.sku.includes(a.sku)));
}

/**
 * Combine two reads of the same receipt image (different preprocessing). Lines are
 * aligned by item number and amount; for each line the better reading wins (the
 * one whose quantity × unit price confirms the amount, fewest issues). Where only
 * one read has lines between two aligned ones, the read with more clean lines there wins.
 */
export function mergeReadings(a: ParsedImage, b: ParsedImage): ParsedImage {
  const A = a.entries, B = b.entries;
  const n = A.length, m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) dp[i]![j] = sameReading(A[i]!, B[j]!) ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: Entry[] = [];
  let ga: Entry[] = [], gb: Entry[] = [];
  const flushGap = () => {
    if (ga.length === gb.length) ga.forEach((e, k) => out.push(better(e, gb[k]!)));
    else {
      const clean = (g: Entry[]) => g.filter((e) => !e.needsReview).length;
      out.push(...(clean(gb) > clean(ga) ? gb : ga));
    }
    ga = [];
    gb = [];
  };
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && sameReading(A[i]!, B[j]!) && dp[i]![j] === dp[i + 1]![j + 1]! + 1) {
      flushGap();
      out.push(better(A[i]!, B[j]!));
      i++;
      j++;
    } else if (j < m && (i >= n || dp[i]![j + 1]! >= dp[i + 1]![j]!)) gb.push(B[j++]!);
    else ga.push(A[i++]!);
  }
  flushGap();
  // Keep entry ids unique within the segment (both reads number their entries from e0).
  const entries = out.map((e, k) => ({ ...e, id: `s${a.imageIndex}-e${k}` }));
  const fa = a.footer, fb = b.footer;
  const footer = { ...fa };
  for (const key of Object.keys(fa) as (keyof typeof fa)[]) {
    if (fa[key] === null && fb[key] !== null) (footer as Record<string, unknown>)[key] = fb[key];
  }
  // Footer readings are not merged value by value (that would double-count misreads as votes): a field the
  // first read missed is taken from the second.
  if (!fa.tenders.length) footer.tenders = fb.tenders;
  if (fa.printedTotal === null) footer.totalSource = fb.totalSource;
  return {
    ...a,
    section: a.section ?? b.section,
    hasHeader: a.hasHeader || b.hasHeader,
    hasFooter: a.hasFooter || b.hasFooter,
    entries,
    footer,
    warnings: a.warnings.length <= b.warnings.length ? a.warnings : b.warnings,
  };
}
