import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function resolvePackageFile(pkgName, candidates) {
  for (const rel of candidates) {
    const fromNodeModules = resolve(rootDir, 'node_modules', pkgName, rel);
    if (existsSync(fromNodeModules)) return fromNodeModules;
  }
  const localPkg = pkgName.replace(/^@lumetry\//, '');
  for (const rel of candidates) {
    const fromSibling = resolve(rootDir, '..', 'Lumetry', 'packages', localPkg, rel);
    if (existsSync(fromSibling)) return fromSibling;
  }
  throw new Error(`Cannot locate ${pkgName} (${candidates.join(', ')}) in node_modules or ../Lumetry.`);
}

function stripSourceMapComment(source) {
  return source.replace(/\r?\n\/\/# sourceMappingURL=[^\r\n]*\s*$/, '\n');
}

const tokensOutDir = resolve(rootDir, 'public/vendor/lumetry/tokens');
const motionOutDir = resolve(rootDir, 'public/vendor/lumetry/motion-core');
await mkdir(tokensOutDir, { recursive: true });
await mkdir(motionOutDir, { recursive: true });

const baseCssPath = resolvePackageFile('@lumetry/tokens', ['dist/base.css', 'src/base.css']);
const baseCss = await readFile(baseCssPath, 'utf8');
await writeFile(resolve(tokensOutDir, 'base.css'), baseCss, 'utf8');

const motionFiles = ['index.js', 'scene-motion.js', 'nav-history.js', 'motion-preference.js'];
for (const file of motionFiles) {
  const srcPath = resolvePackageFile('@lumetry/motion-core', [`dist/${file}`]);
  const code = stripSourceMapComment(await readFile(srcPath, 'utf8'));
  await writeFile(resolve(motionOutDir, file), code, 'utf8');
}

console.log('Synced @lumetry/tokens/base.css and @lumetry/motion-core into public/vendor/lumetry/.');
