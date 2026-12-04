// Renders a synthetic Costco-style receipt (no real data) for the OCR E2E test.
// Output: e2e/fixtures/synthetic-receipt.jpg. Re-run only when changing the layout.
import sharp from 'sharp';

const L = 30; // line height
// Fixed-width columns like the real printer: SKU, qty, unit price, amount.
const num = (sku: string, qty: string, unit: string, amount: string) => `${sku.padEnd(9)}${qty.padEnd(5)}${unit.padStart(7)}${amount.padStart(10)}`;
const lines: { text: string; indent?: number; inverted?: boolean; size?: number; center?: boolean }[] = [
  { text: 'COSTCO', center: true, size: 40 },
  { text: 'WHOLESALE', center: true, size: 22 },
  { text: '內湖店 #872', center: true },
  { text: '台北市 內湖區 114', center: true },
  { text: '舊宗路1段268號、民善街255號', center: true },
  { text: 'SALE', center: true },
  { text: '金星會員 00000000000' },
  { text: '台灣松阪豬肉', indent: 4 },
  { text: num('47530', '1x', '1,211', '1,211') },
  { text: 'DON SIMON柳橙汁', indent: 4 },
  { text: num('157405', '1x', '447', '447 T') },
  { text: '迷你貝比貝爾乾酪', indent: 4 },
  { text: num('68677', '1x', '499', '499 T') },
  { text: '***COUPON' },
  { text: '笑牛迷你乾酪', indent: 4 },
  { text: num('100310', '1x', '100', '100-T') },
  { text: '超能量電池AAA20', indent: 4 },
  { text: num('1022330', '1x', '319', '319 T') },
  { text: '***COUPON' },
  { text: 'COUPON FOR #1022330', indent: 4 },
  { text: num('444', '1x', '80', '80-T') },
  { text: '(T=含稅)'.padStart(38) },
  { text: '總金額 (T)', indent: 4, inverted: true },
  { text: `${'聯名卡'.padEnd(22)}${'2,296'.padStart(9)}`, indent: 6 },
  { text: `${'找零'.padEnd(23)}${'0'.padStart(9)}`, indent: 6 },
  { text: '' },
  { text: '折價券數量 = 2' },
  { text: '10/07/2026 21:20 872 8 846 1022' },
];
const W = 560, H = lines.length * L + 80, CH = 13.2; // monospace advance at 22px
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
let body = '';
lines.forEach((l, i) => {
  const y = 50 + i * L, size = l.size ?? 22;
  const font = `font-family="Courier New, Courier, PingFang TC, Noto Sans Mono CJK TC, monospace" font-weight="bold" font-size="${size}"`;
  if (l.center) body += `<text x="${W / 2}" y="${y}" text-anchor="middle" ${font}>${esc(l.text)}</text>`;
  else body += `<text x="${24 + (l.indent ?? 0) * CH}" y="${y}" ${font} xml:space="preserve">${esc(l.text)}</text>`;
  if (l.inverted) {
    body += `<rect x="${W - 190}" y="${y - 22}" width="166" height="28" fill="black"/>`;
    body += `<text x="${W - 32}" y="${y}" text-anchor="end" ${font} fill="white">2,296</text>`;
  }
});
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#fbfaf6"/>${body}<line x1="330" y1="210" x2="345" y2="${H - 110}" stroke="#e0383e" stroke-width="3"/></svg>`;
await sharp(Buffer.from(svg), { density: 144 }).flatten({ background: '#fbfaf6' }).jpeg({ quality: 90 }).toFile(new URL('../e2e/fixtures/synthetic-receipt.jpg', import.meta.url).pathname);
console.log('written e2e/fixtures/synthetic-receipt.jpg');
