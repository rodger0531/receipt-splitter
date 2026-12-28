# OnlyFunds

A local-first PWA for splitting Costco Taiwan receipts. You photograph the receipts from one outing (main checkout, food court and pharmacy). The phone reads them with on-device OCR, you assign lines to people with taps, and you get one settlement for the whole session.

- **No account, no server, no AI.** Photos never leave the device, and nothing is tracked.
- **Offline.** After the first load, everything works offline, OCR included.
- **Language.** The UI is Traditional Chinese by default, with English available in Settings.

## Features

- **First trip.** An empty app starts on Home: type the names (initials and colours are picked from them), then photograph the receipt. A new phone can restore a backup from there.
- **People and presets.** People can be added by name wherever they are needed (Home, a new session, a trip's details). A saved directory of people: unique initials, colours, and H (household) as an ordinary party. Presets are saved member lists with an optional default member and payer.
- **Splash.** OnlyFunds on a receipt, "沒有情色，只有金額。 No nudity. Just numbers.", when the site is opened, once per browser session: a rubber stamp lands (a different one each visit: 先欠著 IOU, 老闆請客 ON THE HOUSE, 免找了 KEEP THE CHANGE…), then the whole screen burns open and Home shows through the holes. A tap or any key skips it with a quicker burn, from where it was tapped; with reduced motion it just fades.
- **Breadcrumbs.** Every page but Home shows where it is above its title (首頁 › Costco 12/6 ›), each level a link; a return sits under its trip. Long names are shortened, more than two levels fold into "…", and once the title scrolls away the bar keeps the back button and the title.
- **Sessions.** Every page of a session shows its four steps (scan, check, assign, settle), each a link, and one main button that names the next one: a receipt with something to check comes before assigning, and with a default member Assign still comes before Settle until someone picks a line. A scan from Home starts with the people and (to confirm) the payer of the last session made. Home lists unpaid sessions first and folds older ones away. A session holds 1..n receipts, each with its own payer, and gives one combined settlement. Members can be added or removed per session. An optional default member covers two-person splits where only one side is marked.
- **Scan:**
  - Use the camera or the gallery; several photos per session.
  - Who paid is asked as soon as the receipts are in: once for all of them, or for each.
  - A single photo may hold several receipts side by side.
  - A long receipt can be split over overlapping photos.
  - Receipt text is read by PaddleOCR (PP-OCRv6 small), which reads Traditional Chinese names well and sees past handwritten initials and ticks. Tesseract finds the receipts in the photo and reads the barcode digits.
  - The clerk's red line is filtered out, and shadows and folds are evened out.
  - Until PaddleOCR is downloaded (or if it cannot load), Tesseract reads everything: handwriting is then removed for a second read, and each line keeps whichever read's numbers agree.
  - The digits under the barcode give a second, plain-print reading of the date and total.
  - Photos are re-encoded on the device, which drops EXIF/GPS metadata.
  - E-invoice QR codes (電子發票證明聯), when a photo has them, are read with zxing-cpp (zxing-wasm). On a Costco receipt they are one more check on the total and date. A photo of another shop's invoice, with no Costco receipt in it, becomes a receipt built from the codes: the merchant is shown by its tax ID until renamed, and a flagged line covers any items the codes leave out. Most invoices go to a mobile carrier or the member account instead, so this is a secondary path.
- **Review:**
  - Lines show the slice of the photo they were read from.
  - Flagged lines come first, with one-tap alternative readings.
  - Coupons and voids link to the item they reduce.
  - The total is checked against independent readings: the total box, payment minus change, and the barcode digits.
  - Coupon and item counts are checked against the printed counts.
  - A receipt cannot be marked reviewed while there is a mismatch or an unknown amount.
  - By hand: name, amount, Enter, and the next. With only the receipt total typed, one tap adds the whole bill (or whatever is missing) as one line; nothing is ever balanced without that tap.
- **Assign:**
  - Tap members to split a line (sole, or equal between the tapped members), or tap *Everyone*. Each line says who pays what (an equal split's amount each, a custom split's amount per person).
  - Or assign by person: pick someone, then tap all of their lines.
  - Custom splits: shares (1 : 2), percent, or fixed amounts plus an equal split of the rest.
  - Give everything left to one person or to everyone equally, or bulk-assign several lines at once; either can be undone.
  - Filter by unassigned lines or by person.
  - Suggested splits: an item split on an earlier trip (matched by product number, or by name without one) shows that split under its name, with its people's chips dashed. Accept one with a tap or all at once. Nothing counts until accepted.
- **Settle:**
  - Exact fractions are kept throughout, and rounding to whole NT$ happens once across the session.
  - Shows the transfers first, each with a tick to mark it paid, then each person's owed, paid and balance.
  - Output: copy, Web Share, CSV (spreadsheet-safe) and JSON.
- **Returns.** From a session's menu, tick the returned lines (the refund can be edited for a partial return) and who got the money back. The return is a small session of its own, split like the original lines, so the original trip and its paid transfers stay as they are. The two link to each other, and Assign marks returned lines.
- **Insights.** Spending per month: the total against last month, the last six months, each person's share, and where it was spent (Costco sections and other shops). Only settled sessions count, and returns count against their own month. Items whose price changed since the trip before are listed, each with its full price history.
- **Quick expense.** One amount, who paid and who shares it, filled in as last time, straight to its settlement.
- **Price history.** Each reviewed item's unit price is kept (sharing a settlement, or marking it paid, counts its receipts as reviewed) by product number (or name), in its own table that outlives deleted sessions and goes into backups. Review marks an item whose price differs from last time.
- **History and backup.**
  - Sessions autosave, and can be duplicated or deleted.
  - Versioned JSON backup and restore (merge or replace) with validation and a preview. Backups never include photos; they do include e-invoice numbers and shop tax IDs. A merge keeps the newer copy of a session, and only adds people, presets and rules that are missing.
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
bunx playwright install chromium webkit && bun run e2e   # E2E against the production build (Android Chrome and iPhone Safari engines)
bun run check-bundle   # no unexpected external hosts or secret-like strings in dist/
```

`bun run dev` adds four **Demo** sessions to the home screen on the first visit in each browser profile and local origin. Open one to try equal-split pie chips, custom shares and split payments, multiple receipts with a coupon and void, or OCR review with amounts to correct. Demo sessions are editable, and reloads preserve edits and deletions. Development also adds three sample people if the directory is empty.

`scripts/copy-ocr-assets.ts` (run before `dev` and `build`) fills `public/ocr/`, which is generated and gitignored. Everything there is served from the app's own origin; no CDN is used.

- **Tesseract** (`tesseract.js` core, `@tesseract.js-data/chi_tra` and `eng`, `best_int`) comes from npm. It is precached by the service worker, about 9 MB.
- **PaddleOCR** is the PP-OCRv6 small model (Apache-2.0) from PaddlePaddle's Hugging Face repositories, run by `paddleocr` on ONNX Runtime Web (WASM). `scripts/paddle-models.ts` downloads it at build time, pinned to a commit and checked by SHA-256, into `node_modules/.cache`. With the runtime it is about 44 MB, so it is not precached: the app fetches it into Cache Storage in the background after start. A scan started during that download waits for it (the files are fetched once). Until the files are cached, scans while offline use Tesseract alone; with Data Saver on, nothing is downloaded and scans use Tesseract unless PaddleOCR is already cached. File names carry a content hash or version, and older copies are deleted.
- **Threads.** ONNX Runtime runs on several threads only on a cross-origin-isolated page. GitHub Pages cannot send the COOP/COEP headers, so the service worker (`src/sw.ts`) adds them. The first visit is therefore single-threaded (about 3× slower); from the next load on, PaddleOCR uses up to 4 threads.

## Deploying to GitHub Pages

1. Push the repository to GitHub as `receipt-splitter`, or set `BASE_PATH` (see `.env.example`).
2. In **Settings → Pages**, set **Source** to **GitHub Actions**.
3. Push to `main`, or run the workflow manually. `.github/workflows/ci.yml` runs lint, typecheck, unit tests, the build, the bundle check and the E2E tests, then deploys `dist/`.

The workflow runs with least privilege: `contents: read`, plus `pages: write` and `id-token: write` only in the deploy job. Its actions are pinned by commit SHA, and Bun is pinned to 1.5.0.

For a custom domain, build with `BASE_PATH=/`.

## Architecture

```text
src/
  core/         pure: money (integer minor units), exact fractions, allocation, settlement, export
  ocr/          pure: pixel ops, Costco TW parser, multi-photo merge, total voting, scan pipeline
  ocr-browser/  OCR engine (PaddleOCR worker + tesseract.js workers), asset caching, photo decoding/re-encoding
  sw.ts         service worker: precache, runtime caches, cross-origin isolation headers
  storage/      Dexie (IndexedDB) schema, repositories (each session with an overview for lists), Zod schemas, backup/restore
  features/     pages: home, people, session, capture, review, assign, settle, settings
  app/          hash router, i18n, shell (offline + update banners)
  locales/      zh-TW, en
bench/          OCR benchmark against hand-transcribed ground truth (Node engine, same models)
e2e/            Playwright tests + a synthetic receipt image (no real data)
```

- **One pipeline for app and benchmark.** `src/ocr/pipeline.ts` is engine-agnostic: the app passes browser engines (PaddleOCR and tesseract.js in workers) and the benchmark Node ones with the same models. Both use the same pixel code (`src/ocr/image.ts`), so benchmark numbers describe the app's own behaviour.
- **Money** is never parsed with floating point. Amounts are integer minor units (TWD: 100 = NT$1), and splits are exact BigInt fractions until the single final rounding.

## OCR benchmark

```bash
# put photos in bench/samples/ (gitignored: real receipts contain personal data)
# and their transcriptions in bench/truth.ts
bun run bench                 # cached OCR, fast re-scoring after parser changes
bun run bench -- --no-cache --verbose
bun run bench -- --engine tesseract   # Tesseract alone (the app's fallback)
bun bench/scan.ts photo.jpg   # print what the scanner reads from any photo
```

On the 8 sample photos (9 receipts, 91 lines, most with handwritten initials beside the prices):

| Engine | Lines found | Amounts | Item numbers | Name errors (characters) | Lines flagged | Totals reconciled | Dates |
|---|---|---|---|---|---|---|---|
| PaddleOCR + Tesseract (app) | 91/91 | 91/91 | 91/91 | 3% | 1 | 9/9 | 7/8 |
| Tesseract alone (fallback) | 90/91 | 88/91 | 86/91 | 19% | 7 | 7/9 | 6/8 |

On a desktop Chromium, a photo takes about 10 s with 4 threads and about 27 s on one thread. Phones are slower.

## Status and limits

- **Tested:**
  - Unit and property tests for the engine, parser, storage and UI logic.
  - E2E in Chromium (Pixel 7) and WebKit (iPhone 15, Safari's engine): manual flow, on-device OCR scan (PaddleOCR), cross-origin isolation from the service worker, offline after the first load (PaddleOCR included), and backup round trip, with a guard against any external request.
- **Not yet tested on a real iPhone** (Safari or the installed app), including OCR speed and memory. PaddleOCR and Tesseract together use more memory than Tesseract alone. If PaddleOCR fails to load or read, the scan falls back to Tesseract, but iOS may instead close a tab that runs out of memory. Phones that report 1 GB of memory or less (Chrome's `deviceMemory`) skip PaddleOCR unless it is downloaded from Settings; Safari does not report memory, so this does not cover iPhones. The E2E tests run in WebKit, which is not the same as a real device. Do this before relying on it.
- **Layout support.** OCR handles the Costco Taiwan layout only. Other receipts can be entered manually.
- **Dates and names.** OCR sometimes misses the date, which is printed white on black, so the date stays editable. Corrected product names are remembered by item number.
- **Storage.** Data lives only in this browser on this device. Safari may evict it, so back up regularly from Settings.
