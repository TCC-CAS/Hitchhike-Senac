import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { criarFirestoreFalso } from './helpers/firestoreFalso.js';
import { agendarReembolso } from '../reembolsos.js';

const temp = mkdtempSync(join(tmpdir(), 'hitchhike-pay-'));
process.env.DB_PATH = join(temp, 'test.sqlite');
delete process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
delete process.env.MERCADOPAGO_ACCESS_TOKEN;
delete process.env.MERCADOPAGO_WEBHOOK_SECRET;
const { calcularValores, criarTratadorPagamentos, assinaturaWebhookValida, basePublicaPagamentos } = await import('../pagamentos.js');
const { db: sqlite } = await import('../db.js');
const { server: servidorAdmin } = await import('../server.js');

const TOKEN_FIREBASE_VALIDO = 'token-firebase-de-teste-aaaaaaaaaaaaaaaa';
const SEGREDO = 'segredo-de-teste-do-webhook';
const AGORA = new Date('2026-11-15T12:00:00.000Z');

test('notificações reutilizam a origem HTTPS do callback OAuth e respeitam a base explícita', () => {
  const callback = 'https://tunel.example.test/api/mercadopago/oauth/callback';
  assert.equal(basePublicaPagamentos(undefined, callback), 'https://tunel.example.test');
  assert.equal(basePublicaPagamentos('https://backend.example.test/', callback), 'https://backend.example.test');
  for (const invalido of [undefined, 'invalido', callback.replace('https:', 'http:'),
    callback + '?code=privado', callback + '#fragmento', callback.replace('/callback', '/outro'),
    callback.replace('https://', 'https://usuario@'), callback.replace('.test/', '.test:444/')]) {
    assert.equal(basePublicaPagamentos('', invalido), '');
  }
});

const criarFirestore = inicial => criarFirestoreFalso(Object.entries(inicial));

function cenario(extra = {}) {
  return {
    'usuarios/pass1': { status: 'ATIVO', nome: 'Passageira' },
    'usuarios/pass2': { status: 'ATIVO' },
    'usuarios/pass3': { status: 'BLOQUEADO' },
    'usuarios/mot1': { status: 'ATIVO' },
    'caronas/carona1': { motoristaUid: 'mot1', valor: 20, status: 'ABERTA', dataHoraSaida: new Date(AGORA.getTime() + 3600000) },
    'caronas/caronaBarata': { motoristaUid: 'mot1', valor: 2, status: 'ABERTA', dataHoraSaida: new Date(AGORA.getTime() + 3600000) },
    'solicitacoes_caronas/carona1_pass1': { caronaId: 'carona1', passageiroUid: 'pass1', motoristaUid: 'mot1', status: 'ACEITA' },
    'solicitacoes_caronas/carona1_pass2': { caronaId: 'carona1', passageiroUid: 'pass2', motoristaUid: 'mot1', status: 'PENDENTE' },
    'solicitacoes_caronas/carona1_pass3': { caronaId: 'carona1', passageiroUid: 'pass3', motoristaUid: 'mot1', status: 'ACEITA' },
    'solicitacoes_caronas/caronaBarata_pass1': { caronaId: 'caronaBarata', passageiroUid: 'pass1', motoristaUid: 'mot1', status: 'ACEITA' },
    ...extra
  };
}

const UIDS_POR_TOKEN = {
  [TOKEN_FIREBASE_VALIDO]: { uid: 'pass1', email_verified: true },
  'token-pass2-de-teste-aaaaaaaaaaaaaaaaaa': { uid: 'pass2', email_verified: true },
  'token-pass3-de-teste-aaaaaaaaaaaaaaaaaa': { uid: 'pass3', email_verified: true },
  'token-sem-email-de-teste-aaaaaaaaaaaaaa': { uid: 'pass1', email_verified: false }
};

function montar({ firestore, respostasMp = [], config = {}, agora = () => AGORA } = {}) {
  const store = firestore ?? criarFirestore(cenario());
  const chamadasMp = [];
  const fila = [...respostasMp];
  const fetchFalso = async (url, opcoes = {}) => {
    chamadasMp.push({ url, opcoes, corpo: opcoes.body ? JSON.parse(opcoes.body) : null });
    const resposta = fila.length ? fila.shift() : { status: 200, dados: {} };
    const r = typeof resposta === 'function' ? resposta(url, opcoes) : resposta;
    const enviada = chamadasMp.at(-1).corpo;
    const dados = url.endsWith('/checkout/preferences') && r.status === 201
      ? { expires: enviada.expires, expiration_date_to: enviada.expiration_date_to, ...r.dados } : r.dados;
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => dados };
  };
  const tratar = criarTratadorPagamentos({
    firestore: () => store,
    verificarToken: async token => {
      if (!UIDS_POR_TOKEN[token]) throw new Error('inválido');
      return UIDS_POR_TOKEN[token];
    },
    fetch: fetchFalso,
    agora,
    config: () => ({ accessToken: 'TEST-TOKEN-FALSO', webhookSecret: SEGREDO, baseUrl: 'https://exemplo-teste.onrender.com', urlCheckout: 'init_point', ...config })
  });
  const servidor = http.createServer((req, res) => tratar(req, res, new URL(req.url, 'http://localhost')));
  return { store, chamadasMp, servidor, tratar };
}

async function iniciar(servidor) {
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${servidor.address().port}`;
}
const encerrar = servidor => new Promise(r => servidor.close(r));

function assinar({ dataId, requestId = 'req-1', ts = '1731672000', segredo = SEGREDO }) {
  const manifesto = `id:${dataId};request-id:${requestId};ts:${ts};`;
  return { 'x-signature': `ts=${ts},v1=${createHmac('sha256', segredo).update(manifesto).digest('hex')}`, 'x-request-id': requestId };
}

function postarPreferencia(base, corpo, token = TOKEN_FIREBASE_VALIDO) {
  return fetch(`${base}/api/pagamentos/preferencia`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(corpo)
  });
}

function postarWebhook(base, dataId, extraHeaders) {
  return fetch(`${base}/api/pagamentos/webhook?type=payment&data.id=${dataId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify({ type: 'payment', data: { id: dataId } })
  });
}

const pagamentoMp = (extra = {}) => ({
  id: 987654321,
  status: 'approved',
  status_detail: 'accredited',
  external_reference: 'auto1',
  transaction_amount: 25,
  currency_id: 'BRL',
  live_mode: false,
  date_last_updated: '2026-11-15T12:05:00.000-03:00',
  ...extra
});

test('cálculo monetário: taxa de 25% em centavos com arredondamento meio para cima', () => {
  assert.deepEqual(calcularValores(20), { baseCentavos: 2000, taxaCentavos: 500, totalCentavos: 2500 });
  assert.deepEqual(calcularValores(2.5), { baseCentavos: 250, taxaCentavos: 63, totalCentavos: 313 });
  assert.deepEqual(calcularValores(10.1), { baseCentavos: 1010, taxaCentavos: 253, totalCentavos: 1263 });
  assert.deepEqual(calcularValores(0.1 + 0.2), { baseCentavos: 30, taxaCentavos: 8, totalCentavos: 38 });
  for (const invalido of [0, -1, NaN, Infinity, '20', null, undefined]) assert.equal(calcularValores(invalido), null);
});

test('assinatura do webhook: manifesto, HMAC e entradas inválidas', () => {
  const ok = assinar({ dataId: '123' });
  assert.equal(assinaturaWebhookValida({ segredo: SEGREDO, xSignature: ok['x-signature'], xRequestId: 'req-1', dataId: '123' }), true);
  assert.equal(assinaturaWebhookValida({ segredo: SEGREDO, xSignature: ok['x-signature'], xRequestId: 'req-1', dataId: '124' }), false);
  assert.equal(assinaturaWebhookValida({ segredo: 'outro', xSignature: ok['x-signature'], xRequestId: 'req-1', dataId: '123' }), false);
  assert.equal(assinaturaWebhookValida({ segredo: SEGREDO, xSignature: 'ts=1,v1=zz', xRequestId: 'req-1', dataId: '123' }), false);
  assert.equal(assinaturaWebhookValida({ segredo: '', xSignature: ok['x-signature'], xRequestId: 'req-1', dataId: '123' }), false);
  assert.equal(assinaturaWebhookValida({ segredo: SEGREDO, xSignature: undefined, xRequestId: 'req-1', dataId: '123' }), false);
});

test('preferência: autenticação, autorização e regras de negócio', async () => {
  const { servidor, chamadasMp } = montar();
  const base = await iniciar(servidor);
  try {
    assert.equal((await postarPreferencia(base, { caronaId: 'carona1' }, null)).status, 401);
    assert.equal((await postarPreferencia(base, { caronaId: 'carona1' }, 'token-invalido-de-teste-aaaaaaaaaaaaaaa')).status, 401);
    assert.equal((await postarPreferencia(base, { caronaId: 'carona1' }, 'token-sem-email-de-teste-aaaaaaaaaaaaaa')).status, 403);
    assert.equal((await postarPreferencia(base, { caronaId: 'carona1' }, 'token-pass3-de-teste-aaaaaaaaaaaaaaaaaa')).status, 403);
    assert.equal((await postarPreferencia(base, { caronaId: 'carona1' }, 'token-pass2-de-teste-aaaaaaaaaaaaaaaaaa')).status, 409);
    assert.equal((await postarPreferencia(base, { caronaId: '../x' })).status, 400);
    assert.equal((await postarPreferencia(base, { caronaId: 'inexistente' })).status, 404);
    assert.equal((await postarPreferencia(base, { caronaId: 'caronaBarata' })).status, 422);
    assert.equal(chamadasMp.length, 0, 'nenhuma chamada ao Mercado Pago antes de passar nas validações');
    const get = await fetch(`${base}/api/pagamentos/preferencia`);
    assert.equal(get.status, 405);
  } finally { await encerrar(servidor); }
});

test('preferência: cria registro sem cobrança, ignora valores do app e não vaza segredos', async () => {
  const { servidor, store, chamadasMp } = montar({
    respostasMp: [{ status: 201, dados: { id: 'pref-1', init_point: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref-1', sandbox_init_point: 'https://sandbox.mercadopago.com.br/x' } }]
  });
  const base = await iniciar(servidor);
  try {
    const r = await postarPreferencia(base, { caronaId: 'carona1', valor: 0.01, total: 0.01, passageiroUid: 'pass2', status: 'APROVADO' });
    assert.equal(r.status, 201);
    const texto = await r.text();
    assert.ok(!texto.includes('TOKEN-DE-TESTE-FALSO'));
    const corpo = JSON.parse(texto);
    assert.deepEqual({ valorBase: corpo.valorBase, taxa: corpo.taxa, total: corpo.total, status: corpo.status }, { valorBase: 20, taxa: 5, total: 25, status: 'PREFERENCIA_CRIADA' });
    assert.match(corpo.checkoutUrl, /^https:\/\/www\.mercadopago\.com\.br\//);
    const enviado = chamadasMp[0];
    assert.equal(enviado.url, 'https://api.mercadopago.com/checkout/preferences');
    assert.equal(enviado.corpo.items[0].unit_price, 25);
    assert.equal(enviado.corpo.items[0].currency_id, 'BRL');
    assert.equal(enviado.corpo.external_reference, corpo.pagamentoId);
    assert.equal(enviado.corpo.notification_url, 'https://exemplo-teste.onrender.com/api/pagamentos/webhook?source_news=webhooks');
    const gravado = store.docs.get(`pagamentos/${corpo.pagamentoId}`);
    assert.equal(gravado.status, 'PREFERENCIA_CRIADA');
    assert.equal(gravado.passageiroUid, 'pass1');
    assert.equal(gravado.solicitacaoId, 'carona1_pass1');
    assert.equal(gravado.totalCentavos, 2500);
    assert.equal(gravado.ambiente, 'TESTE');
  } finally { await encerrar(servidor); }
});

test('preferência: falha ambígua reserva a tentativa e solicitação paga é recusada', async () => {
  const falha = montar({ respostasMp: [{ status: 500, dados: { message: 'erro' } }] });
  let base = await iniciar(falha.servidor);
  try {
    assert.equal((await postarPreferencia(base, { caronaId: 'carona1' })).status, 502);
    assert.equal(falha.store.docs.get('pagamentos/auto1').status, 'DIVERGENTE');
    assert.equal((await postarPreferencia(base, { caronaId: 'carona1' })).status, 409);
    assert.equal(falha.chamadasMp.length, 1);
  } finally { await encerrar(falha.servidor); }

  const pago = montar({ firestore: criarFirestore(cenario({ 'pagamentos/antigo': { solicitacaoId: 'carona1_pass1', status: 'APROVADO' } })) });
  base = await iniciar(pago.servidor);
  try {
    assert.equal((await postarPreferencia(base, { caronaId: 'carona1' })).status, 409);
    assert.equal(pago.chamadasMp.length, 0);
  } finally { await encerrar(pago.servidor); }
});

function cenarioPagamento(extra = {}) {
  return cenario({
    'pagamentos/auto1': {
      id: 'auto1', caronaId: 'carona1', solicitacaoId: 'carona1_pass1', passageiroUid: 'pass1', motoristaUid: 'mot1',
      totalCentavos: 2500, total: 25, valorBase: 20, taxa: 5, status: 'PENDENTE', mpPaymentId: null, mpStatus: null, ...extra
    }
  });
}

test('concilia por ID a divergência de um pagamento de teste confirmado depois do prazo', async () => {
  const mp = pagamentoMp({ live_mode: true, transaction_amount: 37.5, collector_id: 800, payer: { id: '900' } });
  const ctx = montar({
    firestore: criarFirestore(cenarioPagamento({ ambiente: 'TESTE', status: 'DIVERGENTE', totalCentavos: 3750, total: 37.5, mpPaymentId: String(mp.id) })),
    config: { testeVendedores: ['800'], testeCompradores: ['900'] }, respostasMp: [{ status: 200, dados: mp }]
  });
  ctx.store.docs.set('caronas/carona1', { ...ctx.store.docs.get('caronas/carona1'), status: 'EXPIRADA' });
  const base = await iniciar(ctx.servidor);
  try {
    const r = await fetch(`${base}/api/pagamentos/auto1/status`, { headers: { Authorization: `Bearer ${TOKEN_FIREBASE_VALIDO}` } });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).status, 'APROVADO');
    assert.deepEqual(ctx.chamadasMp.map(x => [x.opcoes.method, x.url]), [['GET', `https://api.mercadopago.com/v1/payments/${mp.id}`]]);
    assert.equal(ctx.store.docs.get('caronas/carona1').status, 'EXPIRADA');
  } finally { await encerrar(ctx.servidor); }
});

test('live_mode verdadeiro exige ambas as contas autorizadas, ambiente de teste, valor e moeda', async () => {
  const valido = { live_mode: true, collector_id: 800, payer: { id: 900 } };
  for (const [extra, ambiente, esperado] of [
    [{}, 'TESTE', 'APROVADO'],
    [{ payer: { id: 901 } }, 'TESTE', 'DIVERGENTE'],
    [{ payer: null }, 'TESTE', 'DIVERGENTE'],
    [{ collector_id: 801 }, 'TESTE', 'DIVERGENTE'],
    [{}, 'REAL', 'DIVERGENTE'],
    [{ transaction_amount: 24.99 }, 'TESTE', 'DIVERGENTE'],
    [{ currency_id: 'USD' }, 'TESTE', 'DIVERGENTE']
  ]) {
    const ctx = montar({ firestore: criarFirestore(cenarioPagamento({ ambiente })),
      config: { testeVendedores: ['800'], testeCompradores: ['900'] },
      respostasMp: [{ status: 200, dados: pagamentoMp({ ...valido, ...extra }) }] });
    const base = await iniciar(ctx.servidor);
    try {
      assert.equal((await postarWebhook(base, '987654321', assinar({ dataId: '987654321' }))).status, 200);
      assert.equal(ctx.store.docs.get('pagamentos/auto1').status, esperado);
    } finally { await encerrar(ctx.servidor); }
  }
});

test('confere o vendedor da credencial antes de criar preferência e testa o horário do servidor', async () => {
  for (const [deslocamento, iniciou, conta, esperado] of [[-1, false, 800, 201], [0, false, 800, 409],
    [1, false, 800, 409], [-1, true, 800, 409], [-1, false, 801, 503]]) {
    const saida = AGORA.getTime() + 3600000;
    const ctx = montar({ agora: () => new Date(saida + deslocamento), config: { testeVendedores: ['800'], testeCompradores: ['900'] },
      respostasMp: [{ status: 200, dados: { id: conta } }, { status: 201, dados: { id: 'pref-1', init_point: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref-1' } }] });
    if (iniciou) ctx.store.docs.get('caronas/carona1').iniciadaEm = new Date(saida - 500);
    const base = await iniciar(ctx.servidor);
    try {
      assert.equal((await postarPreferencia(base, { caronaId: 'carona1' })).status, esperado);
      const post = ctx.chamadasMp.find(x => x.opcoes.method === 'POST');
      if (esperado === 201) {
        assert.equal(post.corpo.expiration_date_to, new Date(saida).toISOString());
        assert.equal(post.corpo.expires, true);
        assert.equal(ctx.store.docs.get('pagamentos/auto1').mpCollectorId, '800');
      } else assert.equal(post, undefined);
    } finally { await encerrar(ctx.servidor); }
  }
});

test('demonstração sem split bloqueia vendedor sem prova de teste, comprador desconhecido e URL incorreta', async () => {
  const titular = { status: 200, dados: { id: 800, site_id: 'MLB', tags: ['test_user'] } };
  const config = { meioDemonstracao: 'SALDO', testeVendedores: ['800'], testeCompradores: ['900'],
    compradoresSplit: new Map([['pass1', '900']]) };
  for (const [local, respostasMp, esperado, posts] of [
    [{ compradoresSplit: new Map() }, [], 403, 0],
    [{}, [{ status: 200, dados: { id: 800, site_id: 'MLB', tags: [] } }], 503, 0],
    [{}, [titular, { status: 201, dados: { id: 'pref-1', external_reference: 'auto1', collector_id: 800, marketplace_fee: 0,
      init_point: 'https://checkout.example.test/checkout?pref_id=pref-1' } }], 502, 1]
  ]) {
    const ctx = montar({ config: { ...config, ...local }, respostasMp });
    const base = await iniciar(ctx.servidor);
    try {
      const r = await postarPreferencia(base, { caronaId: 'carona1' });
      assert.equal(r.status, esperado);
      assert.equal((await r.json()).checkoutUrl, undefined);
      assert.equal(ctx.chamadasMp.filter(c => c.opcoes.method === 'POST').length, posts);
    } finally { await encerrar(ctx.servidor); }
  }
});

test('demonstração sem split só aceita o meio e o comprador da tentativa', async () => {
  for (const [payer, payment_method_id, status] of [[900, 'account_money', 'APROVADO'], [901, 'account_money', 'DIVERGENTE'], [900, 'pix', 'DIVERGENTE']]) {
    const fs = criarFirestore(cenario({
      'pagamentos/auto1': { status: 'PREFERENCIA_CRIADA', ambiente: 'TESTE', demonstracaoMetodo: 'SALDO', mpPayerId: '900',
        mpCollectorId: '800', passageiroUid: 'pass1', motoristaUid: 'mot1', caronaId: 'carona1', totalCentavos: 2500 }
    }));
    const ctx = montar({ firestore: fs, config: { testeVendedores: ['800'], testeCompradores: ['900', '901'] },
      respostasMp: [{ status: 200, dados: pagamentoMp({ live_mode: true, collector_id: 800, payer: { id: payer }, payment_method_id }) }] });
    const base = await iniciar(ctx.servidor);
    try {
      assert.equal((await postarWebhook(base, '987654321', assinar({ dataId: '987654321' }))).status, 200);
      assert.equal(fs.docs.get('pagamentos/auto1').status, status);
    } finally { await encerrar(ctx.servidor); }
  }
});

test('duas requisições concorrentes criam só uma preferência e resultados em aberto bloqueiam cobranças', async () => {
  const ctx = montar({ respostasMp: [{ status: 201, dados: { id: 'pref-1', init_point: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref-1' } }] });
  const base = await iniciar(ctx.servidor);
  try {
    const requisitar = () => postarPreferencia(base, { caronaId: 'carona1' });
    const respostas = await Promise.all([requisitar(), requisitar()]);
    assert.deepEqual(respostas.map(r => r.status).sort(), [201, 409]);
    for (const status of ['PENDENTE', 'EM_PROCESSAMENTO', 'DIVERGENTE', 'RECUSADO', 'APROVADO']) {
      ctx.store.docs.get('pagamentos/auto1').status = status;
      assert.equal((await requisitar()).status, 409);
    }
    assert.equal(ctx.chamadasMp.filter(c => c.opcoes.method === 'POST').length, 1);
  } finally { await encerrar(ctx.servidor); }
});

test('cancelamento concorrente retém a preferência no histórico e não entrega a URL ao passageiro', async () => {
  const fs = criarFirestore(cenario());
  const ctx = montar({ firestore: fs, config: { testeVendedores: ['800'], testeCompradores: ['900'] }, respostasMp: [
    { status: 200, dados: { id: 800 } },
    () => {
      fs.docs.get('caronas/carona1').status = 'CANCELADA';
      return { status: 201, dados: { id: 'pref-1', init_point: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref-1' } };
    },
    { status: 200, dados: { id: 'pref-1', collector_id: 800, external_reference: 'auto1' } },
    { status: 200, dados: { expires: true, expiration_date_to: AGORA.toISOString() } }
  ] });
  const base = await iniciar(ctx.servidor);
  try {
    const r = await postarPreferencia(base, { caronaId: 'carona1' });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).checkoutUrl, undefined);
    assert.equal(fs.docs.get('pagamentos/auto1').mpPreferenceId, 'pref-1');
    assert.equal(fs.docs.get('pagamentos/auto1').status, 'PREFERENCIA_CRIADA');
  } finally { await encerrar(ctx.servidor); }
});

test('segundo pagamento aprovado na mesma referência é sinalizado sem substituir o primeiro', async () => {
  const ctx = montar({ firestore: criarFirestore(cenarioPagamento({ ambiente: 'TESTE' })), respostasMp: [
    { status: 200, dados: pagamentoMp({ id: 101 }) },
    { status: 200, dados: pagamentoMp({ id: 102 }) },
    { status: 200, dados: pagamentoMp({ id: 102 }) }
  ] });
  const base = await iniciar(ctx.servidor);
  try {
    for (const id of ['101', '102', '102']) await postarWebhook(base, id, assinar({ dataId: id }));
    const registro = ctx.store.docs.get('pagamentos/auto1');
    assert.equal(registro.status, 'APROVADO');
    assert.equal(registro.mpPaymentId, '101');
    assert.equal(registro.mpPagamentoDuplicadoId, '102');
    assert.equal(registro.divergenciaFinanceira, true);
  } finally { await encerrar(ctx.servidor); }
});

test('duas referências da mesma solicitação não geram duas aprovações', async () => {
  const dados = cenarioPagamento({ ambiente: 'TESTE', solicitacaoId: 'carona1_pass1' });
  dados['pagamentos/antigo'] = { solicitacaoId: 'carona1_pass1', status: 'APROVADO', mpPaymentId: '101' };
  const ctx = montar({ firestore: criarFirestore(dados),
    respostasMp: [{ status: 200, dados: pagamentoMp({ id: 102 }) }] });
  const base = await iniciar(ctx.servidor);
  try {
    await postarWebhook(base, '102', assinar({ dataId: '102' }));
    assert.equal(ctx.store.docs.get('pagamentos/antigo').status, 'APROVADO');
    const segundo = ctx.store.docs.get('pagamentos/auto1');
    assert.equal(segundo.status, 'DIVERGENTE');
    assert.equal(segundo.mpPaymentId, '102');
    assert.equal(segundo.divergenciaFinanceira, true);
  } finally { await encerrar(ctx.servidor); }
});

test('credencial sem IDs de teste autorizados não cria checkout fora do sandbox tradicional', async () => {
  const ctx = montar({ config: { accessToken: 'APP_USR-TOKEN-FALSO' } });
  const base = await iniciar(ctx.servidor);
  try {
    assert.equal((await postarPreferencia(base, { caronaId: 'carona1' })).status, 503);
    assert.equal(ctx.chamadasMp.length, 0);
  } finally { await encerrar(ctx.servidor); }
});

test('varredura limita checkout legado no provedor e preserva o estado financeiro', async () => {
  const partida = AGORA.getTime() + 3600000;
  const ctx = montar({
    firestore: criarFirestore(cenarioPagamento({ ambiente: 'TESTE', mpPreferenceId: 'pref-legada' })),
    config: { testeVendedores: ['800'], testeCompradores: ['900'] },
    respostasMp: [
      { status: 200, dados: { id: 'pref-legada', external_reference: 'auto1', collector_id: 800, expires: false } },
      { status: 200, dados: { expires: true, expiration_date_to: new Date(partida).toISOString() } }
    ]
  });
  await ctx.tratar.varrerCheckouts();
  assert.deepEqual(ctx.chamadasMp.map(x => x.opcoes.method), ['GET', 'PUT']);
  assert.equal(ctx.chamadasMp[1].corpo.expiration_date_to, new Date(partida).toISOString());
  const gravado = ctx.store.docs.get('pagamentos/auto1');
  assert.equal(gravado.status, 'PENDENTE');
  assert.equal(gravado.checkoutVenceEm.getTime(), partida);
});

test('checkout legado de um coletor desconhecido permanece para revisão sem alteração remota', async () => {
  const ctx = montar({
    firestore: criarFirestore(cenarioPagamento({ ambiente: 'TESTE', mpPreferenceId: 'pref-legada', status: 'DIVERGENTE' })),
    config: { testeVendedores: ['800'], testeCompradores: ['900'] },
    respostasMp: [{ status: 200, dados: { id: 'pref-legada', external_reference: 'auto1', collector_id: 801 } }]
  });
  await ctx.tratar.varrerCheckouts();
  assert.deepEqual(ctx.chamadasMp.map(x => x.opcoes.method), ['GET']);
  assert.equal(ctx.store.docs.get('pagamentos/auto1').status, 'DIVERGENTE');
  assert.equal(ctx.store.docs.get('pagamentos/auto1').checkoutVenceEm, undefined);
});

test('preferência fechada só deixa de impedir a expiração após pesquisa autenticada vazia', async () => {
  for (const [achouPagamento, esperado] of [[false, 'PENDENTE'], [true, 'APROVADO']]) {
    const ctx = montar({
      agora: () => new Date(AGORA.getTime() + 76 * 60000),
      firestore: criarFirestore(cenarioPagamento({ ambiente: 'TESTE', mpPreferenceId: 'pref-passada',
        mpCollectorId: '800', checkoutEncerradoEm: new Date(AGORA.getTime() + 3600000) })),
      respostasMp: [
        { status: 200, dados: { id: 800 } },
        { status: 200, dados: { paging: { total: achouPagamento ? 1 : 0 },
          results: achouPagamento ? [pagamentoMp({ collector_id: 800 })] : [] } }
      ]
    });
    await ctx.tratar.varrerCheckouts();
    const registro = ctx.store.docs.get('pagamentos/auto1');
    assert.equal(registro.status, esperado);
    assert.equal(Boolean(registro.checkoutSemPagamentoEm), !achouPagamento);
  }
});

const configReembolso = { reembolsosAtivos: true, testeVendedores: ['800'], testeCompradores: ['900'] };
const originalReembolso = (extra = {}) => pagamentoMp({
  collector_id: 800, payer: { id: 900 }, live_mode: true, transaction_amount: 37.5, ...extra
});
const devolucao = (amount = 37.5, extra = {}) => ({ id: 555, payment_id: 987654321, amount, status: 'approved', ...extra });
const resposta = dados => ({ status: 200, dados });
const chamadasDevolucao = ctx => ctx.chamadasMp.filter(x => x.opcoes.method === 'POST' && x.url.endsWith('/refunds'));
const filaReembolso = (extra = {}, statusCarona = 'CANCELADA') => {
  const p = { ambiente: 'TESTE', split: false, status: 'APROVADO', mpPaymentId: '987654321',
    caronaId: 'carona1', solicitacaoId: 'carona1_pass1', totalCentavos: 3750, valorBase: 30, taxa: 7.5, total: 37.50, ...extra };
  const carona = { status: statusCarona, motivoCancelamento: 'Motorista indisponível' };
  const dados = cenarioPagamento({ ...p, ...agendarReembolso(p, carona, AGORA) });
  dados['caronas/carona1'] = { ...dados['caronas/carona1'], status: statusCarona };
  return criarFirestore(dados);
};

test('reembolso integral inclui a taxa e só termina após GET confirmar a devolução', async () => {
  const fs = filaReembolso();
  const ctx = montar({ firestore: fs, config: configReembolso, respostasMp: [
    resposta(originalReembolso()), resposta({ id: 800 }), resposta([]), resposta(devolucao()), resposta([devolucao()])
  ] });
  await Promise.all([ctx.tratar.varrerReembolsos(), ctx.tratar.varrerReembolsos()]);
  await ctx.tratar.varrerReembolsos();
  const [post] = chamadasDevolucao(ctx);
  assert.equal(chamadasDevolucao(ctx).length, 1);
  assert.deepEqual(post.corpo, {});
  const p = fs.docs.get('pagamentos/auto1');
  assert.equal(p.status, 'APROVADO');
  assert.equal(p.reembolso.valorPrevistoCentavos, 3750);
  assert.equal(p.reembolso.valorDevolvidoCentavos, 3750);
  assert.equal(p.reembolso.status, 'REEMBOLSADO');
  assert.equal(p.reembolso.operacaoId, '555');
  assert.equal(p.reembolso.chave, post.opcoes.headers['X-Idempotency-Key']);
  assert.equal(fs.docs.get('pagamentos/auto1/tentativas_reembolso/1').resultado, 'CONFIRMADO_NA_API');
});

test('reembolso anterior integral é apenas confirmado e parcial devolve só o saldo', async () => {
  for (const parcial of [false, true]) {
    const anterior = devolucao(parcial ? 10 : 37.5, { id: 554 });
    const saldo = devolucao(27.5);
    const fs = filaReembolso({}, 'EXPIRADA');
    const ctx = montar({ firestore: fs, config: configReembolso, respostasMp: [
      resposta(originalReembolso({ status: parcial ? 'approved' : 'refunded' })),
      resposta({ id: 800 }), resposta([anterior]), resposta(saldo), resposta([anterior, saldo])
    ] });
    await ctx.tratar.varrerReembolsos();
    assert.deepEqual(chamadasDevolucao(ctx).map(c => c.corpo), parcial ? [{ amount: 27.5 }] : []);
    assert.equal(fs.docs.get('pagamentos/auto1').reembolso.status, 'REEMBOLSADO');
    assert.equal(fs.docs.get('pagamentos/auto1').reembolso.valorDevolvidoCentavos, 3750);
  }
});

test('carona expirada processa individualmente dois pagamentos de passageiros', async () => {
  const fs = filaReembolso({}, 'EXPIRADA');
  fs.docs.set('pagamentos/auto2', { ...fs.docs.get('pagamentos/auto1'), passageiroUid: 'pass2',
    solicitacaoId: 'carona1_pass2', mpPaymentId: '987654322' });
  const efetuadas = new Map();
  const mock = (url, opcoes) => {
    if (url.endsWith('/users/me')) return resposta({ id: 800 });
    const [, rawId, refunds] = /\/v1\/payments\/(\d+)(\/refunds)?$/.exec(url);
    const id = Number(rawId);
    if (!refunds) return resposta(originalReembolso({ id, external_reference: id === 987654321 ? 'auto1' : 'auto2' }));
    if (opcoes.method === 'POST') efetuadas.set(id, devolucao(37.5, { id: id - 987653700, payment_id: id }));
    const refund = efetuadas.get(id);
    return resposta(opcoes.method === 'POST' ? refund : refund ? [refund] : []);
  };
  const ctx = montar({ firestore: fs, config: configReembolso, respostasMp: Array(10).fill(mock) });
  await ctx.tratar.varrerReembolsos();
  assert.equal(chamadasDevolucao(ctx).length, 2);
  assert.notEqual(fs.docs.get('pagamentos/auto1').reembolso.chave, fs.docs.get('pagamentos/auto2').reembolso.chave);
  for (const id of ['auto1', 'auto2']) assert.equal(fs.docs.get('pagamentos/' + id).reembolso.status, 'REEMBOLSADO');
});

test('validação restrita recupera a devolução escolhida em carona encerrada antes do deploy', async () => {
  const fs = filaReembolso({}, 'EXPIRADA');
  const p = fs.docs.get('pagamentos/auto1');
  delete p.reembolso;
  delete p.reembolsoProximaEm;
  fs.docs.set('pagamentos/outro', { ...p, mpPaymentId: '111' });
  const ctx = montar({ firestore: fs, config: { ...configReembolso, reembolsoPagamentoIds: ['987654321'] },
    respostasMp: [resposta(originalReembolso({ status: 'refunded' })), resposta({ id: 800 }), resposta([devolucao()])] });
  await ctx.tratar.varrerReembolsos();
  assert.equal(fs.docs.get('pagamentos/auto1').reembolso.status, 'REEMBOLSADO');
  assert.equal(fs.docs.get('pagamentos/outro').reembolso, undefined);
  assert.equal(chamadasDevolucao(ctx).length, 0);
});

test('resposta ambígua e reinício reutilizam a chave gravada e preservam o estado financeiro', async () => {
  const fs = filaReembolso();
  let momento = AGORA;
  const criar = respostasMp => montar({ firestore: fs, agora: () => momento, config: configReembolso, respostasMp });
  const primeiro = criar([resposta(originalReembolso()), resposta({ id: 800 }), resposta([]), () => { throw Error('rede'); }]);
  await primeiro.tratar.varrerReembolsos();
  const p = fs.docs.get('pagamentos/auto1');
  assert.equal(p.reembolso.status, 'REEMBOLSO_EM_PROCESSAMENTO');
  assert.equal(p.reembolso.valorDevolvidoCentavos, 0);
  momento = new Date(AGORA.getTime() + 3 * 60000);
  const retomado = criar([resposta(originalReembolso()), resposta({ id: 800 }), resposta([]), resposta(devolucao()), resposta([devolucao()])]);
  await retomado.tratar.varrerReembolsos();
  const obterChave = ctx => chamadasDevolucao(ctx)[0].opcoes.headers['X-Idempotency-Key'];
  assert.equal(obterChave(retomado), obterChave(primeiro));
  assert.equal(fs.docs.get('pagamentos/auto1').reembolso.status, 'REEMBOLSADO');
  assert.equal(fs.docs.get('pagamentos/auto1/tentativas_reembolso/2').resultado, 'CONFIRMADO_NA_API');
});

test('nova tentativa administrativa exibe a recusa sanitizada e mantém a chave até a confirmação', async () => {
  const fs = filaReembolso();
  const ctx = montar({ firestore: fs, config: configReembolso, respostasMp: [
    resposta(originalReembolso()), resposta({ id: 800 }), resposta([]), { status: 400, dados: {} }, resposta([]),
    resposta(originalReembolso()), resposta({ id: 800 }), resposta([]),
    { status: 401, dados: { error: 'unauthorized', cause: [{ code: 7 }] } }, resposta([]),
    resposta(originalReembolso()), resposta({ id: 800 }), resposta([]), resposta(devolucao()), resposta([devolucao()])
  ] });
  await ctx.tratar.varrerReembolsos();
  assert.equal(fs.docs.get('pagamentos/auto1').reembolso.status, 'REEMBOLSO_FALHOU');
  const recusado = await ctx.tratar.tentarReembolso('auto1', 'admin-teste@example.invalid');
  assert.equal(recusado.status, 'REEMBOLSO_FALHOU');
  assert.equal(recusado.valorDevolvidoCentavos, 0);
  assert.deepEqual(recusado.detalheProvedor, {
    provedorHttpStatus: 401, provedorErroCodigo: 'unauthorized', provedorCausasCodigos: ['7']
  });
  const r = await ctx.tratar.tentarReembolso('auto1', 'admin-teste@example.invalid');
  assert.equal(r.status, 'REEMBOLSADO');
  assert.equal(r.detalheProvedor, undefined);
  const posts = chamadasDevolucao(ctx);
  assert.equal(posts.length, 3);
  assert.equal(new Set(posts.map(post => post.opcoes.headers['X-Idempotency-Key'])).size, 1);
  assert.equal(fs.docs.get('pagamentos/auto1/tentativas_reembolso/2').autor, 'admin-teste@example.invalid');
});

test('reembolso bloqueia split, produção, conta desconhecida, divergência e execução desabilitada', async () => {
  for (const [p, mp, config] of [
    [{ split: true }, {}, configReembolso], [{ ambiente: 'REAL' }, {}, configReembolso],
    [{}, { payer: { id: 901 } }, configReembolso], [{}, { collector_id: 801 }, configReembolso],
    [{}, { live_mode: false, payer: { id: 901 } }, configReembolso],
    [{}, { transaction_amount: 37.49 }, configReembolso], [{ divergenciaFinanceira: true }, {}, configReembolso],
    [{}, {}, { ...configReembolso, reembolsosAtivos: false }],
    [{}, {}, { ...configReembolso, reembolsoPagamentoIds: ['111'] }]
  ]) {
    const fs = filaReembolso(p);
    const ctx = montar({ firestore: fs, config, respostasMp: [resposta(originalReembolso(mp))] });
    await ctx.tratar.varrerReembolsos();
    assert.equal(chamadasDevolucao(ctx).length, 0);
    assert.notEqual(fs.docs.get('pagamentos/auto1').reembolso.status, 'REEMBOLSADO');
  }
});

test('aprovação tardia após cancelamento e webhook antigo mantêm a devolução individual', async () => {
  const fs = filaReembolso({ status: 'EM_PROCESSAMENTO', reembolso: null });
  const ctx = montar({ firestore: fs, config: configReembolso, respostasMp: [
    resposta(originalReembolso()), resposta(originalReembolso()), resposta({ id: 800 }), resposta([]),
    resposta(devolucao()), resposta([devolucao()]), resposta(originalReembolso({ status: 'pending' }))
  ] });
  const base = await iniciar(ctx.servidor);
  try {
    assert.equal((await postarWebhook(base, '987654321', assinar({ dataId: '987654321' }))).status, 200);
    await ctx.tratar.varrerReembolsos();
    assert.equal((await postarWebhook(base, '987654321', assinar({ dataId: '987654321' }))).status, 200);
    assert.equal(chamadasDevolucao(ctx).length, 1);
    assert.equal(fs.docs.get('pagamentos/auto1').status, 'APROVADO');
    assert.equal(fs.docs.get('pagamentos/auto1').reembolso.status, 'REEMBOLSADO');
    assert.equal(fs.docs.get('caronas/carona1').status, 'CANCELADA');
  } finally { await encerrar(ctx.servidor); }
});

test('consulta do passageiro atualiza reembolso por GET e bloqueia outro passageiro', async () => {
  const fs = filaReembolso();
  const ctx = montar({ firestore: fs, config: configReembolso, respostasMp: [
    resposta(originalReembolso({ status: 'refunded' })), resposta({ id: 800 }), resposta([devolucao()])
  ] });
  const base = await iniciar(ctx.servidor);
  try {
    const url = `${base}/api/pagamentos/auto1/status`;
    assert.equal((await fetch(url, { headers: { Authorization: 'Bearer token-pass2-de-teste-aaaaaaaaaaaaaaaaaa' } })).status, 404);
    const r = await fetch(url, { headers: { Authorization: `Bearer ${TOKEN_FIREBASE_VALIDO}` } });
    assert.equal((await r.json()).reembolso.status, 'REEMBOLSADO');
    assert.equal(chamadasDevolucao(ctx).length, 0);
  } finally { await encerrar(ctx.servidor); }
});

test('webhook: exige assinatura válida e consulta a API antes de aprovar', async () => {
  const { servidor, store, chamadasMp } = montar({
    firestore: criarFirestore(cenarioPagamento()),
    respostasMp: [{ status: 200, dados: pagamentoMp() }, { status: 200, dados: pagamentoMp() }]
  });
  const base = await iniciar(servidor);
  try {
    assert.equal((await postarWebhook(base, '987654321', {})).status, 401);
    assert.equal((await postarWebhook(base, '987654321', assinar({ dataId: '987654321', segredo: 'errado' }))).status, 401);
    assert.equal((await postarWebhook(base, '987654321', assinar({ dataId: '111' }))).status, 401);
    assert.equal(chamadasMp.length, 0, 'sem assinatura válida não há consulta nem escrita');
    assert.equal(store.docs.get('pagamentos/auto1').status, 'PENDENTE');

    let r = await postarWebhook(base, '987654321', assinar({ dataId: '987654321' }));
    assert.equal(r.status, 200);
    assert.equal(chamadasMp[0].url, 'https://api.mercadopago.com/v1/payments/987654321');
    assert.equal(store.docs.get('pagamentos/auto1').status, 'APROVADO');
    assert.equal(store.docs.get('pagamentos/auto1').mpPaymentId, '987654321');

    r = await postarWebhook(base, '987654321', assinar({ dataId: '987654321', requestId: 'req-2' }));
    assert.equal(r.status, 200);
    assert.equal((await r.json()).resultado, 'ja_aprovado');
  } finally { await encerrar(servidor); }
});

test('webhook: divergências, tentativas antigas e eventos ignorados não aprovam nem sobrescrevem', async () => {
  const casos = [
    pagamentoMp({ transaction_amount: 20 }),
    pagamentoMp({ currency_id: 'USD' }),
    pagamentoMp({ live_mode: true })
  ];
  for (const mp of casos) {
    const { servidor, store } = montar({ firestore: criarFirestore(cenarioPagamento()), respostasMp: [{ status: 200, dados: mp }] });
    const base = await iniciar(servidor);
    try {
      assert.equal((await postarWebhook(base, '987654321', assinar({ dataId: '987654321' }))).status, 200);
      assert.equal(store.docs.get('pagamentos/auto1').status, 'DIVERGENTE');
    } finally { await encerrar(servidor); }
  }

  const aprovado = montar({
    firestore: criarFirestore(cenarioPagamento({ status: 'APROVADO', mpPaymentId: '1', mpStatus: 'approved' })),
    respostasMp: [{ status: 200, dados: pagamentoMp({ id: 2, status: 'rejected' }) }]
  });
  let base = await iniciar(aprovado.servidor);
  try {
    await postarWebhook(base, '2', assinar({ dataId: '2' }));
    assert.equal(aprovado.store.docs.get('pagamentos/auto1').status, 'APROVADO');
    assert.equal(aprovado.store.docs.get('pagamentos/auto1').mpPaymentId, '1');
  } finally { await encerrar(aprovado.servidor); }

  const antiga = montar({
    firestore: criarFirestore(cenarioPagamento({ status: 'EM_PROCESSAMENTO', mpUltimaAtualizacao: '2026-11-15T12:10:00.000-03:00' })),
    respostasMp: [{ status: 200, dados: pagamentoMp({ id: 3, status: 'rejected', date_last_updated: '2026-11-15T12:01:00.000-03:00' }) }]
  });
  base = await iniciar(antiga.servidor);
  try {
    await postarWebhook(base, '3', assinar({ dataId: '3' }));
    assert.equal(antiga.store.docs.get('pagamentos/auto1').status, 'EM_PROCESSAMENTO');
  } finally { await encerrar(antiga.servidor); }

  const outros = montar({ firestore: criarFirestore(cenarioPagamento()), respostasMp: [{ status: 404, dados: { message: 'not found' } }] });
  base = await iniciar(outros.servidor);
  try {
    const naoPagamento = await fetch(`${base}/api/pagamentos/webhook?type=merchant_order&data.id=55`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...assinar({ dataId: '55' }) }, body: '{}' });
    assert.equal(naoPagamento.status, 200);
    assert.equal(outros.chamadasMp.length, 0);
    const inexistente = await postarWebhook(base, '123456', assinar({ dataId: '123456' }));
    assert.equal(inexistente.status, 200);
    assert.equal(outros.store.docs.get('pagamentos/auto1').status, 'PENDENTE');
  } finally { await encerrar(outros.servidor); }

  const indisponivel = montar({ firestore: criarFirestore(cenarioPagamento()), respostasMp: [{ status: 503, dados: {} }] });
  base = await iniciar(indisponivel.servidor);
  try {
    assert.equal((await postarWebhook(base, '9', assinar({ dataId: '9' }))).status, 502);
  } finally { await encerrar(indisponivel.servidor); }

  const semSegredo = montar({ config: { webhookSecret: '' } });
  base = await iniciar(semSegredo.servidor);
  try {
    assert.equal((await postarWebhook(base, '9', assinar({ dataId: '9' }))).status, 503);
  } finally { await encerrar(semSegredo.servidor); }
});

test('webhook: aceita assinatura do segredo de produção, ignora IPN legado sem processar e recusa webhook sem assinatura', async () => {
  const ctx = montar({
    firestore: criarFirestore(cenarioPagamento()),
    config: { webhookSecret: 'segredo-teste-1,segredo-producao-2' },
    respostasMp: [{ status: 200, dados: pagamentoMp({ id: 777 }) }]
  });
  const base = await iniciar(ctx.servidor);
  try {
    // IPN legado (?topic=merchant_order&id=...) sem x-signature é ignorado com 200 sem consultar MP nem alterar estado.
    const ipn = await fetch(`${base}/api/pagamentos/webhook?topic=merchant_order&id=999`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resource: 'https://api.mercadolibre.com/merchant_orders/999', topic: 'merchant_order' })
    });
    assert.equal(ipn.status, 200);
    assert.equal((await ipn.json()).ignorado, 'ipn_legado_sem_assinatura');
    assert.equal(ctx.chamadasMp.length, 0);
    assert.equal(ctx.store.docs.get('pagamentos/auto1').status, 'PENDENTE');

    // Webhook de pagamento sem assinatura ou com segredo inválido continua sendo recusado com 401.
    assert.equal((await postarWebhook(base, '777', {})).status, 401);
    assert.equal((await postarWebhook(base, '777', assinar({ segredo: 'segredo-errado', dataId: '777' }))).status, 401);
    assert.equal(ctx.chamadasMp.length, 0);

    // Webhook assinado com o segundo segredo (produção) é aceito e concilia o pagamento normalmente.
    const prod = await postarWebhook(base, '777', assinar({ segredo: 'segredo-producao-2', dataId: '777' }));
    assert.equal(prod.status, 200);
    assert.equal(ctx.store.docs.get('pagamentos/auto1').status, 'APROVADO');
    assert.equal(ctx.store.docs.get('pagamentos/auto1').mpPaymentId, '777');
  } finally { await encerrar(ctx.servidor); }
});

test('status: só participantes consultam e a aprovação vem da API do Mercado Pago', async () => {
  const { servidor, store, chamadasMp } = montar({
    firestore: criarFirestore(cenarioPagamento()),
    respostasMp: [{ status: 200, dados: { results: [pagamentoMp({ id: 10, status: 'rejected', date_last_updated: '2026-11-15T12:01:00.000-03:00' }), pagamentoMp({ id: 11 })] } }]
  });
  const base = await iniciar(servidor);
  const status = token => fetch(`${base}/api/pagamentos/auto1/status`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  try {
    assert.equal((await status(null)).status, 401);
    assert.equal((await status('token-pass2-de-teste-aaaaaaaaaaaaaaaaaa')).status, 404);
    assert.equal(chamadasMp.length, 0);
    const r = await status(TOKEN_FIREBASE_VALIDO);
    assert.equal(r.status, 200);
    const corpo = await r.json();
    assert.equal(corpo.status, 'APROVADO');
    assert.equal(corpo.total, 25);
    assert.equal(corpo.consultaMp, 'ok');
    assert.match(chamadasMp[0].url, /\/v1\/payments\/search\?external_reference=auto1/);
    assert.equal(store.docs.get('pagamentos/auto1').mpPaymentId, '11');
    const novamente = await (await status(TOKEN_FIREBASE_VALIDO)).json();
    assert.equal(novamente.consultaMp, 'nao_necessaria');
    assert.equal(chamadasMp.length, 1);
  } finally { await encerrar(servidor); }
});

test('retorno do checkout não aprova nada e rotas desconhecidas respondem 404', async () => {
  const { servidor, store } = montar({ firestore: criarFirestore(cenarioPagamento()) });
  const base = await iniciar(servidor);
  try {
    const r = await fetch(`${base}/api/pagamentos/retorno?status=approved&external_reference=auto1&payment_id=1`);
    assert.equal(r.status, 200);
    assert.equal(store.docs.get('pagamentos/auto1').status, 'PENDENTE');
    assert.equal((await fetch(`${base}/api/pagamentos/aprovar`, { method: 'POST' })).status, 404);
  } finally { await encerrar(servidor); }
});

test('servidor administrativo: rotas de pagamento são isoladas e as demais continuam protegidas', async () => {
  await new Promise(r => servidorAdmin.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${servidorAdmin.address().port}`;
  try {
    const sessao = await fetch(`${base}/api/data`);
    assert.equal(sessao.status, 401);
    assert.match((await sessao.json()).error, /administrador/);
    assert.equal((await fetch(`${base}/api/usuarios`)).status, 401);
    assert.equal((await fetch(`${base}/api/caronas`)).status, 401);
    assert.equal((await fetch(`${base}/api/solicitacoes-motoristas/abc/decisao`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);

    // Sem configuração, as rotas de pagamento respondem 503 (e não 401 de administrador).
    const preferencia = await postarPreferencia(base, { caronaId: 'x' });
    assert.equal(preferencia.status, 503);
    assert.doesNotMatch((await preferencia.json()).error, /administrador/);
    const webhook = await postarWebhook(base, '1', {});
    assert.equal(webhook.status, 503);
    assert.equal((await fetch(`${base}/api/pagamentos/retorno`)).status, 200);
  } finally { await new Promise(r => servidorAdmin.close(r)); }
});

after(() => { sqlite.close(); rmSync(temp, { recursive: true, force: true }); });
