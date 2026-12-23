# Receipt Splitter v2: Implementation Plan (fully local)

Status: Ready for implementation. OCR prototype and benchmark are done (`costco-ocr/`).
Target: mobile-first, local-first PWA hosted as static files on GitHub Pages.
Language: TypeScript (strict). UI is Traditional Chinese (zh-TW) by default, with English.
Supersedes: plan v1. No AI, accounts, gateway or network calls.

## 1. Mission

After a Costco trip, the user photographs the session's receipts. A session can include the main checkout, the food court and the pharmacy. One photo may hold several receipts, and one long receipt may take several photos. The phone reads them on the device. The user reviews the lines, assigns them to people with taps, and gets one settlement for the whole session. Everything runs in the browser, and nothing leaves the device.

### Non-negotiables

- Recognition, parsing, allocation, rounding, reconciliation and settlement all run in the browser. The app makes no request to anything except its own origin, at any time.
- After the first load and cache, every feature works offline, OCR included.
- No silent changes:
  - An unknown amount is never treated as zero.
  - A mismatch with the printed total is never balanced automatically.
  - An OCR reading chosen by the app is always visible and confirmable.
- No telemetry and no third-party requests. Photos never leave the device. Membership numbers and card numbers (`卡號`) are never stored or exported. E-invoice numbers and shop tax IDs read from a QR code are kept with their receipt, to spot the same invoice twice and to name the shop, and so are in backups; settlement exports leave them out.
- v1 handles Costco Taiwan receipts with no customer handwriting. The clerk's red check line, which is usually present, must be tolerated. Other stores use manual entry.

### Changes from v1

| v1 | v2 |
|---|---|
| AI extraction, optional gateway, Sign in with ChatGPT | Removed. On-device OCR (Tesseract via WASM) plus a Costco-specific parser |
| Handwritten annotation grammar (`J x 1/3`, `ALL`, …) | Removed. All assignment is done in the UI after the receipt is digitised |
| Participants per receipt | Saved people directory and presets (saved member lists). Members can be added or removed per session |
| One receipt, one photo | Session = 1..n receipts. A photo may hold several receipts; a receipt may span several photos. One combined settlement |

### Confirmed decisions (owner, 2026-12-04)

1. **H (household) is an ordinary party.** It owes, pays and settles in transfers like a person.
2. **The default member is optional.** It is meant for two-person splits where only one side gets marked. Unassigned lines go to the default member if one is set; otherwise settlement is blocked until every line is assigned.
3. **Draft photos stay on the device.** They are kept in IndexedDB until the session is reviewed or 7 days have passed.
4. **The owner will supply more photos** to keep improving recognition. The red clerk line is the normal case.
5. **A session can contain several receipts**, e.g. main checkout plus food court plus pharmacy, settled together.

## 2. OCR feasibility and benchmark (done)

`costco-ocr/` is a working Bun/TypeScript prototype with a ground-truth benchmark (`bun bench/run.ts`). The sample set is 8 photos holding 9 receipts and 91 lines: main, food court and pharmacy, one photo with two receipts side by side, red clerk lines, a blue stamp, and crumpled paper. The photos are 1501×2000 and still carry the earlier handwritten initials.

**Results** (default settings: saturation ink filter, receipt localisation):

| Measure | Result |
|---|---|
| Lines found | 84/91 |
| Amounts correct | 79/91 |
| Totals read correctly | 7/9 |
| Receipts fully reconciled | 5/9 |
| Receipts detected in the 2-receipt photo | 2/2 |
| Product-name character error rate | about 29% |

- **Every receipt that failed to reconcile** has handwriting written in or between the price columns (e.g. `599 RHJ 599`) or is badly crumpled.
- **Every receipt without handwriting in the price columns reconciled exactly.** That includes the red-line receipts, the pharmacy receipt, both food court receipts and the 2-receipt photo.
- **Names** are the weakest part. That is why they are learned by SKU (§6.4).

**What made the difference:**

- **Receipt localisation.** A fast low-resolution layout pass finds each receipt's header. The postcode line (`台北市 內湖區 114`), the address line, and FOOD COURT / PHARMACY all serve as anchors. Each receipt is then cropped and read on its own. This separates receipts that share a photo, and drops part-receipts and background at the edges.
- **Saturation ink filter.** Light coloured pixels (the red clerk line, blue pen, stamps) become white. Dark pixels where the red line crosses black print are kept, so digits survive.
- **The total is voted from independent readings:**
  - the total box, read twice (normal, then inverted digits only);
  - payment minus change (`聯名卡` − `找零`; card payments have no change);
  - the digits under the barcode (`YYYYMMDD hhmm ss <total:9> <6>`);
  - unlabeled footer amounts.

  The inverted box alone is unreliable: it was often read as only its last digits (`941` for 4,941). When the readings tie, the one equal to the line sum wins. Disagreement is always reported.
- **Cross-checks:** coupon count (`折價券數量 = N`) and food-court item count (`商品數總計: N`).
- **Parser fixes for OCR variants:**
  - 3-digit coupon SKUs (`354`, `444`) and SKU suffix letters (`157405 K`).
  - Margin noise glued to SKUs (`還還777000`).
  - `T` misread as `1`; amounts cut on the left (`19` for 419).
  - `回饋金` coupon names no longer mistaken for the `***COUPON` marker.
  - `卡號` and `折價券數量` no longer read as payments.
  - Dates in `MM/DD/YYYY` (Costco TW format).

**Still weak:**

- **Dates: 2/8.** The date is printed white on black, and the digits under the barcode are often not read. The receipt date is a convenience field, so the user confirms or edits it.
- **Very crumpled receipts.**
- **Engine-level confidence.** The plan treats it as advisory only; cross-checks decide what needs review.

**Size and speed:**

- Language data is 4.6 MB gzipped (`chi_tra` + `eng`, `best_int`).
- About 5.5 s per photo on a Mac (Bun), including the layout pass and second reads (43 s for the 8 sample photos). Phone speed is still to be measured (budget in §6.2).

**Tests:** 31 unit and regression tests pass, and strict TypeScript typechecks clean.

**Engines considered:**

- **Tesseract.js (chosen).** Small, offline, and the same engine in Node and the browser.
- **PaddleOCR via ONNX Runtime Web.** Better Chinese, but about 25 MB with its runtime.

The OCR engine sits behind an interface. PaddleOCR is the upgrade path if names, or receipts with clerk marks, stay too weak on more photos. The benchmark decides; the new photos go into `bench/truth.ts`.

## 3. Stack and layout

React + TypeScript (strict), Vite, Bun, Tailwind CSS, small accessible primitives (Radix/shadcn only where needed), Zustand for editor state, Dexie/IndexedDB, Zod for stored data and backup validation, vite-plugin-pwa (Workbox), tesseract.js in a Web Worker, Vitest (reusing the prototype tests), Playwright.

```text
src/
  app/            routing (HashRouter), shell, i18n, update and offline banners
  features/
    people/       directory, presets
    session/      session list, members, receipts in the session
    capture/      camera/gallery, photo list, detected-receipt outlines, reorder, retake
    ocr/          worker client, progress, cancel
    review/       line editor, crop preview, reconciliation banner per receipt
    assign/       per-line chips, bulk assign
    settle/       payments per receipt, balances, transfers, share/export
    history/      list, reopen, duplicate, delete
    settings/     backup/restore, storage, language
  core/           pure: money, rational, allocation, settlement, session derivation
  ocr/            pure: costco-tw parser, merge, grouping, total voting (from the prototype)
  ocr-browser/    canvas preprocessing, localisation, tesseract worker adapter
  storage/        Dexie schema, repositories, migrations
  schemas/        Zod: stored entities, backup format
  locales/        zh-TW, en
public/tessdata/  chi_tra/eng .traineddata.gz, tesseract core wasm (self-hosted)
tests/            unit, fixtures (synthetic and sanitised OCR text only), e2e
bench/            ground truth (no identifiers) + benchmark runner; photos stay local, gitignored
```

## 4. Data model

```ts
type Money = number; // safe integer, minor units (TWD: 100 = NT$1). BigInt for products/ratios.

type Person = {
  id: string; name: string;
  initials: string;          // unique, case-insensitive, among non-archived people
  color: string;
  archived: boolean;         // archive instead of deleting if any session references the person
};
// "H" (household) is an ordinary Person. It owes, pays and settles like anyone else.

type Preset = { id: string; name: string; memberIds: string[]; defaultMemberId: string | null; defaultPayerId: string | null };

type Session = {                       // one outing; the unit of settlement
  id: string; schemaVersion: 1; createdAt: string; updatedAt: string;
  name: string; date: string | null;   // date defaults to the first receipt's date
  status: 'draft' | 'reviewed' | 'settled';
  members: { personId: string; name: string; initials: string }[]; // snapshot
  defaultMemberId: string | null;      // optional
  receipts: Receipt[];
};

type Receipt = {
  id: string;
  section: 'main' | 'food_court' | 'pharmacy' | 'manual';
  merchant: string; date: string | null; currency: 'TWD';
  lines: ReceiptLine[];
  adjustments: Adjustment[];           // explicit, named, user-created; never automatic
  payments: { memberId: string; amount: Money }[]; // usually one payer = the receipt total
  printedTotal: Money | null;
  totalEvidence: { source: 'printed_total' | 'tender_minus_change' | 'barcode' | 'unlabeled' | 'manual'; value: Money }[];
  checks: { name: 'coupon_count' | 'item_count'; printed: number; found: number }[];
  evidence: OcrEvidence | null;        // raw parser output, kept separately from user edits
  photos: { photoId: string; region: BBox }[]; // where this receipt sits in which photos
};

type ReceiptLine = {
  id: string;
  kind: 'item' | 'coupon' | 'void' | 'discount';   // 'discount' = manual entries only
  description: string; sku: string | null;
  quantity: number | null; unitPrice: Money | null;
  amount: Money | null;               // signed, as printed (credits negative); null = unknown, blocks finalising
  appliesTo: string | null;           // coupon/void → item line id (user-confirmable)
  assignment: Assignment | null;      // item lines (and unlinked credits)
  review: { flagged: boolean; issues: string[]; confirmed: boolean; alternatives: Money[] };
  source: { photoIndex: number; bbox: BBox | null } | null;
};

type Assignment = { allocation: Allocation; origin: 'manual' | 'default' };
type Allocation =
  | { kind: 'sole'; memberId: string }
  | { kind: 'equal'; memberIds: string[] }
  | { kind: 'shares'; shares: { memberId: string; weight: number }[] } // positive integers; 1/3 → 1:2, 50% → 1:1
  | { kind: 'fixed'; fixed: { memberId: string; amount: Money }[]; remainder: Exclude<Allocation, { kind: 'fixed' }> };
```

Rules:

- **Net is derived, never stored.** An item's net is its amount plus the amounts of the credits linked to it. An item with a linked full void nets to 0 and drops out.
- **Default member.** `origin: 'default'` marks lines the user never touched. Changing the default member re-derives those lines and keeps manual choices. With no default member, unassigned lines block settlement and are listed.
- **Fixed amounts** must be ≥ 0, and their sum must be ≤ the item's net. The remainder rule must name at least one member. Lines with a negative net can only take `sole`, `equal` or `shares`.
- **Removing a session member** is blocked while any line or payment references them. The UI offers to reassign those first.
- **Evidence and edits are kept apart**, so "reset line to OCR reading" is possible.

## 5. Calculation engine (pure, `core/`)

`deriveNets`, `allocateLine`, `computeOwed`, `reconcileReceipt`, `roundToQuantum`, `computeBalances`, `settle`.

- **Per receipt:**
  - Reconcile Σ net + Σ adjustments against `printedTotal`. A mismatch shows the signed difference.
  - A receipt cannot be marked reviewed while it has a mismatch, an unknown amount, or an unconfirmed flag. With no total readable, its status is "unverified".
- **Per session:**
  - Each member's share of each line is kept as an exact fraction, and the fractions are summed across all receipts.
  - Rounding happens once, at the end, to NT$1, using largest remainder constrained to the session total. Ties go to the larger fractional part, then to stable member order.
  - The exact ledger is kept; display rounding is labelled.
- **Payments.** Each receipt is paid by one or more members; the default is one payer for the receipt's total. `balance = Σ paid − Σ owed` over the session. Debtors are matched to creditors in a fixed, repeatable order. The app does not claim the result is the minimum number of transfers.
- **Invariants checked before showing a settlement:**
  - Σ owed = Σ net of all receipts.
  - Σ payments = Σ receipt totals.
  - Every transfer is > 0.
  - After all transfers, every balance is 0.
- **Breakdown.** Each person's owed amount is shown per receipt and per line, so the session settlement can be audited.

## 6. OCR pipeline (`ocr/` pure + `ocr-browser/`)

### 6.1 Capture

- Two inputs: `<input type="file" accept="image/*" capture="environment">` for the camera, and a second one without `capture` for the gallery.
- **Photos per session.** Photos are numbered in order. After scanning, each detected receipt is outlined on its photo and listed. The user can reorder photos, retake or delete them, move a detected region to another receipt, merge two receipts or split one.
- **Grouping rule:**
  - A region showing a store header starts a new receipt.
  - A region with no header continues the previous receipt, since long receipts are taken top to bottom.
  - A region after one that showed the total starts a new receipt.
- **On-screen guidance:**
  - Lay receipts flat, in even light.
  - Side-by-side receipts in one photo are fine.
  - For long receipts, overlap each photo with the previous one by 2–3 lines.
- **HEIC.** iOS normally converts HEIC to JPEG for file inputs. If a file cannot be decoded, ask the user to retake it or export it as JPEG.
- **Photo storage.** Draft photos are kept in IndexedDB and deleted on review or after 7 days, with a setting to keep them longer. Exports never include photos.

### 6.2 Preprocess, localise, recognise (Web Worker)

1. **Preprocess.** Decode with `createImageBitmap`, respecting EXIF orientation. Apply the saturation ink filter: light coloured pixels become white and dark ones are kept. Scale the width to about 2400 px, capped for memory. Convert to grayscale, stretch contrast and sharpen, all on an `OffscreenCanvas` with a regular-canvas fallback. Re-encoding drops metadata.
2. **Localise.** Run Tesseract's automatic layout pass at 1200 px width. Find header anchors (postcode line, address line, FOOD COURT / PHARMACY) and estimate each receipt's column. Split side-by-side receipts at the midpoint. With no anchor, use the whole photo.
3. **Recognise.** Read each region as a single text block (`chi_tra+eng`, LSTM only, interword spaces preserved). The result is lines with confidence and bounding boxes, used for crop previews.
4. **Second reads.**
   - The total box is always read again, inverted and digits only.
   - The inverted date is read again when the first pass misses it, in two attempts: the detected black box, then the share of the line the date occupies.
5. **Assets.** Language data and the core WASM come from the app's own origin and are precached at install, so the first scan works offline.
6. **Progress and cancel.** Show per-photo progress. Cancel terminates the worker. A failure keeps the photos and offers retry or manual entry. A fresh worker is used per session.
7. **Speed budget:** ≤ 15 s per photo on a recent iPhone in Safari. Measure first in Phase 3. If it is too slow:
   - drop the layout pass when the user marks the photo as single-receipt;
   - lower the target width;
   - skip second reads once the total already agrees across two readings.

### 6.3 Parse, merge, reconcile (pure; prototype logic, see `costco-ocr/README.md`)

- **Two readings per number.** Every amount is read in both the unit-price and amount columns. Disagreement means the line is flagged and the other reading is offered as an alternative. A reading that is the tail of quantity × unit price is treated as cut off.
- **Coupons and voids.** `***COUPON` and `取消` set the next entry's kind. Any other printed credit is a coupon. Coupons link to the item by `COUPON FOR #sku` / `#sku`, otherwise to the item directly above. Costco prints them there, so that link needs no review; any other guess does.
- **Several photos of one receipt** are joined where their entries overlap. Ambiguous joins (repeated items) are settled only by a unique match with the total, and are reported.
- **Totals.** The total is voted (§2). Alternative readings are applied only when exactly one combination matches a strong total reading, and those lines stay flagged until confirmed. An unknown amount is never filled in; the app may only hint at the value the total implies.
- **Checks.** Coupon count and item count are shown as checks.
- **Privacy.** Header and footer text is never kept. The date line, card number, GUI number and barcode digits are reduced to the date and total. Runs of 9+ digits are masked.

### 6.4 SKU memory

- **Names.** When the user corrects a description, the app saves `sku → name` locally. Future scans fill names in from it, marked "from memory". Users can view, edit, export and clear the list.
- **Benchmark.** Corrected names also improve the benchmark: the owner's new photos and their confirmed lines can be exported as sanitised ground truth for `bench/`.
- **Optional assignment hint.** "Last assigned to" per SKU can appear as a suggestion chip, never applied without a tap.

## 7. UX flow (320–430 px first, ≥44 px targets, no horizontal scroll, safe areas)

1. **Home.** New session, history, people, settings. Shows a reminder to make a backup.
2. **People.**
   - Directory with add, edit and archive. Initials must be unique, ignoring case. Seed suggestions are R, J, C and H (household); they can be edited, and the app has no special logic for any of them.
   - Presets: a name, members, and an optional default member and default payer.
3. **New session.** Pick a preset or people, and add or remove members for this session. Optionally set a default member (handy for two-person splits).
4. **Capture.** Take or choose photos, then Scan. Detected receipts are outlined; the user fixes grouping if needed. "Add receipt manually" is always available.
5. **Review, per receipt:**
   - **Header.** Shows the section and date, and the reconciliation banner: computed vs printed total, which readings agree, the difference, and the check results.
   - **Flagged lines first.** Each shows a crop of its line from the photo, with alternative readings as one-tap choices and a confirm button.
   - **Editing.** Lines can be edited, added, deleted and reordered, and coupons relinked.
   - **Gate.** "Mark reviewed" is blocked while any amount is unknown, the totals mismatch, or a flag is unconfirmed.
6. **Assign.** Lines from all receipts appear in one list, grouped by receipt.
   - **Per line.** Member chips: one tap for sole, more taps for an equal split. A "more" sheet offers shares, percent or fraction (stored as shares), and fixed amount plus remainder.
   - **Bulk.** Multi-select lines, then assign. Filters: unassigned, by person, by receipt.
   - **Display.** Everything recalculates instantly.
7. **Settle.**
   - Payer per receipt, pre-filled with the preset's default payer only after the user confirms it.
   - Shows each person's owed, paid and balance for the session, the per-receipt breakdown, and the transfers.
   - Output: copy text, Web Share (when available), CSV (cells that could be read as formulas are escaped) and JSON.
8. **History and backup.**
   - Autosave drafts; reopen, duplicate, and delete with confirmation.
   - Versioned JSON backup of people, presets, sessions and SKU names. No photos.
   - Restore by merge or replace, after validation and a preview.

## 8. Persistence and offline

- **Dexie tables:** `people`, `presets`, `sessions` (receipts embedded), `skuNames`, `draftPhotos`, `settings`.
- **Safety:** schema versions with tested migrations; transactions for save and restore; quota errors handled. Existing data is never cleared on a failed migration or restore.
- **Persistent storage.** Call `navigator.storage.persist()`, which is best effort. Warn that data lives only in this browser on this device; the app does no sync.
- **Service worker.** Precaches the app shell, fonts, tessdata and the WASM core.
  - **Updates:** a prompt that never reloads over an unsaved draft.
  - **Offline:** an offline indicator, which is informational only.
  - **iOS:** install instructions.
- **First load needs a connection.** Test on a real iPhone in Safari and as an installed (standalone) app.

## 9. GitHub Pages and CI

- **Build settings:**
  - Vite `base` is `/receipt-splitter/`, configurable to `/` for a custom domain.
  - HashRouter, with no root-absolute asset paths.
  - The manifest's `start_url`/`scope` and the tessdata URLs resolve under that base.
  - Icons: 192 px, 512 px and `apple-touch-icon`.
- **CI (GitHub Actions):**
  - Steps: frozen `bun install`, lint, typecheck, unit tests, build, then Playwright.
  - Deploy only from `main` or a manual run, after the checks pass, with least privilege (`pages: write`, `id-token: write`) and concurrency protection. Actions are pinned by SHA, and the Bun version is pinned.
  - A bundle check fails the build on any external URL other than the app's own origin.
- **Repo hygiene.**
  - Commit `bun.lock`.
  - Keep raw receipt photos and the OCR cache out of the repo (`.gitignore`). Fixtures and ground truth are synthetic or sanitised (no membership, card or GUI numbers).
  - The benchmark runs locally against the owner's photos and does not run in CI.

## 10. Tests

- **OCR parser (prototype, 31 tests):**
  - Number variants; clean main, food court and pharmacy fixtures; real noisy OCR text.
  - Several photos per receipt, several receipts per session.
  - Footer fields: total voting, card number not a payment, coupon and item counts, barcode digits, `MM/DD/YYYY`.
  - Coupon marker vs description; 3-digit SKUs; glued margin noise; masking.
- **OCR benchmark.** `bun bench/run.ts` against `bench/truth.ts`. Track lines, amounts, SKUs, kinds, name error rate, totals, reconciled receipts and dates. Re-run on every parser or preprocessing change; add each new photo set.
- **Core:**
  - Property-style tests (fast-check) on the §5 invariants.
  - Exact-fraction rounding, including the double-rounding counterexample.
  - Fixed + remainder, shares, rejected fixed amounts.
  - Negative-net lines; 3+ people; multiple payers; H as a payer.
  - A multi-receipt session total.
- **Settlement regressions:**
  - **Costco sample** (assignments entered in the UI). Assign J: 可樂, HURLEY (net 479), 優格, both oatmeals, 豆奶, 雞胸肉 (net 289), 藍莓, and 黑麥酸麵包 as shares J1:R2. R is the default member.
    - Expected: total 16,325; J 2,881.67 and R 13,443.33 exactly. Rounded: J 2,882 and R 13,443.
    - If R paid, J → R 2,882. If J paid, R → J 13,443.
  - **Multi-receipt session:** main + food court with R, J, C and H, different payers per receipt, H as its own party. Check that rounding happens once across the session.
- **E2E (Playwright):**
  - Create a session, scan fixture photos (including a 2-receipt photo), fix grouping, review, assign, settle, save, reload, export and import.
  - Offline after the first load, including OCR.
  - No requests beyond the app's origin.
  - Malformed backup leaves existing data intact.
- **Real device.** Run on an iPhone (Safari and standalone) and record OCR time and benchmark-style accuracy on fresh receipts.

## 11. Phases

**Phase 0: OCR feasibility and benchmark.** Done (`costco-ocr/`).

**Phase 1: Core and repo**
- [ ] Scaffold the Vite PWA repo and CI basics. Move `ocr/` pure modules, tests, fixtures and the benchmark in.
- [ ] `core/` money, fraction, allocation, session settlement, with invariant tests and both settlement regressions.

**Phase 2: Manual app**
- [ ] People, presets, sessions with several receipts, manual receipt editor, assign, settle, history, backup/restore, i18n.
- [ ] Dexie persistence and migrations. Playwright for the manual flow.

**Phase 3: On-device OCR**
- [ ] First: tesseract.js worker on an iPhone with self-hosted tessdata. Measure the layout pass and recognition time against the §6.2 budget.
- [ ] Port preprocessing (ink filter), localisation and second reads to canvas/worker. Check the browser output matches the Node benchmark on the same photos.
- [ ] Capture UI: several photos, detected-receipt outlines, grouping fixes.
- [ ] Review screen: crop previews, alternative readings, total evidence, checks, reconciliation gate.
- [ ] SKU name memory.

**Phase 4: PWA and deploy**
- [ ] Precache including OCR assets, update flow, iOS install help, offline E2E, Pages workflow, bundle URL check.
- [ ] Real-device test report.

**Ongoing: recognition improvements**
- [ ] Add each new photo set to `bench/truth.ts`. Prioritise by benchmark impact: dates, crumpled paper, names.
- [ ] Decide on PaddleOCR if Tesseract plateaus below an agreed bar, e.g. ≥ 95% amounts and ≥ 90% of clean receipts reconciled.

**Definition of done.**
- All features work on a phone with no server and no account, and offline after the first load.
- Tests, typecheck, lint, build and E2E all pass, and the benchmark has been re-run on the latest photo set.
- A real-device report gives OCR speed and accuracy.
- No external requests. No photos or identifiers in storage exports or the repo.
- The README covers development, build, Pages setup, OCR asset updates and the benchmark.
- The delivery report lists what was implemented, the actual results, assumptions and open items, without overstating anything untested.

## 12. Non-goals (v1)

Other stores' layouts, customer handwriting on receipts, AI or cloud anything, accounts, sync or shared live ledgers, payment processing, cross-currency, a native app, and expense categories.

The code stays modular so a new store parser can be added later: one parser module plus fixtures per store.

## 13. Remaining assumptions

1. **Each receipt has a payer** (default: one person pays that receipt's total). A session settles across all its receipts together.
2. **The date is a convenience field** prefilled from OCR when it can be read, otherwise from the photo date or today, and always editable. It is not a review gate.
