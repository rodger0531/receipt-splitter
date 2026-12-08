// Fails if the built app embeds an unexpected external host or anything that looks like a secret.
// Allowed hosts only appear as text in libraries (XML namespaces, error/doc links, licence notes)
// or as tesseract.js and zxing-wasm CDN defaults that the app always overrides with same-origin paths;
// the E2E network guard verifies at runtime that nothing external is requested.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ALLOWED = new Set(['www.w3.org', 'react.dev', 'github.com', 'cdn.jsdelivr.net', 'fastly.jsdelivr.net', 'json-schema.org', 'tinyurl.com', 'rolldown.rs', 'opencollective.com', 'bit.ly', 'localhost', 'tailwindcss.com', 'web.dev']);
const SECRET = [/sk-[A-Za-z0-9_-]{20,}/, /AKIA[0-9A-Z]{16}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /ghp_[A-Za-z0-9]{30,}/, /AIza[0-9A-Za-z_-]{35}/];

const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
const problems: string[] = [];
for (const f of files('dist').filter((f) => /\.(js|html|webmanifest|css|json)$/.test(f))) {
  const text = readFileSync(f, 'utf8');
  for (const m of text.matchAll(/https?:\/\/([a-zA-Z0-9.-]+)/g)) if (!ALLOWED.has(m[1]!)) problems.push(`${f}: external host ${m[1]}`);
  // dist/ocr holds vendored engine files copied verbatim from npm (embedded base64 WASM gives false positives).
  if (!f.startsWith(join('dist', 'ocr'))) for (const re of SECRET) if (re.test(text)) problems.push(`${f}: looks like a secret (${re})`);
}
if (problems.length) {
  console.error([...new Set(problems)].join('\n'));
  process.exit(1);
}
console.log('bundle check passed');
