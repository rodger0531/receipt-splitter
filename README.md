# 分帳 Receipt Splitter

A local-first PWA for splitting Costco Taiwan receipts. You photograph the receipts from one outing (main checkout, food court and pharmacy). The phone reads them with on-device OCR, you assign lines to people with taps, and you get one settlement for the whole session.

- **No account, no server, no AI.** Photos never leave the device, and nothing is tracked.
- **Offline.** After the first load, everything works offline, OCR included.
- **Language.** The UI is Traditional Chinese by default, with English available in Settings.

## Features

- **People and presets.** A saved directory of people: unique initials, colours, and H (household) as an ordinary party. Presets are saved member lists with an optional default member and payer.
- **Sessions.** A session holds 1..n receipts, each with its own payer, and gives one combined settlement. Members can be added or removed per session. An optional default member covers two-person splits where only one side is marked.
- **Scan:**
  - Use the camera or the gallery; several photos per session.
  - A single photo may hold several receipts side by side.
  - A long receipt can be split over overlapping photos.
  - The clerk's red line is filtered out, and shadows and folds are evened out.
  - Handwritten initials and ticks beside the prices are removed for a second read; each line keeps whichever read's numbers agree.
  - The digits under the barcode give a second, plain-print reading of the date and total.
  - Photos are re-encoded on the device, which drops EXIF/GPS metadata.
- **Review:**
  - Lines show the slice of the photo they were read from.
  - Flagged lines come first, with one-tap alternative readings.
  - Coupons and voids link to the item they reduce.
  - The total is checked against independent readings: the total box, payment minus change, and the barcode digits.
  - Coupon and item counts are checked against the printed counts.
  - A receipt cannot be marked reviewed while there is a mismatch or an unknown amount.
- **Assign:**
  - Tap members to split a line (sole, or equal between the tapped members), or tap *Everyone*.
  - Custom splits: shares (1 : 2), percent, or fixed amounts plus an equal split of the rest.
  - Bulk-assign several lines at once.
  - Filter by unassigned lines or by person.
- **Settle:**
  - Exact fractions are kept throughout, and rounding to whole NT$ happens once across the session.
  - Shows each person's owed, paid and balance, and the transfers.
  - Output: copy, Web Share, CSV (spreadsheet-safe) and JSON.
- **History and backup.**
  - Sessions autosave, and can be duplicated or deleted.
  - Versioned JSON backup and restore (merge or replace) with validation and a preview. Backups never include photos.
- **Item-name memory.** A corrected product name is remembered by item number and filled in on later scans.

## Development

```bash
bun install
bun run dev            # http://localhost:5173/receipt-splitter/
bun run test           # unit tests (Vitest)
bun run lint
bun run typecheck
bun run build          # also copies OCR assets into public/ocr
bun run preview        # serve the production build
bunx playwright install chromium && bun run e2e   # E2E against the production build
bun run check-bundle   # no unexpected external hosts or secret-like strings in dist/
```

The OCR engine (`tesseract.js` core) and the language data (`@tesseract.js-data/chi_tra`, `eng`, `best_int`) come from npm. `scripts/copy-ocr-assets.ts` copies them to `public/ocr/`, which is generated and gitignored. They are served from the app's own origin and precached by the service worker, about 9 MB in total. No CDN is used.

## Deploying to GitHub Pages

1. Push the repository to GitHub as `receipt-splitter`, or set `BASE_PATH` (see `.env.example`).
2. In **Settings → Pages**, set **Source** to **GitHub Actions**.
3. Push to `main`, or run the workflow manually. `.github/workflows/ci.yml` runs lint, typecheck, unit tests, the build, the bundle check and the E2E tests, then deploys `dist/`.

The workflow runs with least privilege: `contents: read`, plus `pages: write` and `id-token: write` only in the deploy job. Its actions are pinned by commit SHA, and Bun is pinned to 1.4.2.

For a custom domain, build with `BASE_PATH=/`.

## Architecture

```text
src/
  core/         pure: money (integer minor units), exact fractions, allocation, settlement, export
  ocr/          pure: pixel ops, Costco TW parser, multi-photo merge, total voting, scan pipeline
  ocr-browser/  tesseract.js web-worker engine, photo decoding/re-encoding
  storage/      Dexie (IndexedDB) schema, repositories, Zod schemas, backup/restore
  features/     pages: home, people, session, capture, review, assign, settle, settings
  app/          hash router, i18n, shell (offline + update banners)
  locales/      zh-TW, en
bench/          OCR benchmark against hand-transcribed ground truth (Node engine)
e2e/            Playwright tests + a synthetic receipt image (no real data)
```

- **One pipeline for app and benchmark.** `src/ocr/pipeline.ts` is engine-agnostic: the app passes a browser tesseract.js engine and the benchmark a Node one. Both use the same pixel code (`src/ocr/image.ts`), so benchmark numbers describe the app's own behaviour.
- **Money** is never parsed with floating point. Amounts are integer minor units (TWD: 100 = NT$1), and splits are exact BigInt fractions until the single final rounding.

## OCR benchmark

```bash
# put photos in bench/samples/ (gitignored: real receipts contain personal data)
# and their transcriptions in bench/truth.ts
bun run bench                 # cached OCR, fast re-scoring after parser changes
bun run bench -- --no-cache --verbose
bun bench/scan.ts photo.jpg   # print what the scanner reads from any photo
```

On the 8 sample photos (9 receipts, 91 lines, still carrying old handwritten initials), 84/91 lines are found. The receipts that do not reconcile are the ones with handwriting in the price columns, or badly crumpled paper. Clean receipts with the clerk's red line reconcile.

## Status and limits

- **Tested:**
  - Unit and property tests for the engine, parser, storage and UI logic.
  - E2E in Chromium (Pixel 7 emulation): manual flow, on-device OCR scan, offline after the first load, and backup round trip, with a guard against any external request.
- **Not yet tested on a real iPhone** (Safari or the installed app), including OCR speed and memory. Do this before relying on it.
- **Layout support.** OCR handles the Costco Taiwan layout only. Other receipts can be entered manually.
- **Dates and names.** OCR often misses the date, which is printed white on black, so the date stays editable. Product names come out noisy, which is why corrected names are remembered by item number.
- **Storage.** Data lives only in this browser on this device. Safari may evict it, so back up regularly from Settings.
