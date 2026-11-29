import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { criarDistribuicaoApk } from '../distribuicaoApk.js';

test('distribuição entrega somente o APK previsto, suporta HEAD e preserva o isolamento da demonstração', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hh-apk-'));
  const bytes = Buffer.from([0x50, 0x4b, 3, 4, 7, 8, 9]);
  await writeFile(join(dir, 'hitchhike-producao.apk'), bytes);
  await writeFile(join(dir, 'producao.json'), JSON.stringify({ sha256: 'a'.repeat(64) }));
  await writeFile(join(dir, 'hitchhike-apresentacao.apk'), bytes);
  await writeFile(join(dir, 'apresentacao.json'), JSON.stringify({ pagamentosFicticios: true }));
  let ambiente = 'PRODUCAO';
  const tratar = criarDistribuicaoApk({ ambiente: () => ambiente, artefatosDir: dir });
  const server = createServer(async (req, res) => {
    if (!await tratar(req, res, new URL(req.url, 'http://localhost'))) { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const download = await fetch(base + '/downloads/hitchhike-producao.apk');
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-type'), 'application/vnd.android.package-archive');
    assert.match(download.headers.get('content-disposition'), /attachment/);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
    assert.deepEqual(Buffer.from(await (await fetch(base + '/downloads/hitchhike-apresentacao.apk')).arrayBuffer()), bytes);
    assert.equal((await (await fetch(base + '/downloads/apresentacao.json')).json()).pagamentosFicticios, true);
    const head = await fetch(base + '/downloads/hitchhike-producao.apk', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get('content-length')), bytes.length);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    assert.equal((await fetch(base + '/baixar')).status, 200);
    assert.equal((await fetch(base + '/downloads/admin.sqlite')).status, 404);
    assert.equal((await fetch(base + '/downloads/hitchhike-producao.apk', { method: 'POST' })).status, 405);
    ambiente = 'TESTE';
    assert.equal((await fetch(base + '/baixar')).status, 404);
    assert.equal((await fetch(base + '/downloads/hitchhike-producao.apk')).status, 404);
    assert.equal((await fetch(base + '/downloads/hitchhike-apresentacao.apk')).status, 404);
    ambiente = 'PRODUCAO';
    await rm(join(dir, 'hitchhike-producao.apk'));
    assert.equal((await fetch(base + '/downloads/hitchhike-producao.apk')).status, 404);
  } finally {
    await new Promise(r => server.close(r));
    await rm(dir, { recursive: true, force: true });
  }
});
