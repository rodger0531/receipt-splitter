// PP-OCRv6 small (Apache-2.0) from PaddlePaddle's Hugging Face repositories, pinned
// to a commit and checked by SHA-256. Downloaded once into node_modules/.cache at
// build time; the app serves its own copy (no request leaves the app's origin).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PADDLE_CACHE = join(root, 'node_modules/.cache/paddle-models/PP-OCRv6_small');

const HF = 'https://huggingface.co/PaddlePaddle';
const SOURCES = {
  'det.onnx': { url: `${HF}/PP-OCRv6_small_det_onnx/resolve/28fe5895c24fd108c19eb3e8479f4ab385fbfc62/inference.onnx`, sha256: 'd73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e' },
  'rec.onnx': { url: `${HF}/PP-OCRv6_small_rec_onnx/resolve/b8f84f0b80c529de40b4fbb3544b84fa7233a513/inference.onnx`, sha256: '5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634' },
  // The recogniser's character list is in its config.
  'rec.yml': { url: `${HF}/PP-OCRv6_small_rec_onnx/resolve/b8f84f0b80c529de40b4fbb3544b84fa7233a513/inference.yml`, sha256: 'ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1' },
} as const;

export const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** Paths of det.onnx, rec.onnx and dict.txt (one character per line), downloading what is missing. */
export async function ensurePaddleModels(): Promise<{ det: string; rec: string; dict: string }> {
  mkdirSync(PADDLE_CACHE, { recursive: true });
  for (const [name, { url, sha256: want }] of Object.entries(SOURCES)) {
    const to = join(PADDLE_CACHE, name);
    if (existsSync(to) && sha256(readFileSync(to)) === want) continue;
    console.log(`downloading ${name} (${url})`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const got = sha256(bytes);
    if (got !== want) throw new Error(`${name}: SHA-256 ${got}, expected ${want}`);
    writeFileSync(`${to}.part`, bytes);
    renameSync(`${to}.part`, to);
  }
  const dict = join(PADDLE_CACHE, 'dict.txt');
  if (!existsSync(dict)) {
    // Scripts run under Bun, which parses YAML natively (no @types/bun in this project).
    const { YAML } = (globalThis as unknown as { Bun: { YAML: { parse(text: string): unknown } } }).Bun;
    const yml = YAML.parse(readFileSync(join(PADDLE_CACHE, 'rec.yml'), 'utf8')) as { PostProcess: { character_dict: string[] } };
    writeFileSync(dict, `${yml.PostProcess.character_dict.join('\n')}\n`);
  }
  return { det: join(PADDLE_CACHE, 'det.onnx'), rec: join(PADDLE_CACHE, 'rec.onnx'), dict };
}
