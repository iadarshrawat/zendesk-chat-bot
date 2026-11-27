import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = path.join(root, 'dist');
const output = path.join(dist, 'production');
const archive = path.join(dist, 'zendesk-support-platform-production.tar.gz');
const run = promisify(execFile);
const entries = ['index.js', 'src', 'migrations', 'scripts', 'package-lock.json', '.env.example'];
const productionCommands = ['start', 'db:migrate', 'db:check', 'diagnose', 'ingest', 'monitor:import', 'monitor:intents'];

function includeFile(source) {
  const relative = path.relative(root, source).split(path.sep).join('/');
  const name = path.basename(source);
  return relative !== 'scripts/packageProduction' && !relative.startsWith('scripts/packageProduction/') &&
    name !== '.DS_Store' && !name.startsWith('._') && name !== '.env' && !(name.startsWith('.env.') && name !== '.env.example') &&
    !/\.(?:log|test\.js|spec\.js)$/.test(name) && !['__MACOSX', 'node_modules', 'test', 'tests', 'fixtures', 'coverage'].includes(name);
}

async function listFiles(directory, relative = '') {
  const files = [];
  for (const entry of await readdir(path.join(directory, relative), { withFileTypes: true })) {
    const name = path.posix.join(relative, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Production bundle cannot contain a symlink: ${name}`);
    if (entry.isDirectory()) files.push(...await listFiles(directory, name));
    else if (entry.isFile()) files.push(name);
    else throw new Error(`Unsupported production entry: ${name}`);
  }
  return files.sort();
}

await mkdir(dist, { recursive: true });
const staging = await mkdtemp(path.join(dist, '.production-'));
const stagingArchive = `${staging}.tar.gz`;
try {
  const sourcePackage = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const productionPackage = {
    ...sourcePackage,
    scripts: Object.fromEntries(productionCommands.map(name => [name, sourcePackage.scripts[name]]).filter(([, command]) => command))
  };
  for (const entry of entries) {
    const source = path.join(root, entry);
    if ((await lstat(source)).isSymbolicLink()) throw new Error(`Production source cannot be a symlink: ${entry}`);
    await cp(source, path.join(staging, entry), { recursive: true, filter: includeFile });
  }
  await writeFile(path.join(staging, 'package.json'), `${JSON.stringify(productionPackage, null, 2)}\n`);
  await writeFile(path.join(staging, 'README.md'), `# Production bundle

Generated from the local source with npm run build:production.

1. Install Node.js matching package.json, then run npm ci --omit=dev.
2. Supply the environment settings listed in .env.example through your host.
3. Apply reviewed SQL migrations through 007 to the configured database, then run npm start.

No credentials, node_modules, tests, mocks or local knowledge archives are included.
Knowledge is retrieved from Cosmos at runtime. Ingestion remains an explicit maintenance command;
provide the source archive separately with npm run ingest -- --source /path/to/archive.zip --brand-key <brand>.
The Zendesk navbar app is packaged separately from its local navbar/ source.
`);
  const files = await listFiles(staging);
  // Replace only the generated bundle; source, test and knowledge files stay local.
  await rm(output, { recursive: true, force: true });
  await rename(staging, output);
  await writeFile(path.join(dist, 'production-manifest.json'), `${JSON.stringify({
    name: sourcePackage.name, version: sourcePackage.version, files
  }, null, 2)}\n`);
  console.log(`Production bundle ready: ${path.relative(root, output)} (${files.length} files)`);
  try {
    await run('tar', ['--exclude=._*', '-czf', stagingArchive, '-C', output, '.'], {
      env: { ...process.env, COPYFILE_DISABLE: '1' }
    });
    await rename(stagingArchive, archive);
    console.log(`Archive ready: ${path.relative(root, archive)}`);
  } catch (error) {
    await rm(archive, { force: true });
    if (error.code !== 'ENOENT') throw error;
    console.log('tar is unavailable; use the production directory directly.');
  }
  console.log('Deploy this directory instead of the repository root. Install dependencies with npm ci --omit=dev.');
} finally {
  await rm(staging, { recursive: true, force: true });
  await rm(stagingArchive, { force: true });
}
