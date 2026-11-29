import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = fileURLToPath(new URL('./public/', import.meta.url));
const paginas = new Map([
  ['/baixar', ['download.html', 'text/html; charset=utf-8']],
  ['/baixar/', ['download.html', 'text/html; charset=utf-8']],
  ['/download.css', ['download.css', 'text/css; charset=utf-8']],
  ['/download.js', ['download.js', 'text/javascript; charset=utf-8']]
]);

/** Distribuição pública por lista fechada de arquivos, exclusiva do serviço de produção. */
export function criarDistribuicaoApk({ ambiente = () => process.env.MERCADOPAGO_AMBIENTE,
  artefatosDir = join(publicDir, 'downloads') } = {}) {
  return async function tratar(req, res, url) {
    const pagina = paginas.get(url.pathname);
    const arquivos = new Map([
      ['/downloads/hitchhike-producao.apk', 'hitchhike-producao.apk'],
      ['/downloads/producao.json', 'producao.json'],
      ['/downloads/hitchhike-apresentacao.apk', 'hitchhike-apresentacao.apk'],
      ['/downloads/apresentacao.json', 'apresentacao.json']
    ]);
    const nome = arquivos.get(url.pathname);
    const apk = nome?.endsWith('.apk');
    const manifesto = nome?.endsWith('.json');
    if (!pagina && !apk && !manifesto) return false;
    if (String(ambiente() || '').trim().toUpperCase() !== 'PRODUCAO') {
      res.writeHead(404); res.end(); return true;
    }
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405, { Allow: 'GET, HEAD' }); res.end(); return true;
    }
    const arquivo = pagina ? join(publicDir, pagina[0])
      : join(artefatosDir, nome);
    let info;
    try { info = await stat(arquivo); } catch {
      res.writeHead(404); res.end(); return true;
    }
    if (!info.isFile()) { res.writeHead(404); res.end(); return true; }
    res.writeHead(200, {
      'Content-Type': pagina ? pagina[1] : apk ? 'application/vnd.android.package-archive' : 'application/json; charset=utf-8',
      'Content-Length': info.size,
      'Cache-Control': 'no-store',
      ...(apk ? { 'Content-Disposition': `attachment; filename="${nome}"` } : {})
    });
    if (req.method === 'HEAD') res.end();
    else {
      const stream = createReadStream(arquivo);
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    }
    return true;
  };
}

export const tratarDistribuicaoApk = criarDistribuicaoApk();
