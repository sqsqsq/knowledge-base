import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { canonical, digest } from '../../shared/values.mjs';

// The value belongs to the processing kit, independent of its installation path and release metadata.
export function processingFingerprint(kit: string) {
  const files = readdirSync(kit, { recursive: true, withFileTypes: true })
    .filter(file => file.isFile() && /\.(?:mjs|cjs|js|json|ya?ml|py)$/.test(file.name))
    .map(file => relative(kit, join(file.parentPath, file.name)).split(sep).join('/'))
    .filter(path => path !== 'version.json' && !path.startsWith('cli/'))
    .sort();
  return digest(canonical(files.map(path => [path, digest(readFileSync(join(kit, path)))])));
}
