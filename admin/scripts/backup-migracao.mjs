import { cp, lstat, mkdir, readdir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';

const [dbArg, cnhArg, stagingArg] = process.argv.slice(2);
if (process.argv.length !== 5 || ![dbArg, cnhArg, stagingArg].every(isAbsolute)) {
  throw new Error('Informe três caminhos absolutos: SQLite de origem, pasta de CNHs e pasta nova para a cópia.');
}
const dbPath = resolve(dbArg);
const cnhPath = resolve(cnhArg);
const output = resolve(stagingArg);
const inside = relative(cnhPath, output);
if (!inside || (!isAbsolute(inside) && inside !== '..' && !inside.startsWith('..' + sep))) {
  throw new Error('A pasta de destino não pode ficar dentro da origem das CNHs.');
}
if (!(await lstat(dbPath)).isFile() || !(await lstat(cnhPath)).isDirectory()) {
  throw new Error('Informe o banco existente e o diretório original de CNHs.');
}

async function scan(dir) {
  let count = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name)) count += await scan(path);
    else if (entry.isFile() && /^[a-f0-9]{64}\.pdf\.enc$/.test(entry.name)) count++;
    else throw new Error('A origem contém um item inesperado. Confira a pasta de CNHs antes de copiar.');
  }
  return count;
}

const count = await scan(cnhPath);
await mkdir(output, { mode: 0o700 }); // Falha se já existe. Nada existente é substituído.
const dbCopy = join(output, 'admin.sqlite');
const docsCopy = join(output, 'cnh_pdfs');
const source = new DatabaseSync(dbPath, { readOnly: true });
try {
  await backup(source, dbCopy);
} finally {
  source.close();
}
const restored = new DatabaseSync(dbCopy, { readOnly: true });
try {
  const result = restored.prepare('PRAGMA integrity_check').all();
  if (result.length !== 1 || result[0].integrity_check !== 'ok') {
    throw new Error('A verificação de integridade da cópia falhou.');
  }
} finally {
  restored.close();
}
await cp(cnhPath, docsCopy, { recursive: true, errorOnExist: true, force: false });
if (await scan(docsCopy) !== count) throw new Error('A contagem de CNHs da cópia divergiu da origem.');
console.log('Cópia do SQLite íntegra. Total de documentos criptografados copiados: ' + count);
