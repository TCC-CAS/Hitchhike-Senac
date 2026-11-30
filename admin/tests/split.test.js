// Testes do Split 1:1 (somente simulados): nenhuma chamada real ao Mercado Pago, sem dinheiro real.
// Eles NÃO homologam o split: a compatibilidade real (incluindo Pix) precisa de validação prática.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac, scryptSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { criarFirestoreFalso } from './helpers/firestoreFalso.js';

const tempSplit = mkdtempSync(join(tmpdir(), 'hitchhike-split-'));
process.env.DB_PATH = join(tempSplit, 'test.sqlite');
delete process.env.FIREBASE_SERVICE_ACCOUNT_PATH;

const { calcularSplit, conferirRepasse, lerTarifaEstimadaBp, sobraArredondamentoTarifa } = await import('../split.js');
const { cifrar, decifrar, lerChaveCifra, criarOauthMercadoPago, contaOAuthTesteVerificada, contaOAuthFicticiaVerificada } = await import('../mercadopagoOauth.js');
const { criarTratadorPagamentos } = await import('../pagamentos.js');
const { criarServicoCaronas } = await import('../caronasApi.js');
const { agendarReembolso, resumirRecusaProvedor } = await import('../reembolsos.js');
const { montarPagamento, definirProvedorParaTeste } = await import('../firebaseMotoristas.js');
const { server: servidorAdmin } = await import('../server.js');
const { db: sqliteAdmin } = await import('../db.js');

const CHAVE_HEX = 'ab'.repeat(32);
const SEGREDO = 'segredo-de-teste-do-webhook';
const TOKEN_PASSAGEIRO = 'token-firebase-de-teste-aaaaaaaaaaaaaaaa';
const TOKEN_MOTORISTA_MP = 'TEST-token-do-motorista-de-teste';
const REFRESH_MOTORISTA_MP = 'TG-refresh-do-motorista-de-teste';
const T0 = Date.parse('2026-11-15T12:00:00.000Z');

const criarFirestore = inicial => criarFirestoreFalso(Object.entries(inicial));

const cenario = () => ({
  'usuarios/pass1': { status: 'ATIVO' },
  'usuarios/mot1': { status: 'ATIVO' },
  'caronas/carona1': { motoristaUid: 'mot1', valor: 20, status: 'ABERTA', dataHoraSaida: new Date(T0 + 3600_000), vagasDisponiveis: 2, vagasTotais: 3 },
  'solicitacoes_caronas/carona1_pass1': { caronaId: 'carona1', passageiroUid: 'pass1', motoristaUid: 'mot1', status: 'ACEITA' }
});

const respostaToken = (extra = {}) => ({
  status: 200,
  dados: { access_token: TOKEN_MOTORISTA_MP, refresh_token: REFRESH_MOTORISTA_MP, user_id: 555, expires_in: 15552000, live_mode: false, ...extra }
});
const respostaTitular = (id = 555) => ({ status: 200, dados: { id } });

function montar({ respostasMp = [], configPag = {}, configOauth = {}, firestore, bancoOauth = new DatabaseSync(':memory:') } = {}) {
  const relogio = { t: T0 };
  const store = firestore ?? criarFirestore(cenario());
  const chamadas = [];
  const fila = [...respostasMp];
  const fetchFalso = async (url, opcoes = {}) => {
    const chamada = { url, metodo: opcoes.method, headers: opcoes.headers || {}, corpo: opcoes.body ? JSON.parse(opcoes.body) : null };
    chamadas.push(chamada);
    const item = fila.length ? fila.shift() : { status: 200, dados: {} };
    const resposta = typeof item === 'function' ? await item(url) : item;
    if (resposta.erroRede) throw new Error('rede');
    const enviada = chamada.corpo;
    const dados = url.endsWith('/checkout/preferences') && resposta.status >= 200 && resposta.status < 300
      ? { expires: enviada.expires, expiration_date_to: enviada.expiration_date_to, ...resposta.dados } : resposta.dados;
    return { ok: resposta.status >= 200 && resposta.status < 300, status: resposta.status, json: async () => dados };
  };
  const agora = () => new Date(relogio.t);
  const logsOauth = [];
  const oauth = criarOauthMercadoPago({
    banco: bancoOauth,
    fetch: fetchFalso,
    agora,
    registrar: (...mensagem) => logsOauth.push(mensagem),
    config: () => ({
      clientId: 'cid-teste',
      clientSecret: 'segredo-oauth-de-teste',
      redirectUri: 'https://exemplo-teste.onrender.com/api/mercadopago/oauth/callback',
      chave: lerChaveCifra(CHAVE_HEX),
      motoristasTeste: ['555'],
      ...configOauth
    })
  });
  const tratar = criarTratadorPagamentos({
    firestore: () => store,
    verificarToken: async token => {
      if (token !== TOKEN_PASSAGEIRO) throw new Error('inválido');
      return { uid: 'pass1', email_verified: true };
    },
    fetch: fetchFalso,
    agora,
    oauth,
    config: () => ({
      accessToken: 'TEST-TOKEN-PLATAFORMA', webhookSecret: SEGREDO, baseUrl: 'https://exemplo-teste.onrender.com',
      urlCheckout: 'init_point', splitAtivo: true, tarifaBp: 99, restringirPix: true,
      compradoresSplit: new Map([['pass1', '777']]), testeCompradores: ['777', '888'], ...configPag
    })
  });
  const servidor = http.createServer((req, res) => tratar(req, res, new URL(req.url, 'http://localhost')));
  return { store, chamadas, fila, oauth, servidor, relogio, bancoOauth, logsOauth, tratar };
}

async function vincular(oauth, fila, resposta = respostaToken(), titular = respostaTitular(), uid = 'mot1') {
  fila.push(resposta, titular);
  const url = new URL(await oauth.iniciar(uid));
  return oauth.concluir('codigo-de-autorizacao-1', url.searchParams.get('state'));
}

async function iniciar(servidor) {
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${servidor.address().port}`;
}
const encerrar = servidor => new Promise(r => servidor.close(r));

const preferencia = (base, extra = {}) => fetch(`${base}/api/pagamentos/preferencia`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN_PASSAGEIRO}` },
  body: JSON.stringify({ caronaId: 'carona1', ...extra })
});

function assinar(dataId, requestId = 'req-1', ts = '1731672000') {
  const manifesto = `id:${dataId};request-id:${requestId};ts:${ts};`;
  return { 'x-signature': `ts=${ts},v1=${createHmac('sha256', SEGREDO).update(manifesto).digest('hex')}`, 'x-request-id': requestId };
}

const webhook = (base, dataId, pid = 'auto1') => fetch(`${base}/api/pagamentos/webhook?type=payment&data.id=${dataId}${pid ? `&pid=${pid}` : ''}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...assinar(dataId) },
  body: JSON.stringify({ type: 'payment', data: { id: dataId } })
});

const pagamentoMp = (extra = {}) => ({
  id: 987654321,
  status: 'approved',
  external_reference: 'auto1',
  transaction_amount: 25,
  currency_id: 'BRL',
  live_mode: false,
  collector_id: 555,
  payer: { id: 777 },
  payment_method_id: 'pix',
  date_last_updated: '2026-11-15T12:05:00.000-03:00',
  fee_details: [
    { type: 'mercadopago_fee', amount: 0.25, fee_payer: 'collector' },
    { type: 'application_fee', amount: 4.75, fee_payer: 'collector' }
  ],
  transaction_details: { net_received_amount: 20 },
  ...extra
});

const sandboxCheckout = 'https://sandbox.mercadopago.com.br/checkout/v1/redirect?pref_id=pref-split-1';
const respostaPreferenciaSplit = (extra = {}) => ({ status: 201, dados: {
  id: 'pref-split-1', external_reference: 'auto1', collector_id: 555, marketplace_fee: 4.75,
  init_point: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref-split-1',
  sandbox_init_point: sandboxCheckout, ...extra
} });

async function prepararSplit(opcoes, preferenciaMp = respostaPreferenciaSplit()) {
  const ctx = montar(opcoes);
  await vincular(ctx.oauth, ctx.fila);
  ctx.fila.length = 0;
  ctx.chamadas.length = 0;
  const base = await iniciar(ctx.servidor);
  ctx.fila.push(respostaTitular(), preferenciaMp);
  const r = await preferencia(base);
  assert.equal(r.status, 201);
  assert.equal((await r.json()).checkoutUrl, sandboxCheckout);
  return { ...ctx, base };
}

test('split: comissão de 25% menos tarifa estimada preserva o valor previsto do motorista', () => {
  const calc = calcularSplit({ baseCentavos: 2000, taxaCentavos: 500, tarifaBp: 99 });
  assert.equal(calc.viavel, true);
  assert.equal(calc.totalCentavos, 2500);
  assert.equal(calc.tarifaEstimadaCentavos, 25); // 24,75 arredondado para cima
  assert.equal(calc.marketplaceFeeCentavos, 475);
  assert.equal(calc.motoristaPrevistoCentavos, 2000);
  assert.equal(calc.estimado, true);
  // Tarifa maior: o motorista continua protegido na estimativa, quem absorve é o Hitchhike.
  const alta = calcularSplit({ baseCentavos: 2000, taxaCentavos: 500, tarifaBp: 499 });
  assert.equal(alta.marketplaceFeeCentavos, 500 - 125);
  assert.equal(alta.motoristaPrevistoCentavos, 2000);
});

test('split: valores pequenos, arredondamento e inviabilidade', () => {
  const minimo = calcularSplit({ baseCentavos: 250, taxaCentavos: 63, tarifaBp: 99 });
  assert.equal(minimo.totalCentavos, 313);
  assert.equal(minimo.tarifaEstimadaCentavos, 4);
  assert.equal(minimo.marketplaceFeeCentavos, 59);
  assert.equal(minimo.motoristaPrevistoCentavos, 250);
  assert.equal(calcularSplit({ baseCentavos: 250, taxaCentavos: 63, tarifaBp: 2000 }).viavel, false);
  assert.equal(calcularSplit({ baseCentavos: 250.5, taxaCentavos: 63, tarifaBp: 99 }).viavel, false);
  assert.equal(calcularSplit({ baseCentavos: 250, taxaCentavos: 63, tarifaBp: -1 }).viavel, false);
});

test('tarifa estimada: só aceita percentual explícito e válido', () => {
  assert.equal(lerTarifaEstimadaBp('0.99'), 99);
  assert.equal(lerTarifaEstimadaBp('0,99'), 99);
  assert.equal(lerTarifaEstimadaBp('1'), 100);
  for (const invalido of ['', undefined, 'abc', '-1', '25', '1.234', null]) assert.equal(lerTarifaEstimadaBp(invalido), null);
});

test('conferência do repasse: conferida, divergente e indisponível', () => {
  assert.equal(conferirRepasse(pagamentoMp(), 2000, 475).situacao, 'CONFERIDA');
  assert.equal(conferirRepasse(pagamentoMp(), 2000, 474).situacao, 'DIVERGENTE');
  const divergente = conferirRepasse(pagamentoMp({ transaction_details: { net_received_amount: 19 } }), 2000);
  assert.equal(divergente.situacao, 'DIVERGENTE');
  assert.equal(divergente.diferencaMotoristaCentavos, -100);
  const sobra = conferirRepasse(pagamentoMp({
    fee_details: [{ type: 'mercadopago_fee', amount: 0.24 }, { type: 'application_fee', amount: 4.75 }],
    transaction_details: { net_received_amount: 20.01 }
  }), 2000, 475);
  assert.equal(sobra.situacao, 'DIVERGENTE');
  assert.equal(sobra.diferencaMotoristaCentavos, 1);
  assert.equal(conferirRepasse(pagamentoMp({ transaction_amount: 25.01 }), 2000, 475).situacao, 'DIVERGENTE');
  assert.equal(conferirRepasse(pagamentoMp({ fee_details: [] }), 2000).situacao, 'INDISPONIVEL');
  assert.equal(conferirRepasse({}, 2000).situacao, 'INDISPONIVEL');
});

test('cifra de tokens: ida e volta, chave inválida e adulteração', () => {
  const chave = lerChaveCifra(CHAVE_HEX);
  const guardado = cifrar(TOKEN_MOTORISTA_MP, chave);
  assert.ok(!guardado.includes(TOKEN_MOTORISTA_MP));
  assert.equal(decifrar(guardado, chave), TOKEN_MOTORISTA_MP);
  assert.equal(lerChaveCifra('curta'), null);
  assert.equal(lerChaveCifra(undefined), null);
  const partes = guardado.split(':');
  partes[3] = Buffer.from('adulterado').toString('base64');
  assert.throws(() => decifrar(partes.join(':'), chave));
  assert.throws(() => decifrar(guardado, lerChaveCifra('cd'.repeat(32))));
});

test('oauth: vínculo sandbox confirma o titular, cifra tokens e troca o código uma única vez', async () => {
  const { oauth, fila, chamadas, bancoOauth } = montar();
  const url = new URL(await oauth.iniciar('mot1'));
  assert.equal(url.origin + url.pathname, 'https://auth.mercadopago.com.br/authorization');
  assert.equal(url.searchParams.get('client_id'), 'cid-teste');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://exemplo-teste.onrender.com/api/mercadopago/oauth/callback');
  const state = url.searchParams.get('state');
  assert.match(state, /^[a-f0-9]{64}$/);
  fila.push(respostaToken(), respostaTitular());
  await oauth.concluir('codigo-de-autorizacao-1', state);
  assert.equal(await oauth.vinculado('mot1'), true);
  assert.equal(chamadas[0].corpo.grant_type, 'authorization_code');
  assert.equal(chamadas[0].corpo.test_token, 'true');
  assert.equal(chamadas[1].url, 'https://api.mercadopago.com/users/me');
  assert.equal(chamadas[1].headers.Authorization, `Bearer ${TOKEN_MOTORISTA_MP}`);
  assert.deepEqual(await oauth.concluir('codigo-de-autorizacao-1', state), { uid: 'mot1' });
  await assert.rejects(() => oauth.concluir('codigo-de-autorizacao-diferente', state), e => e.codigo === 'state_utilizado');
  assert.equal(chamadas.length, 2);
  const contas = bancoOauth.prepare('SELECT * FROM mp_contas').all();
  assert.equal(contas.length, 1);
  assert.equal(decifrar(contas[0].access_cifrado, lerChaveCifra(CHAVE_HEX)), TOKEN_MOTORISTA_MP);
  assert.equal(decifrar(contas[0].refresh_cifrado, lerChaveCifra(CHAVE_HEX)), REFRESH_MOTORISTA_MP);
  assert.doesNotMatch(JSON.stringify(contas), /token-do-motorista|TG-refresh/);
  assert.doesNotMatch(JSON.stringify(bancoOauth.prepare('SELECT * FROM mp_oauth_states').all()), new RegExp(`codigo-de-autorizacao-1|${state}`));
  const conta = await oauth.obterContaMotorista('mot1');
  assert.equal(conta.accessToken, TOKEN_MOTORISTA_MP);
  assert.equal(conta.collectorId, '555');
  assert.equal(await oauth.obterContaMotorista('outro'), null);
});

test('oauth: falhas de autorização, state expirado, produção e indisponibilidade', async () => {
  const a = montar();
  const stateA = new URL(await a.oauth.iniciar('mot1')).searchParams.get('state');
  a.fila.push({ status: 400, dados: { message: 'invalid_grant' } });
  await assert.rejects(() => a.oauth.concluir('codigo-de-autorizacao-1', stateA), e => e.codigo === 'autorizacao_recusada');
  assert.equal(await a.oauth.vinculado('mot1'), false);

  await assert.rejects(() => a.oauth.concluir('codigo-de-autorizacao-1', 'f'.repeat(64)), e => e.codigo === 'state_expirado');
  await assert.rejects(() => a.oauth.concluir('codigo-de-autorizacao-1', 'invalido'), e => e.codigo === 'state_invalido');
  await assert.rejects(() => a.oauth.concluir('<x>', stateA), e => e.codigo === 'codigo_invalido');

  const expirado = montar();
  const stateE = new URL(await expirado.oauth.iniciar('mot1')).searchParams.get('state');
  expirado.relogio.t += 10 * 60 * 1000;
  await assert.rejects(() => expirado.oauth.concluir('codigo-de-autorizacao-1', stateE), e => e.codigo === 'state_expirado');
  assert.equal(expirado.chamadas.length, 0);

  const producao = montar();
  await assert.rejects(() => vincular(producao.oauth, producao.fila, respostaToken({ live_mode: true })), e => e.codigo === 'producao_bloqueada');
  assert.equal(await producao.oauth.vinculado('mot1'), false);

  const fora = montar();
  await assert.rejects(() => vincular(fora.oauth, fora.fila, { erroRede: true }), e => e.codigo === 'mp_indisponivel');
  const erro500 = montar();
  await assert.rejects(() => vincular(erro500.oauth, erro500.fila, { status: 500, dados: {} }), e => e.codigo === 'mp_indisponivel');

  const semConfig = montar({ configOauth: { clientSecret: '' } });
  await assert.rejects(() => semConfig.oauth.iniciar('mot1'), e => e.status === 503);
  const semLista = montar({ configOauth: { motoristasTeste: [] } });
  await assert.rejects(() => semLista.oauth.iniciar('mot1'), e => e.codigo === 'oauth_nao_configurado');
});

test('oauth: a lista de motoristas e o titular autenticado são obrigatórios', async () => {
  for (const [dados, titular, codigo, chamadas] of [
    [{ user_id: 556 }, respostaTitular(556), 'conta_nao_autorizada', 1],
    [{ user_id: null }, respostaTitular(), 'conta_nao_autorizada', 1],
    [{ live_mode: undefined, access_token: 'APP_USR-apenas-prefixo' }, respostaTitular(), 'producao_bloqueada', 1],
    [{ live_mode: null }, respostaTitular(), 'producao_bloqueada', 1],
    [{ live_mode: true, access_token: 'TEST-apenas-prefixo' }, respostaTitular(), 'producao_bloqueada', 1],
    [{}, respostaTitular(556), 'identidade_nao_confirmada', 2],
    [{}, { status: 401, dados: {} }, 'identidade_nao_confirmada', 2]
  ]) {
    const ctx = montar();
    await assert.rejects(() => vincular(ctx.oauth, ctx.fila, respostaToken(dados), titular), e => e.codigo === codigo);
    assert.equal(await ctx.oauth.vinculado('mot1'), false);
    assert.equal(ctx.chamadas.length, chamadas);
  }
});

test('oauth: emissão e renovação aceitam live_mode ausente só com TEST- e titular confirmado', async () => {
  const ctx = montar();
  await vincular(ctx.oauth, ctx.fila, respostaToken({ live_mode: undefined, expires_in: 60 }));
  assert.equal(await ctx.oauth.vinculado('mot1'), true);
  ctx.fila.push(respostaToken({ live_mode: undefined, access_token: 'TEST-renovado', refresh_token: 'rotativo' }), respostaTitular());
  assert.equal((await ctx.oauth.obterContaMotorista('mot1')).accessToken, 'TEST-renovado');
  assert.deepEqual(ctx.chamadas.map(x => x.url.split('com')[1]), ['/oauth/token', '/users/me', '/oauth/token', '/users/me']);
  const identidade = montar();
  await assert.rejects(() => vincular(identidade.oauth, identidade.fila, respostaToken({ live_mode: undefined }), respostaTitular(556)),
    e => e.codigo === 'identidade_nao_confirmada');
});

test('oauth: vínculo legado é preservado e só fica disponível após comprovar sandbox e titular', async () => {
  const bancoOauth = new DatabaseSync(':memory:');
  try {
    bancoOauth.exec(`CREATE TABLE mp_contas (uid TEXT PRIMARY KEY, collector_id TEXT NOT NULL, access_cifrado TEXT NOT NULL,
      refresh_cifrado TEXT NOT NULL, expira_em INTEGER NOT NULL, atualizado_em TEXT NOT NULL);
      CREATE TABLE mp_oauth_states (hash TEXT PRIMARY KEY, uid TEXT NOT NULL, expira INTEGER NOT NULL);`);
    const chave = lerChaveCifra(CHAVE_HEX);
    const access = cifrar('access-legado', chave);
    const refresh = cifrar('refresh-legado', chave);
    bancoOauth.prepare('INSERT INTO mp_contas VALUES (?,?,?,?,?,?)').run('mot1', '555', access, refresh, T0 + 3600000, 'antes');
    const ctx = montar({ bancoOauth });
    assert.equal(await ctx.oauth.vinculado('mot1'), false);
    assert.equal(await ctx.oauth.obterContaMotorista('mot1'), null);
    assert.equal(ctx.chamadas.length, 0);
    const anterior = bancoOauth.prepare('SELECT * FROM mp_contas').get();
    assert.equal(anterior.access_cifrado, access);
    assert.equal(anterior.refresh_cifrado, refresh);
    await vincular(ctx.oauth, ctx.fila);
    assert.equal(await ctx.oauth.vinculado('mot1'), true);
    assert.equal(bancoOauth.prepare('SELECT COUNT(*) AS total FROM mp_contas').get().total, 1);
  } finally { bancoOauth.close(); }
});

test('oauth: token perto de expirar é renovado e segue cifrado', async () => {
  const { oauth, fila, chamadas, bancoOauth } = montar();
  await vincular(oauth, fila, respostaToken({ expires_in: 60 }));
  fila.push(respostaToken({ access_token: 'APP_USR-token-renovado', refresh_token: 'TG-refresh-renovado', expires_in: 15552000 }), respostaTitular());
  const [conta, paralela] = await Promise.all([oauth.obterContaMotorista('mot1'), oauth.obterContaMotorista('mot1')]);
  assert.equal(conta.accessToken, 'APP_USR-token-renovado');
  assert.deepEqual(paralela, conta);
  assert.equal(chamadas[2].corpo.grant_type, 'refresh_token');
  assert.equal(chamadas[2].corpo.refresh_token, REFRESH_MOTORISTA_MP);
  assert.equal(chamadas[2].corpo.test_token, undefined);
  assert.equal(chamadas[3].headers.Authorization, 'Bearer APP_USR-token-renovado');
  const linha = bancoOauth.prepare('SELECT * FROM mp_contas').get();
  assert.equal(decifrar(linha.refresh_cifrado, lerChaveCifra(CHAVE_HEX)), 'TG-refresh-renovado');
  assert.equal((await oauth.obterContaMotorista('mot1')).accessToken, 'APP_USR-token-renovado');
  assert.equal(chamadas.length, 4);
});

test('oauth: renovação bloqueia produção e troca de titular sem substituir credenciais armazenadas', async () => {
  for (const [dados, codigo] of [
    [{ live_mode: true }, 'producao_bloqueada'],
    [{ live_mode: undefined, access_token: 'APP_USR-sem-prova' }, 'producao_bloqueada'],
    [{ user_id: 556 }, 'identidade_nao_confirmada']
  ]) {
    const ctx = montar({ configOauth: { motoristasTeste: ['555', '556'] } });
    await vincular(ctx.oauth, ctx.fila, respostaToken({ expires_in: 60 }));
    const consultar = ctx.bancoOauth.prepare('SELECT * FROM mp_contas');
    const antes = consultar.get();
    ctx.fila.push(respostaToken(dados));
    await assert.rejects(() => ctx.oauth.obterContaMotorista('mot1'), e => e.codigo === codigo);
    assert.deepEqual(consultar.get(), antes);
    assert.deepEqual(ctx.logsOauth, [['renovacao', codigo]]);
  }
});

test('oauth: rotas HTTP exigem login e o callback não vaza detalhes', async () => {
  const ctx = montar();
  const base = await iniciar(ctx.servidor);
  try {
    assert.equal((await fetch(`${base}/api/mercadopago/oauth/iniciar`, { method: 'POST' })).status, 401);
    assert.equal((await fetch(`${base}/api/mercadopago/oauth/status`)).status, 401);
    const iniciada = await fetch(`${base}/api/mercadopago/oauth/iniciar`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN_PASSAGEIRO}` } });
    assert.equal(iniciada.status, 200);
    const { authUrl } = await iniciada.json();
    assert.match(authUrl, /^https:\/\/auth\.mercadopago\.com\.br\/authorization\?/);
    const state = new URL(authUrl).searchParams.get('state');
    const negado = await fetch(`${base}/api/mercadopago/oauth/callback?error=access_denied&state=${state}`);
    assert.equal(negado.status, 400);
    assert.equal(negado.headers.get('referrer-policy'), 'no-referrer');
    assert.match(await negado.text(), /cancelada ou recusada/);
    const reutilizado = await fetch(`${base}/api/mercadopago/oauth/callback?code=abcde&state=${state}`);
    assert.equal(reutilizado.status, 400);
    const invalido = await fetch(`${base}/api/mercadopago/oauth/callback?code=abcdef&state=${'0'.repeat(64)}`);
    assert.equal(invalido.status, 400);
    const status = await (await fetch(`${base}/api/mercadopago/oauth/status`, { headers: { Authorization: `Bearer ${TOKEN_PASSAGEIRO}` } })).json();
    assert.equal(status.vinculado, false);
    assert.equal(status.autorizacaoEmAndamento, false);
    assert.equal(status.splitAtivo, false); // sem a variável de ambiente o split está desligado
    assert.deepEqual(ctx.logsOauth, [
      ['callback', 'autorizacao_cancelada'], ['callback', 'state_utilizado'], ['callback', 'state_expirado']
    ]);
  } finally { await encerrar(ctx.servidor); }
});

test('oauth: callback repetido enquanto troca o código informa processamento e depois confirma vínculo', async () => {
  const ctx = montar();
  const base = await iniciar(ctx.servidor);
  const headers = { Authorization: `Bearer ${TOKEN_PASSAGEIRO}` };
  const prefixo = `${base}/api/mercadopago/oauth`;
  let liberar;
  let iniciou;
  const espera = new Promise(r => { liberar = r; });
  const iniciouTroca = new Promise(r => { iniciou = r; });
  ctx.fila.push(async () => {
    iniciou();
    await espera;
    return respostaToken();
  }, respostaTitular());
  try {
    const inicial = await (await fetch(prefixo + '/iniciar', { method: 'POST', headers })).json();
    const callback = prefixo + '/callback?code=oauth-codigo-privado&state=' + new URL(inicial.authUrl).searchParams.get('state');
    const primeiro = fetch(callback);
    await iniciouTroca;
    const repetidoDurante = await fetch(callback);
    assert.equal(repetidoDurante.status, 202);
    assert.match(await repetidoDurante.text(), /em processamento/);
    const consultar = async () => (await fetch(prefixo + '/status', { headers })).json();
    assert.deepEqual(await consultar(), { vinculado: false, autorizacaoEmAndamento: true, splitAtivo: false });
    liberar();
    for (const resultado of [await primeiro, await fetch(callback)]) {
      assert.equal(resultado.status, 200);
      assert.match(await resultado.text(), /Conta vinculada com sucesso/);
    }
    assert.deepEqual(await consultar(), { vinculado: true, autorizacaoEmAndamento: false, splitAtivo: false });
    assert.equal(ctx.chamadas.length, 2);
    assert.equal(ctx.bancoOauth.prepare('SELECT COUNT(*) AS total FROM mp_contas').get().total, 1);
  } finally {
    liberar();
    await encerrar(ctx.servidor);
  }
});

test('oauth: mensagem específica e log fixo descartam a resposta sensível do provedor', async () => {
  const ctx = montar();
  const base = await iniciar(ctx.servidor);
  try {
    const state = new URL(await ctx.oauth.iniciar('mot1')).searchParams.get('state');
    ctx.fila.push({ status: 400, dados: { error: 'invalid_grant', message: 'segredo: token-ficticio-do-provedor' } });
    const r = await fetch(`${base}/api/mercadopago/oauth/callback?code=oauth-codigo-privado&state=${state}`);
    const pagina = await r.text();
    assert.equal(r.status, 400);
    assert.match(pagina, /recusou o código ou a configuração de retorno/);
    assert.doesNotMatch(pagina, /invalid_grant|oauth-codigo-privado|token-ficticio-do-provedor/);
    assert.deepEqual(ctx.logsOauth, [['callback', 'concessao_invalida']]);
  } finally { await encerrar(ctx.servidor); }
});

test('preferência com split: token do motorista, marketplace_fee e Pix', async () => {
  const ctx = await prepararSplit();
  try {
    assert.equal(ctx.chamadas[0].url, 'https://api.mercadopago.com/users/me');
    const chamada = ctx.chamadas[1];
    assert.equal(chamada.headers.Authorization, `Bearer ${TOKEN_MOTORISTA_MP}`);
    assert.equal(chamada.corpo.marketplace_fee, 4.75);
    assert.equal(chamada.corpo.items[0].unit_price, 25);
    assert.equal(chamada.corpo.payment_methods.default_payment_method_id, 'pix');
    assert.ok(chamada.corpo.payment_methods.excluded_payment_types.some(t => t.id === 'credit_card'));
    assert.ok(!chamada.corpo.payment_methods.excluded_payment_types.some(t => ['bank_transfer', 'account_money'].includes(t.id)));
    assert.equal(chamada.corpo.notification_url, 'https://exemplo-teste.onrender.com/api/pagamentos/webhook?source_news=webhooks&pid=auto1');
    const doc = ctx.store.docs.get('pagamentos/auto1');
    assert.equal(doc.split, true);
    assert.equal(doc.mpCollectorId, '555');
    assert.equal(doc.mpPayerId, '777');
    assert.equal(doc.splitPreferenciaConfirmada, true);
    assert.equal(doc.marketplaceFeeCentavos, 475);
    assert.equal(doc.tarifaEstimadaCentavos, 25);
    assert.equal(doc.motoristaPrevistoCentavos, 2000);
    assert.equal(doc.reconciliacao, 'PENDENTE');
    assert.ok(!JSON.stringify(doc).includes(TOKEN_MOTORISTA_MP));
  } finally { await encerrar(ctx.servidor); }
});

test('split escolhe o OAuth do motorista da carona e calcula os repasses para diferentes valores', async () => {
  for (const [uid, collectorId] of [['mot1', 555], ['mot2', 556]]) {
    for (const valor of [2.50, 20, 39.99]) {
      const documentos = cenario();
      documentos['usuarios/' + uid] = { status: 'ATIVO' };
      Object.assign(documentos['caronas/carona1'], { motoristaUid: uid, valor });
      documentos['solicitacoes_caronas/carona1_pass1'].motoristaUid = uid;
      const ctx = montar({ firestore: criarFirestore(documentos), configOauth: { motoristasTeste: ['555', '556'] },
        configPag: { metodoSplit: 'SALDO', tarifaSaldoBp: 500, urlCheckoutSplit: 'init_point' } });
      const token = 'TEST-ficticio-' + uid;
      await vincular(ctx.oauth, ctx.fila, respostaToken({ user_id: collectorId, access_token: token }), respostaTitular(collectorId), uid);
      const baseCentavos = Math.round(valor * 100);
      const taxaCentavos = Math.floor((baseCentavos * 25 + 50) / 100);
      const totalCentavos = baseCentavos + taxaCentavos;
      const tarifaCentavos = Math.ceil(totalCentavos * 0.05);
      const comissaoCentavos = taxaCentavos - tarifaCentavos;
      ctx.fila.push(respostaTitular(collectorId), respostaPreferenciaSplit({
        collector_id: collectorId, marketplace_fee: comissaoCentavos / 100
      }));
      const base = await iniciar(ctx.servidor);
      try {
        assert.equal((await preferencia(base)).status, 201);
        const enviada = ctx.chamadas.find(c => c.url.endsWith('/checkout/preferences'));
        assert.equal(enviada.headers.Authorization, 'Bearer ' + token);
        assert.equal(enviada.corpo.items[0].unit_price, totalCentavos / 100);
        assert.equal(enviada.corpo.marketplace_fee, comissaoCentavos / 100);
        ctx.fila.push({ status: 200, dados: pagamentoMp({
          collector_id: collectorId, transaction_amount: totalCentavos / 100, payment_method_id: 'account_money',
          fee_details: [
            { type: 'mercadopago_fee', amount: tarifaCentavos / 100 },
            { type: 'application_fee', amount: comissaoCentavos / 100 }
          ], transaction_details: { net_received_amount: valor }
        }) });
        await webhook(base, '987654321');
        const p = ctx.store.docs.get('pagamentos/auto1');
        assert.equal(p.status, 'APROVADO');
        assert.equal(p.reconciliacao, 'CONFERIDA');
        assert.equal(p.liquidoMotoristaCentavos, baseCentavos);
      } finally { await encerrar(ctx.servidor); }
    }
  }
});

test('OAuth verificado autoriza preferência e consulta após emissão e renovação sem depender do prefixo', async () => {
  for (const renovar of [false, true]) {
    const ctx = montar();
    await vincular(ctx.oauth, ctx.fila, respostaToken({
      access_token: 'APP_USR-ficticio-verificado', expires_in: renovar ? 60 : 3600
    }));
    const token = renovar ? 'APP_USR-ficticio-renovado' : 'APP_USR-ficticio-verificado';
    if (renovar) ctx.fila.push(respostaToken({ access_token: token }), respostaTitular());
    ctx.fila.push(respostaTitular(), respostaPreferenciaSplit());
    const base = await iniciar(ctx.servidor);
    try {
      const r = await preferencia(base);
      assert.equal(r.status, 201);
      assert.equal(ctx.chamadas.find(c => c.url.endsWith('/checkout/preferences')).headers.Authorization, 'Bearer ' + token);
      const conta = await ctx.oauth.obterContaMotorista('mot1');
      assert.equal(contaOAuthTesteVerificada(conta), true);
      assert.equal(contaOAuthTesteVerificada({ ...conta, sandboxVerificado: false }), false);
      assert.equal(contaOAuthTesteVerificada({ accessToken: TOKEN_MOTORISTA_MP, collectorId: '555' }), false);
      ctx.fila.push({ status: 200, dados: { paging: { total: 1 }, results: [pagamentoMp()] } });
      const consulta = await fetch(base + '/api/pagamentos/auto1/status', {
        headers: { Authorization: 'Bearer ' + TOKEN_PASSAGEIRO }
      });
      assert.equal((await consulta.json()).status, 'APROVADO');
      assert.equal(ctx.chamadas.find(c => c.url.includes('/v1/payments/search?')).headers.Authorization, 'Bearer ' + token);
    } finally { await encerrar(ctx.servidor); }
  }
});

test('split configura URL explícita na criação e retomada e preserva o valor-base com tarifa SALDO fictícia', async () => {
  for (const campo of ['init_point', 'sandbox_init_point']) {
    const configPag = { urlCheckoutSplit: campo, metodoSplit: 'SALDO', tarifaSaldoBp: 237 };
    const ctx = montar({ configPag });
    await vincular(ctx.oauth, ctx.fila);
    const resposta = respostaPreferenciaSplit({ marketplace_fee: 4.40 });
    ctx.fila.push(respostaTitular(), resposta);
    const base = await iniciar(ctx.servidor);
    try {
      const criada = await preferencia(base);
      assert.equal(criada.status, 201);
      const checkout = await criada.json();
      assert.equal(checkout.checkoutUrl, resposta.dados[campo]);
      const p = ctx.store.docs.get('pagamentos/auto1');
      assert.equal(p.splitCheckoutUrl, campo);
      assert.equal(p.splitMetodo, 'SALDO');
      assert.equal(p.tarifaEstimadaCentavos, 60);
      assert.equal(p.marketplaceFeeCentavos, 440);
      assert.equal(p.motoristaPrevistoCentavos, 2000);
      configPag.urlCheckoutSplit = campo === 'init_point' ? 'sandbox_init_point' : 'init_point';
      ctx.fila.push({ status: 200, dados: { ...resposta.dados, expires: true,
        expiration_date_to: p.checkoutVenceEm.toISOString() } }, pesquisaVazia);
      const retomada = await preferencia(base);
      assert.equal(retomada.status, 200);
      assert.deepEqual(await retomada.json(), checkout);
      assert.equal(ctx.chamadas.filter(c => c.url.endsWith('/checkout/preferences')).length, 1);
      const pagamentoSaldo = pagamentoMp({
        payment_method_id: 'account_money', fee_details: [
          { type: 'mercadopago_fee', amount: 0.60 }, { type: 'application_fee', amount: 4.40 }
        ]
      });
      ctx.fila.push({ status: 200, dados: { ...pagamentoSaldo, live_mode: true } });
      await webhook(base, '987654321');
      assert.equal(ctx.store.docs.get('pagamentos/auto1').status, 'DIVERGENTE');
      ctx.fila.push({ status: 200, dados: pagamentoSaldo });
      await webhook(base, '987654321');
      assert.equal(ctx.store.docs.get('pagamentos/auto1').reconciliacao, 'CONFERIDA');
    } finally { await encerrar(ctx.servidor); }
  }
});

test('split rejeita configuração e URL inseguras inclusive quando init_point está selecionado', async () => {
  for (const campo of ['outro', 'https://checkout.example.test']) {
    const ctx = montar({ configPag: { urlCheckoutSplit: campo } });
    const base = await iniciar(ctx.servidor);
    try {
      assert.equal((await preferencia(base)).status, 503);
      assert.equal(ctx.chamadas.length, 0);
    } finally { await encerrar(ctx.servidor); }
  }
  for (const url of [
    'https://checkout.example.test/?pref_id=pref-split-1',
    'http://www.mercadopago.com.br/?pref_id=pref-split-1',
    'https://credencial@www.mercadopago.com.br/?pref_id=pref-split-1',
    'https://www.mercadopago.com.br:444/?pref_id=pref-split-1',
    'https://www.mercadopago.com.br/?pref_id=outro'
  ]) {
    const ctx = montar({ configPag: { urlCheckoutSplit: 'init_point' } });
    await vincular(ctx.oauth, ctx.fila);
    ctx.fila.push(respostaTitular(), respostaPreferenciaSplit({ init_point: url }));
    const base = await iniciar(ctx.servidor);
    try {
      const r = await preferencia(base);
      assert.equal(r.status, 502);
      assert.equal((await r.json()).checkoutUrl, undefined);
      assert.equal(ctx.store.docs.get('pagamentos/auto1').splitPreferenciaConfirmada, false);
    } finally { await encerrar(ctx.servidor); }
  }
});

const pesquisaVazia = { status: 200, dados: { paging: { total: 0 }, results: [] } };

function consultarPreferencia(ctx) {
  const p = ctx.store.docs.get('pagamentos/auto1');
  return { status: 200, dados: respostaPreferenciaSplit({
    expires: true, expiration_date_to: p.checkoutVenceEm.toISOString()
  }).dados };
}

test('split retoma a preferência legada sem criar outra e distingue cobrança em processamento', async () => {
  const ctx = await prepararSplit();
  try {
    ctx.store.docs.get('pagamentos/auto1').status = 'PENDENTE'; // registros anteriores à distinção
    const status = `${ctx.base}/api/pagamentos/auto1/status`;
    const headers = { Authorization: `Bearer ${TOKEN_PASSAGEIRO}` };
    ctx.fila.push(pesquisaVazia);
    assert.equal((await (await fetch(status, { headers })).json()).status, 'PREFERENCIA_CRIADA');
    ctx.fila.push(consultarPreferencia(ctx), pesquisaVazia);
    const r = await preferencia(ctx.base);
    const dados = await r.json();
    assert.equal(r.status, 200);
    assert.equal(dados.pagamentoId, 'auto1');
    assert.equal(dados.checkoutUrl, sandboxCheckout);
    ctx.fila.push(consultarPreferencia(ctx), { status: 200, dados: {
      paging: { total: 1 }, results: [pagamentoMp({ status: 'pending' })]
    } });
    assert.equal((await preferencia(ctx.base)).status, 409);
    assert.equal(ctx.store.docs.get('pagamentos/auto1').status, 'EM_PROCESSAMENTO');
    ctx.fila.push({ status: 200, dados: pagamentoMp({ status: 'pending' }) });
    assert.equal((await (await fetch(status, { headers })).json()).status, 'PENDENTE');
    assert.equal(ctx.chamadas.filter(c => c.url.endsWith('/checkout/preferences')).length, 1);
  } finally { await encerrar(ctx.servidor); }
});

test('duas reemissões simultâneas após expiração criam uma única preferência nova', async () => {
  const ctx = await prepararSplit();
  let chegou = 0;
  let liberar;
  const barreira = new Promise(resolve => { liberar = resolve; });
  const responder = async url => {
    if (url.includes('/merchant_orders/search')) {
      if (++chegou === 2) liberar();
      await barreira;
      return { status: 200, dados: { total: 0, elements: [] } };
    }
    if (url.includes('/checkout/preferences/pref-split-1')) return consultarPreferencia(ctx);
    if (url.includes('/v1/payments/search')) return pesquisaVazia;
    if (url.endsWith('/users/me')) return respostaTitular();
    return respostaPreferenciaSplit({
      id: 'pref-split-2', external_reference: 'auto2', sandbox_init_point: sandboxCheckout.replace('pref-split-1', 'pref-split-2')
    });
  };
  try {
    ctx.relogio.t += 16 * 60_000;
    ctx.fila.push(...Array(10).fill(responder));
    const resultados = await Promise.all([preferencia(ctx.base), preferencia(ctx.base)]);
    assert.deepEqual(resultados.map(r => r.status).sort(), [201, 409]);
    assert.equal(ctx.chamadas.filter(c => c.url.endsWith('/checkout/preferences')).length, 2);
  } finally { await encerrar(ctx.servidor); }
});

test('preferência expirada só libera outra após duas consultas sem cobrança e dentro do prazo', async () => {
  const ctx = await prepararSplit();
  try {
    ctx.relogio.t += 15 * 60000 + 1;
    ctx.fila.push(consultarPreferencia(ctx), pesquisaVazia);
    assert.equal((await preferencia(ctx.base)).status, 409);
    assert.equal(ctx.store.docs.get('pagamentos/auto1').checkoutReemissaoConfirmadaEm, undefined);
    ctx.relogio.t += 60000;
    ctx.fila.push(consultarPreferencia(ctx), pesquisaVazia, { status: 503, dados: {} });
    assert.equal((await preferencia(ctx.base)).status, 409);
    ctx.fila.push(consultarPreferencia(ctx), pesquisaVazia, { status: 200, dados: { total: 0, elements: [] } },
      respostaTitular(), respostaPreferenciaSplit({
        id: 'pref-split-2', external_reference: 'auto2', sandbox_init_point: sandboxCheckout.replace('pref-split-1', 'pref-split-2')
      }));
    const nova = await preferencia(ctx.base);
    assert.equal(nova.status, 201);
    assert.equal((await nova.json()).pagamentoId, 'auto2');
    assert.equal(ctx.store.docs.get('pagamentos/auto1').status, 'PREFERENCIA_EXPIRADA');
    assert.ok(ctx.store.docs.get('pagamentos/auto1').checkoutReemissaoConfirmadaEm);
    assert.equal(ctx.store.docs.get('pagamentos/auto2').status, 'PREFERENCIA_CRIADA');
    ctx.relogio.t = T0 + 3600_000;
    assert.equal((await preferencia(ctx.base)).status, 409);
    assert.equal(ctx.chamadas.filter(c => c.url.endsWith('/checkout/preferences')).length, 2);
  } finally { await encerrar(ctx.servidor); }
});

test('ordem com pagamento impede reemissão mesmo quando a busca financeira está vazia', async () => {
  const ctx = await prepararSplit();
  try {
    ctx.relogio.t += 16 * 60000;
    ctx.fila.push(consultarPreferencia(ctx), pesquisaVazia, { status: 200, dados: { total: 1, elements: [{
      preference_id: 'pref-split-1', external_reference: 'auto1', payments: [{ id: 987654321 }]
    }] } }, { status: 200, dados: pagamentoMp() });
    assert.equal((await preferencia(ctx.base)).status, 409);
    assert.equal(ctx.store.docs.get('pagamentos/auto1').status, 'APROVADO');
    assert.equal(ctx.chamadas.filter(c => c.url.endsWith('/checkout/preferences')).length, 1);
  } finally { await encerrar(ctx.servidor); }
});

test('split com saldo ou cartão usa a tarifa individual e só concilia o meio selecionado', async () => {
  for (const [metodo, tarifa, comissao, mp] of [
    ['SALDO', 0, 5, { payment_method_id: 'account_money' }],
    ['CARTAO', 200, 4.5, { payment_method_id: 'master', payment_type_id: 'credit_card', installments: 1 }]
  ]) {
    const conf = { metodoSplit: metodo, tarifaCartaoBp: null, tarifaSaldoBp: null };
    const semTarifa = montar({ configPag: conf });
    const base = await iniciar(semTarifa.servidor);
    try {
      assert.equal((await preferencia(base)).status, 503);
      assert.equal(semTarifa.chamadas.length, 0);
    } finally { await encerrar(semTarifa.servidor); }
    const configPag = { ...conf, [metodo === 'SALDO' ? 'tarifaSaldoBp' : 'tarifaCartaoBp']: tarifa };
    const ctx = await prepararSplit({ configPag }, respostaPreferenciaSplit({ marketplace_fee: comissao }));
    try {
      const post = ctx.chamadas.find(c => c.url.endsWith('/checkout/preferences'));
      const meios = post.corpo.payment_methods;
      assert.ok(meios.excluded_payment_types.some(t => t.id === 'bank_transfer'));
      assert.equal(meios.excluded_payment_types.some(t => t.id === 'credit_card'), metodo === 'SALDO');
      if (metodo === 'CARTAO') {
        assert.equal(meios.installments, 1);
        assert.equal(meios.default_installments, 1);
        assert.equal(ctx.store.docs.get('pagamentos/auto1').ambiente, 'TESTE');
      }
      const pagamento = ctx.store.docs.get('pagamentos/auto1');
      assert.equal(pagamento.splitMetodo, metodo);
      assert.equal(pagamento.tarifaEstimadaBp, tarifa);
      assert.equal(post.corpo.marketplace_fee, comissao);
      ctx.fila.push({ status: 200, dados: pagamentoMp() });
      await webhook(ctx.base, '987654321');
      assert.equal(ctx.store.docs.get('pagamentos/auto1').status, 'DIVERGENTE');
      ctx.fila.push({ status: 200, dados: pagamentoMp({ ...mp, fee_details: [
        { type: 'mercadopago_fee', amount: 5 - comissao }, { type: 'application_fee', amount: comissao }
      ] }) });
      await webhook(ctx.base, '987654321');
      assert.equal(ctx.store.docs.get('pagamentos/auto1').reconciliacao, 'CONFERIDA');
    } finally { await encerrar(ctx.servidor); }
  }
});

test('cartão de homologação exige uma parcela, sandbox, comprador autorizado e usa tarifa própria com Pix restrito', async () => {
  for (const [valor, uid, collectorId] of [[2.50, 'mot1', 555], [20, 'mot2', 556], [39.99, 'mot3', 557]]) {
    const documentos = cenario();
    documentos['usuarios/' + uid] = { status: 'ATIVO' };
    Object.assign(documentos['caronas/carona1'], { motoristaUid: uid, valor });
    documentos['solicitacoes_caronas/carona1_pass1'].motoristaUid = uid;
    const ctx = montar({ firestore: criarFirestore(documentos), configOauth: { motoristasTeste: [String(collectorId)] },
      configPag: { metodoSplit: 'CARTAO', tarifaCartaoBp: 237, tarifaSaldoBp: 500, tarifaBp: 99,
        restringirPix: true, urlCheckoutSplit: 'init_point' } });
    await vincular(ctx.oauth, ctx.fila, respostaToken({ user_id: collectorId }), respostaTitular(collectorId), uid);
    const baseCentavos = Math.round(valor * 100);
    const taxaCentavos = Math.floor((baseCentavos * 25 + 50) / 100);
    const totalCentavos = baseCentavos + taxaCentavos;
    const tarifaCentavos = Math.ceil(totalCentavos * 237 / 10000);
    const comissaoCentavos = taxaCentavos - tarifaCentavos;
    const pref = respostaPreferenciaSplit({ collector_id: collectorId, marketplace_fee: comissaoCentavos / 100 });
    ctx.fila.push(respostaTitular(collectorId), pref);
    const base = await iniciar(ctx.servidor);
    try {
      const r = await preferencia(base);
      assert.equal(r.status, 201);
      const checkout = await r.json();
      assert.equal(checkout.checkoutUrl, pref.dados.init_point);
      const post = ctx.chamadas.find(c => c.url.endsWith('/checkout/preferences'));
      assert.equal(post.corpo.marketplace_fee, comissaoCentavos / 100);
      assert.equal(post.corpo.payment_methods.installments, 1);
      assert.equal(post.corpo.payment_methods.default_installments, 1);
      const mp = pagamentoMp({ collector_id: collectorId, transaction_amount: totalCentavos / 100,
        payment_method_id: 'master', payment_type_id: 'credit_card', installments: 1,
        fee_details: [{ type: 'mercadopago_fee', amount: tarifaCentavos / 100 },
          { type: 'application_fee', amount: comissaoCentavos / 100 }],
        transaction_details: { net_received_amount: valor } });
      const registro = ctx.store.docs.get('pagamentos/auto1');
      assert.equal(registro.tarifaEstimadaBp, 237);
      for (const alteracao of [
        { installments: 2 }, { installments: undefined }, { payment_type_id: 'debit_card' },
        { live_mode: true }, { live_mode: undefined }, { payer: { id: 888 } },
        { collector_id: 999 }, { currency_id: 'USD' }
      ]) {
        ctx.fila.push({ status: 200, dados: { ...mp, ...alteracao } });
        await webhook(base, '987654321');
        assert.equal(ctx.store.docs.get('pagamentos/auto1').status, 'DIVERGENTE');
      }
      ctx.store.docs.get('pagamentos/auto1').ambiente = 'PRODUCAO';
      ctx.fila.push({ status: 200, dados: mp });
      await webhook(base, '987654321');
      assert.equal(ctx.store.docs.get('pagamentos/auto1').status, 'DIVERGENTE');
      ctx.store.docs.get('pagamentos/auto1').ambiente = 'TESTE';
      ctx.fila.push({ status: 200, dados: mp });
      await webhook(base, '987654321');
      const aprovado = ctx.store.docs.get('pagamentos/auto1');
      assert.equal(aprovado.status, 'APROVADO');
      assert.equal(aprovado.reconciliacao, 'CONFERIDA');
      assert.equal(aprovado.liquidoMotoristaCentavos, baseCentavos);
      assert.equal((await preferencia(base)).status, 409);
      assert.equal(ctx.chamadas.filter(c => c.url.endsWith('/checkout/preferences')).length, 1);
    } finally { await encerrar(ctx.servidor); }
  }
});

test('preferência: split desligado mantém o fluxo atual com o token da plataforma', async () => {
  const ctx = montar({ configPag: { splitAtivo: false } });
  const base = await iniciar(ctx.servidor);
  try {
    ctx.fila.push({ status: 200, dados: { id: 'pref-1', init_point: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref-1' } });
    assert.equal((await preferencia(base)).status, 201);
    assert.equal(ctx.chamadas[0].headers.Authorization, 'Bearer TEST-TOKEN-PLATAFORMA');
    assert.equal(ctx.chamadas[0].corpo.marketplace_fee, undefined);
    assert.equal(ctx.chamadas[0].corpo.payment_methods, undefined);
    assert.equal(ctx.chamadas[0].corpo.notification_url, 'https://exemplo-teste.onrender.com/api/pagamentos/webhook?source_news=webhooks');
    assert.equal(ctx.store.docs.get('pagamentos/auto1').split, false);
  } finally { await encerrar(ctx.servidor); }
});

test('preferência com split: motorista sem conta vinculada e configuração incompleta', async () => {
  const sem = montar();
  const baseSem = await iniciar(sem.servidor);
  try {
    const r = await preferencia(baseSem);
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /vinculou/);
    assert.equal(sem.chamadas.length, 0);
    assert.equal(sem.store.docs.has('pagamentos/auto1'), false);
  } finally { await encerrar(sem.servidor); }
  const semTarifa = montar({ configPag: { tarifaBp: null } });
  const baseTarifa = await iniciar(semTarifa.servidor);
  try {
    assert.equal((await preferencia(baseTarifa)).status, 503);
    assert.equal(semTarifa.chamadas.length, 0);
  } finally { await encerrar(semTarifa.servidor); }
});

test('split bloqueia comprador, credencial, identidade e configuração inválidas antes de criar preferência', async () => {
  for (const [configPag, token, titular, status, consultas, revogarSandbox] of [
    [{ compradoresSplit: new Map() }, {}, 555, 503, 0],
    [{ compradoresSplit: new Map([['outro', '777']]) }, {}, 555, 403, 0],
    [{ compradoresSplit: new Map([['pass1', '999']]) }, {}, 555, 403, 0],
    [{ compradoresSplit: new Map([['pass1', '555']]), testeCompradores: ['555'] }, {}, 555, 403, 0],
    [{ restringirPix: false }, {}, 555, 503, 0],
    [{}, {}, 555, 409, 0, true],
    [{}, {}, 999, 403, 1]
  ]) {
    const ctx = montar({ configPag });
    await vincular(ctx.oauth, ctx.fila, respostaToken(token));
    if (revogarSandbox) ctx.bancoOauth.prepare('UPDATE mp_contas SET sandbox_verificado=0').run();
    ctx.chamadas.length = 0;
    ctx.fila.push(respostaTitular(titular));
    const base = await iniciar(ctx.servidor);
    try {
      assert.equal((await preferencia(base, { payerId: '777', passageiroUid: 'outro', split: false })).status, status);
      assert.equal(ctx.chamadas.length, consultas);
      assert.equal(ctx.store.docs.has('pagamentos/auto1'), false);
      assert.ok(ctx.chamadas.every(c => c.url.endsWith('/users/me')));
    } finally { await encerrar(ctx.servidor); }
  }
});

test('split não entrega URL de produção, de outra preferência ou de preferência sem comissão confirmada', async () => {
  for (const extra of [
    { sandbox_init_point: null },
    { sandbox_init_point: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref-split-1' },
    { sandbox_init_point: sandboxCheckout.replace('pref-split-1', 'preferencia-alheia') },
    { marketplace_fee: 0 },
    { collector_id: 999 },
    { external_reference: 'outro' }
  ]) {
    const ctx = montar();
    await vincular(ctx.oauth, ctx.fila);
    ctx.chamadas.length = 0;
    ctx.fila.push(respostaTitular(), respostaPreferenciaSplit(extra));
    const base = await iniciar(ctx.servidor);
    try {
      const r = await preferencia(base);
      assert.equal(r.status, 502);
      assert.equal((await r.json()).checkoutUrl, undefined);
      const p = ctx.store.docs.get('pagamentos/auto1');
      assert.equal(p.split, true);
      assert.equal(p.splitPreferenciaConfirmada, false);
      assert.equal(p.mpPreferenceId, 'pref-split-1');
      const criacoes = ctx.chamadas.filter(c => c.url.endsWith('/checkout/preferences'));
      assert.equal(criacoes.length, 1);
      assert.equal(criacoes[0].headers.Authorization, `Bearer ${TOKEN_MOTORISTA_MP}`);
    } finally { await encerrar(ctx.servidor); }
  }
});

test('preferência com split: falha ambígua registra a tentativa e carona expirada/concluída é bloqueada', async () => {
  const ctx = montar();
  await vincular(ctx.oauth, ctx.fila);
  ctx.fila.length = 0;
  const base = await iniciar(ctx.servidor);
  try {
    ctx.fila.push(respostaTitular(), { status: 500, dados: {} });
    assert.equal((await preferencia(base)).status, 502);
    assert.equal(ctx.store.docs.get('pagamentos/auto1').status, 'DIVERGENTE');

    // Regras atuais do ciclo de vida das caronas: carona concluída ou expirada não aceita pagamento
    ctx.store.docs.set('caronas/carona1', { motoristaUid: 'mot1', valor: 20, status: 'CONCLUIDA', dataHoraSaida: new Date(T0 - 7200_000) });
    assert.equal((await preferencia(base)).status, 409);
  } finally { await encerrar(ctx.servidor); }
});

test('webhook com split: aprova pela API, concilia o repasse e ignora duplicados', async () => {
  const ctx = await prepararSplit();
  try {
    ctx.fila.push({ status: 200, dados: pagamentoMp() });
    const r = await webhook(ctx.base, '987654321');
    assert.equal(r.status, 200);
    assert.equal((await r.json()).resultado, 'APROVADO');
    assert.equal(ctx.chamadas.at(-1).headers.Authorization, `Bearer ${TOKEN_MOTORISTA_MP}`);
    const doc = ctx.store.docs.get('pagamentos/auto1');
    assert.equal(doc.status, 'APROVADO');
    assert.equal(doc.reconciliacao, 'CONFERIDA');
    assert.equal(doc.liquidoMotoristaCentavos, 2000);
    assert.equal(doc.tarifaRealCentavos, 25);
    assert.equal(doc.comissaoRealCentavos, 475);
    assert.equal(doc.divergenciaFinanceira, false);
    const aprovadoEm = doc.aprovadoEm;
    ctx.fila.push({ status: 200, dados: pagamentoMp() });
    const repetido = await webhook(ctx.base, '987654321');
    assert.equal((await repetido.json()).resultado, 'ja_aprovado');
    assert.deepEqual(ctx.store.docs.get('pagamentos/auto1').aprovadoEm, aprovadoEm);
  } finally { await encerrar(ctx.servidor); }
});

test('reembolso split: confirma devolução parcial e solicita só o saldo com o token do motorista', async () => {
  const ctx = await prepararSplit({ configPag: { reembolsosAtivos: true } });
  try {
    const { store, chamadas, fila, tratar } = ctx;
    fila.push({ status: 200, dados: pagamentoMp() });
    assert.equal((await webhook(ctx.base, '987654321')).status, 200);
    const p = store.docs.get('pagamentos/auto1');
    const carona = store.docs.get('caronas/carona1');
    carona.status = 'CANCELADA';
    Object.assign(p, agendarReembolso(p, carona, new Date(ctx.relogio.t)));
    const parcial = { id: 9876, payment_id: 987654321, amount: 5, status: 'approved' };
    const restante = { id: 9877, payment_id: 987654321, amount: 20, status: 'approved' };
    const mp = { status: 200, dados: pagamentoMp({ transaction_amount_refunded: 5 }) };
    const antes = { status: 200, dados: [parcial] };
    fila.push(mp, respostaTitular(), antes, { status: 400, dados: {} }, antes);
    await tratar.varrerReembolsos();
    const recusado = store.docs.get('pagamentos/auto1').reembolso;
    assert.equal(recusado.status, 'REEMBOLSO_FALHOU');
    assert.equal(recusado.valorDevolvidoCentavos, 500);
    assert.equal(recusado.podeTentar, true);
    assert.equal(recusado.ultimoResultado, 'RECUSA_DO_PROVEDOR_VERIFIQUE_SALDO_E_PRAZO');
    fila.push(mp, respostaTitular(), antes, { status: 201, dados: restante }, { status: 200, dados: [parcial, restante] });
    const repetido = await tratar.tentarReembolso('auto1', 'admin-teste');
    assert.equal(repetido.status, 'REEMBOLSADO');
    assert.equal(repetido.valorDevolvidoCentavos, 2500);
    assert.equal(store.docs.get('pagamentos/auto1').status, 'APROVADO');
    await tratar.varrerReembolsos();
    const posts = chamadas.filter(c => c.metodo === 'POST' && c.url.endsWith('/refunds'));
    assert.equal(posts.length, 2);
    for (const c of posts) {
      assert.deepEqual(c.corpo, { amount: 20 });
      assert.equal(c.headers.Authorization, 'Bearer ' + TOKEN_MOTORISTA_MP);
      assert.equal(c.headers['X-Idempotency-Key'], recusado.chave);
    }
    assert.ok(recusado.chave);
  } finally { await encerrar(ctx.servidor); }
});

test('aprovação tardia de reserva removida entra na fila sem encerrar a viagem em andamento', async () => {
  const ctx = await prepararSplit({ configPag: { reembolsosAtivos: true } });
  try {
    const { store, fila, tratar } = ctx;
    const carona = store.docs.get('caronas/carona1');
    Object.assign(carona, { status: 'EM_ANDAMENTO', iniciadaEm: new Date(T0) });
    Object.assign(store.docs.get('solicitacoes_caronas/carona1_pass1'), {
      status: 'CANCELADA', statusAnterior: 'ACEITA', motivoEncerramento: 'RESERVA_NAO_PAGA'
    });
    fila.push({ status: 200, dados: pagamentoMp() });
    assert.equal((await webhook(ctx.base, '987654321')).status, 200);
    const p = store.docs.get('pagamentos/auto1');
    assert.equal(p.reembolso.status, 'REEMBOLSO_PENDENTE');
    const refund = { id: 9877, payment_id: 987654321, amount: 25, status: 'approved' };
    fila.push({ status: 200, dados: pagamentoMp() }, respostaTitular(), { status: 200, dados: [] },
      { status: 201, dados: refund }, { status: 200, dados: [refund] });
    await tratar.varrerReembolsos();
    assert.equal(store.docs.get('pagamentos/auto1').reembolso.status, 'REEMBOLSADO');
    assert.equal(store.docs.get('caronas/carona1').status, 'EM_ANDAMENTO');
    assert.equal(store.docs.get('solicitacoes_caronas/carona1_pass1').status, 'CANCELADA');
  } finally { await encerrar(ctx.servidor); }
});

test('webhook com split: líquido menor que o prometido gera divergência financeira', async () => {
  const ctx = await prepararSplit();
  try {
    ctx.fila.push({ status: 200, dados: pagamentoMp({ transaction_details: { net_received_amount: 19 } }) });
    await webhook(ctx.base, '987654321');
    const doc = ctx.store.docs.get('pagamentos/auto1');
    assert.equal(doc.status, 'APROVADO');
    assert.equal(doc.reconciliacao, 'DIVERGENTE');
    assert.equal(doc.divergenciaFinanceira, true);
    assert.equal(doc.diferencaMotoristaCentavos, -100);
  } finally { await encerrar(ctx.servidor); }
});

test('webhook com split: sem fee_details a conferência fica indisponível e é completada depois', async () => {
  const ctx = await prepararSplit();
  try {
    ctx.fila.push({ status: 200, dados: pagamentoMp({ fee_details: [], transaction_details: {} }) });
    await webhook(ctx.base, '987654321');
    assert.equal(ctx.store.docs.get('pagamentos/auto1').reconciliacao, 'INDISPONIVEL');
    ctx.fila.push({ status: 200, dados: pagamentoMp() });
    const status = await fetch(`${ctx.base}/api/pagamentos/auto1/status`, { headers: { Authorization: `Bearer ${TOKEN_PASSAGEIRO}` } });
    assert.equal(status.status, 200);
    const doc = ctx.store.docs.get('pagamentos/auto1');
    assert.equal(doc.status, 'APROVADO');
    assert.equal(doc.reconciliacao, 'CONFERIDA');
  } finally { await encerrar(ctx.servidor); }
});

test('split somente aprova Pix sandbox do comprador esperado e exige o contexto do motorista no webhook', async () => {
  for (const dados of [{ payer: { id: 888 } }, { payer: null }, { live_mode: true }, { live_mode: undefined }, { payment_method_id: 'account_money' }]) {
    const ctx = await prepararSplit();
    try {
      ctx.fila.push({ status: 200, dados: pagamentoMp(dados) });
      await webhook(ctx.base, '987654321');
      assert.equal(ctx.store.docs.get('pagamentos/auto1').status, 'DIVERGENTE');
    } finally { await encerrar(ctx.servidor); }
  }
  const ctx = await prepararSplit();
  try {
    const antes = ctx.chamadas.length;
    assert.equal((await (await webhook(ctx.base, '987654321', 'inexistente')).json()).ignorado, 'referencia_split_invalida');
    assert.equal(ctx.chamadas.length, antes);
    ctx.fila.push({ status: 200, dados: pagamentoMp() });
    assert.equal((await (await webhook(ctx.base, '987654321', '')).json()).ignorado, 'referencia_split_invalida');
    ctx.fila.push({ status: 200, dados: pagamentoMp({ external_reference: 'outro' }) });
    assert.equal((await (await webhook(ctx.base, '987654321')).json()).ignorado, 'referencia_split_invalida');
    assert.equal(ctx.store.docs.get('pagamentos/auto1').status, 'PREFERENCIA_CRIADA');
  } finally { await encerrar(ctx.servidor); }
});

test('webhook com split: recebedor diferente, recusado, pendente e falhas do Mercado Pago', async () => {
  const outroColetor = await prepararSplit();
  try {
    outroColetor.fila.push({ status: 200, dados: pagamentoMp({ collector_id: 999 }) });
    await webhook(outroColetor.base, '987654321');
    assert.equal(outroColetor.store.docs.get('pagamentos/auto1').status, 'DIVERGENTE');
  } finally { await encerrar(outroColetor.servidor); }

  const recusado = await prepararSplit();
  try {
    recusado.fila.push({ status: 200, dados: pagamentoMp({ status: 'rejected', fee_details: [], transaction_details: {} }) });
    await webhook(recusado.base, '987654321');
    assert.equal(recusado.store.docs.get('pagamentos/auto1').status, 'RECUSADO');
  } finally { await encerrar(recusado.servidor); }

  const pendente = await prepararSplit();
  try {
    pendente.fila.push({ status: 200, dados: pagamentoMp({ status: 'pending', fee_details: [], transaction_details: {} }) });
    await webhook(pendente.base, '987654321');
    const doc = pendente.store.docs.get('pagamentos/auto1');
    assert.equal(doc.status, 'EM_PROCESSAMENTO');
    assert.equal(doc.reconciliacao, 'PENDENTE');
  } finally { await encerrar(pendente.servidor); }

  const fora = await prepararSplit();
  try {
    fora.fila.push({ status: 500, dados: {} });
    assert.equal((await webhook(fora.base, '987654321')).status, 502);
    assert.equal(fora.store.docs.get('pagamentos/auto1').status, 'PREFERENCIA_CRIADA');
    fora.fila.push({ erroRede: true });
    assert.equal((await webhook(fora.base, '987654321')).status, 502);
  } finally { await encerrar(fora.servidor); }
});

test('painel: linha financeira separa estimado e conferido sem expor identificadores de conta', () => {
  const linha = montarPagamento('auto1', {
    caronaId: 'carona1', status: 'APROVADO', split: true, somentePix: true, valorBaseCentavos: 2000, taxaCentavos: 500, totalCentavos: 2500,
    tarifaEstimadaCentavos: 25, marketplaceFeeCentavos: 475, motoristaPrevistoCentavos: 2000, reconciliacao: 'CONFERIDA',
    tarifaRealCentavos: 25, comissaoRealCentavos: 475, liquidoMotoristaCentavos: 2000, passageiroUid: 'pass1', motoristaUid: 'mot1', mpCollectorId: '555'
  });
  assert.equal(linha.totalCentavos, 2500);
  assert.equal(linha.liquidoMotoristaCentavos, 2000);
  assert.equal(linha.passageiroUid, undefined);
  assert.equal(linha.motoristaUid, undefined);
  assert.equal(linha.mpCollectorId, undefined);
  assert.equal(montarPagamento('x', null), null);
});

test('endpoint administrativo /api/pagamentos-admin: exige sessão de administrador, é somente leitura e oculta dados sensíveis', async () => {
  sqliteAdmin.prepare('INSERT OR IGNORE INTO admins VALUES(99,?,?,?)').run(
    'finadmin@example.com',
    'fin-salt',
    scryptSync('FinAdminPassword123', 'fin-salt', 64).toString('hex')
  );
  const base = await iniciar(servidorAdmin);
  try {
    assert.equal((await fetch(`${base}/api/pagamentos-admin`)).status, 401);
    assert.equal((await fetch(`${base}/api/pagamentos-admin`, { method: 'PUT' })).status, 405);

    const login = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'finadmin@example.com', password: 'FinAdminPassword123' })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const rotaReembolso = `${base}/api/pagamentos-admin/pag1/reembolso/tentar`;
    const tentar = headers => fetch(rotaReembolso, { method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers }, body: '{}' });
    assert.equal((await tentar({})).status, 401);
    assert.equal((await tentar({ cookie, 'sec-fetch-site': 'cross-site' })).status, 403);
    const conferir = headers => fetch(rotaReembolso.replace('/tentar', '/conferir'), { method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers }, body: '{}' });
    assert.equal((await conferir({})).status, 401);
    assert.equal((await conferir({ cookie, 'sec-fetch-site': 'cross-site' })).status, 403);
    const { tratarPagamentos } = await import('../pagamentos.js');
    const habilitados = tratarPagamentos.reembolsosHabilitados;
    const tentativaOriginal = tratarPagamentos.tentarReembolso;
    const conferenciaOriginal = tratarPagamentos.conferirReembolso;
    try {
      tratarPagamentos.reembolsosHabilitados = () => false;
      assert.equal((await tentar({ cookie })).status, 409);
      tratarPagamentos.reembolsosHabilitados = () => true;
      tratarPagamentos.tentarReembolso = async (id, autor) => {
        assert.equal(id, 'pag1');
        assert.equal(autor, 'finadmin@example.com');
        return { status: 'REEMBOLSO_EM_PROCESSAMENTO', ultimoResultado: 'AGUARDANDO_MERCADO_PAGO' };
      };
      assert.equal((await tentar({ cookie })).status, 200);
      tratarPagamentos.tentarReembolso = () => assert.fail('Conferência não pode solicitar devolução');
      tratarPagamentos.conferirReembolso = async (id, autor) => {
        assert.equal(id, 'pag1');
        assert.equal(autor, 'finadmin@example.com');
        return { status: 'REEMBOLSO_FALHOU', ultimoResultado: 'REEMBOLSO_NAO_AUTORIZADO', valorDevolvidoCentavos: 0 };
      };
      assert.equal((await (await conferir({ cookie })).json()).reembolso.valorDevolvidoCentavos, 0);
      const acoes = sqliteAdmin.prepare('SELECT action FROM audit WHERE target = ?').all('pag1');
      assert.ok(acoes.some(a => a.action === 'nova tentativa de reembolso solicitada'));
    } finally {
      tratarPagamentos.reembolsosHabilitados = habilitados;
      tratarPagamentos.tentarReembolso = tentativaOriginal;
      tratarPagamentos.conferirReembolso = conferenciaOriginal;
    }

    // Mesmo autenticado, POST em /api/pagamentos-admin não é permitido (somente leitura GET)
    assert.equal((await fetch(`${base}/api/pagamentos-admin`, {
      method: 'POST',
      headers: { cookie, 'Content-Type': 'application/json' },
      body: '{}'
    })).status, 404);

    const fakeDocs = new Map([
      ['pagamentos/pag1', {
        caronaId: 'carona1', status: 'APROVADO', mpStatus: 'approved', ambiente: 'TESTE',
        split: true, somentePix: true, valorBaseCentavos: 2000, taxaCentavos: 500, totalCentavos: 2500,
        tarifaEstimadaCentavos: 25, tarifaEstimadaBp: 99, marketplaceFeeCentavos: 475, motoristaPrevistoCentavos: 2000,
        reconciliacao: 'CONFERIDA', tarifaRealCentavos: 25, comissaoRealCentavos: 475, liquidoMotoristaCentavos: 2000,
        diferencaMotoristaCentavos: 0, divergenciaFinanceira: false,
        reembolso: { status: 'REEMBOLSO_FALHOU', chave: 'CHAVE-IDEMPOTENTE-PRIVADA', podeTentar: true,
          intervencao: true, motivo: 'Carona não iniciada', valorPrevistoCentavos: 2500 },
        passageiroUid: 'uid-secreto-passageiro', motoristaUid: 'uid-secreto-motorista', mpCollectorId: '999888',
        access_token: 'TOKEN-SECRETO-NAO-VAZAR', criadoEm: new Date('2026-11-18T10:00:00.000Z')
      }]
    ]);
    definirProvedorParaTeste(async () => ({
      collection(nome) {
        assert.equal(nome, 'pagamentos');
        const c = {
          orderBy() { return c; },
          limit() { return c; },
          async get() {
            return {
              docs: [...fakeDocs.entries()].map(([k, v]) => ({ id: k.split('/')[1], data: () => ({ ...v }) }))
            };
          }
        };
        return c;
      }
    }));

    const r = await fetch(`${base}/api/pagamentos-admin`, { headers: { cookie } });
    assert.equal(r.status, 200);
    const corpo = await r.json();
    assert.equal(corpo.disponivel, true);
    assert.equal(corpo.pagamentos.length, 1);
    assert.equal(corpo.pagamentos[0].id, 'pag1');
    assert.equal(corpo.pagamentos[0].totalCentavos, 2500);
    assert.equal(corpo.pagamentos[0].tarifaEstimadaCentavos, 25);
    assert.equal(corpo.pagamentos[0].liquidoMotoristaCentavos, 2000);
    const bruto = JSON.stringify(corpo);
    assert.equal(corpo.pagamentos[0].reembolso.status, 'REEMBOLSO_FALHOU');
    assert.equal(corpo.reembolsos[0].id, 'pag1');
    assert.doesNotMatch(bruto, /uid-secreto-passageiro|uid-secreto-motorista|999888|TOKEN-SECRETO-NAO-VAZAR|CHAVE-IDEMPOTENTE-PRIVADA/);
  } finally {
    definirProvedorParaTeste(null);
    await encerrar(servidorAdmin);
    sqliteAdmin.close();
    rmSync(tempSplit, { recursive: true, force: true });
  }
});

const TOKEN_MKT_FICTICIO = 'APP_USR-marketplace-ficticio-teste';
const TOKEN_MOT_FICTICIO = 'APP_USR-motorista-ficticio-teste';
const respostaClientCreds = (extra = {}) => ({
  status: 200,
  dados: { access_token: TOKEN_MKT_FICTICIO, user_id: 3887138532, live_mode: true, ...extra }
});
const respostaPerfilTeste = (id, extra = {}) => ({
  status: 200,
  dados: { id, site_id: 'MLB', tags: ['user_product_seller', 'test_user', 'normal'], ...extra }
});
const respostaOauthFicticio = (extra = {}) => ({
  status: 200,
  dados: {
    access_token: TOKEN_MOT_FICTICIO,
    refresh_token: REFRESH_MOTORISTA_MP,
    user_id: 3796774566,
    expires_in: 15552000,
    live_mode: true,
    ...extra
  }
});

function montarFicticio({ configOauth = {}, configPag = {}, bancoOauth = new DatabaseSync(':memory:'), firestore } = {}) {
  return montar({
    bancoOauth,
    firestore,
    configOauth: {
      clientId: '6537436410616802',
      modoTeste: 'CONTAS_FICTICIAS',
      marketplacesTeste: ['3887138532'],
      motoristasTeste: ['3796774566'],
      ...configOauth
    },
    configPag: {
      oauthModoTeste: 'CONTAS_FICTICIAS',
      clientId: '6537436410616802',
      testeMarketplaces: ['3887138532'],
      compradoresSplit: new Map([['pass1', '3797087942']]),
      testeCompradores: ['3797087942'],
      metodoSplit: 'SALDO',
      tarifaSaldoBp: 500,
      urlCheckoutSplit: 'init_point',
      restringirPix: true,
      ...configPag
    }
  });
}

async function vincularFicticio(ctx, {
  tokenOauth = respostaOauthFicticio(),
  perfilMkt = respostaPerfilTeste(3887138532),
  perfilMot = respostaPerfilTeste(3796774566),
  uid = 'mot1'
} = {}) {
  ctx.fila.push(respostaClientCreds(), perfilMkt);
  const url = new URL(await ctx.oauth.iniciar(uid));
  ctx.fila.push(respostaClientCreds(), perfilMkt, tokenOauth, perfilMot);
  return ctx.oauth.concluir('codigo-ficticio-1', url.searchParams.get('state'));
}

async function cancelamentoPagoComSaldo() {
  const ctx = montarFicticio({ configPag: { reembolsosAtivos: true } });
  await vincularFicticio(ctx);
  ctx.chamadas.length = 0;
  const mp = pagamentoMp({ live_mode: true, collector_id: 3796774566, payer: { id: 3797087942 },
    payment_method_id: 'account_money' });
  ctx.store.docs.set('pagamentos/auto1', {
    ambiente: 'TESTE', status: 'APROVADO', split: true, splitModoTeste: 'CONTAS_FICTICIAS', splitMetodo: 'SALDO',
    splitIsolamentoFicticioConfirmado: true, splitPreferenciaConfirmada: true, reconciliacao: 'CONFERIDA',
    caronaId: 'carona1', motoristaUid: 'mot1', passageiroUid: 'pass1', solicitacaoId: 'carona1_pass1',
    mpPaymentId: String(mp.id), mpCollectorId: '3796774566', mpPayerId: '3797087942', mpMarketplaceId: '3887138532',
    mpClientId: '6537436410616802', totalCentavos: 2500, valorBaseCentavos: 2000
  });
  const caronas = criarServicoCaronas({ firestore: () => ctx.store, agoraMs: () => ctx.relogio.t,
    serverTimestamp: () => new Date(ctx.relogio.t) });
  const cancelada = await caronas.cancelar('mot1', 'carona1', 'Cancelamento de teste pelo motorista');
  assert.equal(cancelada.solicitacoesCanceladas, 1);
  const registro = () => ctx.store.docs.get('pagamentos/auto1');
  assert.equal(registro().reembolso.status, 'REEMBOLSO_PENDENTE');
  const leitura = (refunds, original = mp) => [
    { status: 200, dados: original }, respostaPerfilTeste(3796774566), { status: 200, dados: refunds }
  ];
  return { ctx, mp, registro, leitura };
}

test('cancelamento com SALDO: 401 agenda apenas leituras e concilia devolução parcial e integral sem duplicidade', async () => {
  const { ctx, mp, registro, leitura } = await cancelamentoPagoComSaldo();
  const base = await iniciar(ctx.servidor);
  try {
    ctx.fila.push(...leitura([]), { status: 401, dados: { error: 'unauthorized', cause: [{ code: 7 }] } });
    await Promise.all([ctx.tratar.varrerReembolsos(), ctx.tratar.varrerReembolsos()]);
    const p = registro();
    assert.equal(p.reembolso.ultimoResultado, 'REEMBOLSO_NAO_AUTORIZADO');
    assert.equal(p.reembolso.podeTentar, false);
    assert.equal(p.reembolso.valorDevolvidoCentavos, 0);
    assert.ok(p.reembolsoProximaEm > new Date(ctx.relogio.t));
    assert.equal(await ctx.tratar.tentarReembolso('auto1', 'admin'), null);
    const tentativa = ctx.store.docs.get('pagamentos/auto1/tentativas_reembolso/1');
    assert.deepEqual(tentativa.provedorCausasCodigos, ['7']);
    const linha = montarPagamento('auto1', p);
    assert.equal(linha.pagamentoDevolucaoMp, String(mp.id));
    assert.equal(linha.vendedorDevolucaoMp, String(mp.collector_id));
    ctx.relogio.t = p.reembolsoProximaEm.getTime();
    ctx.fila.push({ erroRede: true });
    await ctx.tratar.varrerReembolsos();
    assert.equal(registro().reembolso.somenteConsulta, true);
    assert.ok(registro().reembolsoProximaEm > new Date(ctx.relogio.t));
    const parcial = { id: 711, payment_id: mp.id, amount: 5, status: 'approved' };
    ctx.fila.push(...leitura([parcial]));
    const r = await ctx.tratar.conferirReembolso('auto1', 'admin');
    assert.equal(r.valorDevolvidoCentavos, 500);
    assert.deepEqual(r.operacoesConfirmadas, ['711']);
    const pendente = { id: 712, payment_id: mp.id, amount: 20, status: 'pending' };
    ctx.relogio.t = registro().reembolsoProximaEm.getTime();
    ctx.fila.push(...leitura([parcial, pendente]));
    await ctx.tratar.varrerReembolsos();
    assert.equal(registro().reembolso.status, 'REEMBOLSO_EM_PROCESSAMENTO');
    assert.equal(registro().reembolso.valorDevolvidoCentavos, 500);
    // O webhook é um aviso. Só os GETs autenticados com o OAuth do vendedor confirmam o total.
    const devolvido = { ...mp, status: 'refunded', transaction_amount_refunded: 25 };
    ctx.fila.push({ status: 200, dados: devolvido }, ...leitura([parcial, { ...pendente, status: 'approved' }], devolvido));
    const aviso = await webhook(base, String(mp.id));
    assert.equal(aviso.status, 200);
    assert.equal((await aviso.json()).resultado, 'REEMBOLSADO');
    assert.equal(registro().reembolso.status, 'REEMBOLSADO');
    assert.deepEqual(registro().reembolso.operacoesConfirmadas, ['711', '712']);
    assert.equal(registro().reembolso.valorDevolvidoCentavos, 2500);
    assert.equal(registro().reembolsoProximaEm, null);
    const status = await fetch(base + '/api/pagamentos/auto1/status', { headers: { Authorization: 'Bearer ' + TOKEN_PASSAGEIRO } });
    assert.equal((await status.json()).reembolso.status, 'REEMBOLSADO');
    const posts = ctx.chamadas.filter(c => c.metodo === 'POST' && c.url.endsWith('/refunds'));
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].corpo, {});
    assert.ok(posts[0].headers['X-Idempotency-Key']);
    assert.equal(posts[0].headers.Authorization, 'Bearer ' + TOKEN_MOT_FICTICIO);
    assert.equal(ctx.fila.length, 0);
  } finally { await encerrar(ctx.servidor); ctx.bancoOauth.close(); }
});

test('recusa 401 legada no histórico: até o botão antigo confere por GET e volta a acompanhar a devolução externa', async () => {
  const { ctx, registro, leitura, mp } = await cancelamentoPagoComSaldo();
  try {
    const p = registro();
    Object.assign(p.reembolso, { status: 'REEMBOLSO_FALHOU', podeTentar: true, tentativas: 2,
      ultimoResultado: 'RECUSA_DO_PROVEDOR_VERIFIQUE_SALDO_E_PRAZO' });
    p.reembolsoProximaEm = null;
    ctx.store.docs.set('pagamentos/auto1/tentativas_reembolso/1', { provedorHttpStatus: 401, provedorCausasCodigos: ['7'] });
    ctx.store.docs.set('pagamentos/auto1/tentativas_reembolso/2', { modo: 'consulta' });
    ctx.fila.push(...leitura([]));
    const resultado = await ctx.tratar.tentarReembolso('auto1', 'admin');
    assert.equal(resultado.somenteConsulta, true);
    assert.equal(resultado.valorDevolvidoCentavos, 0);
    ctx.relogio.t = registro().reembolsoProximaEm.getTime();
    ctx.fila.push(...leitura([{ id: 713, payment_id: mp.id, amount: 25, status: 'approved' }]));
    await ctx.tratar.varrerReembolsos();
    assert.equal(registro().reembolso.status, 'REEMBOLSADO');
    assert.equal(ctx.chamadas.filter(c => c.metodo === 'POST').length, 0);
  } finally { ctx.bancoOauth.close(); }
});

test('oauth contas fictícias: confirma Marketplace test_user, gera/renova APP_USR sem test_token e isola da aplicação anterior', async () => {
  const bancoOauth = new DatabaseSync(':memory:');
  try {
    // Primeiro cria um vínculo legado (sandbox / aplicação anterior) no mesmo SQLite.
    const legado = montar({ bancoOauth, configOauth: { clientId: '5816274879284539', motoristasTeste: ['3796774566'] } });
    await vincular(legado.oauth, legado.fila, respostaToken({ user_id: 3796774566 }), respostaTitular(3796774566));
    assert.equal(await legado.oauth.vinculado('mot1'), true);

    // Ao trocar para a nova aplicação 6537436410616802 em CONTAS_FICTICIAS, o vínculo anterior NÃO é reutilizado.
    const ctx = montarFicticio({ bancoOauth });
    assert.equal(await ctx.oauth.vinculado('mot1'), false);
    assert.equal(await ctx.oauth.obterContaMotorista('mot1'), null);

    // Novo vínculo OAuth envia authorization_code sem test_token e confirma Marketplace + motorista test_user.
    await vincularFicticio(ctx, { tokenOauth: respostaOauthFicticio({ expires_in: 60 }) });
    const troca = ctx.chamadas.find(c => c.corpo?.grant_type === 'authorization_code');
    assert.equal(troca.corpo.client_id, '6537436410616802');
    assert.equal(troca.corpo.test_token, undefined);
    assert.equal(await ctx.oauth.vinculado('mot1'), true);

    // Renovação revalida Marketplace e motorista test_user e mantém client_id/marketplace_id.
    ctx.fila.push(
      respostaClientCreds(),
      respostaPerfilTeste(3887138532),
      respostaOauthFicticio({ access_token: 'APP_USR-motorista-renovado', refresh_token: 'TG-refresh-ficticio-2', expires_in: 15552000 }),
      respostaPerfilTeste(3796774566)
    );
    const conta = await ctx.oauth.obterContaMotorista('mot1');
    assert.equal(conta.accessToken, 'APP_USR-motorista-renovado');
    assert.equal(conta.collectorId, '3796774566');
    assert.equal(conta.marketplaceId, '3887138532');
    assert.equal(conta.clientId, '6537436410616802');
    assert.equal(conta.modoTeste, 'CONTAS_FICTICIAS');
    assert.equal(contaOAuthFicticiaVerificada(conta), true);

    // Trocar novamente o clientId invalida o token salvo sem reutilizá-lo.
    const outraApp = montarFicticio({ bancoOauth, configOauth: { clientId: '9999999999999999' } });
    assert.equal(await outraApp.oauth.vinculado('mot1'), false);
    assert.equal(await outraApp.oauth.obterContaMotorista('mot1'), null);
  } finally { bancoOauth.close(); }
});

test('oauth contas fictícias: bloqueia Marketplace real, motorista real, contas repetidas ou modo inválido', async () => {
  const semMkt = montarFicticio({ configOauth: { marketplacesTeste: [] } });
  await assert.rejects(() => semMkt.oauth.iniciar('mot1'), e => e.codigo === 'oauth_nao_configurado');
  const modoInvalido = montarFicticio({ configOauth: { modoTeste: 'PRODUCAO' } });
  await assert.rejects(() => modoInvalido.oauth.iniciar('mot1'), e => e.codigo === 'oauth_nao_configurado');

  // Titular da aplicação sem tag test_user (ex.: conta real 3793424595) é bloqueado já no iniciar().
  for (const perfilMktInvalido of [
    { status: 200, dados: { id: 3793424595, site_id: 'MLB', tags: ['normal'] } },
    { status: 200, dados: { id: 3887138532, site_id: 'MLB', tags: ['normal'] } },
    { status: 200, dados: { id: 3887138532, site_id: 'MLA', tags: ['test_user'] } }
  ]) {
    const ctx = montarFicticio();
    ctx.fila.push(respostaClientCreds({ user_id: perfilMktInvalido.dados.id }), perfilMktInvalido);
    await assert.rejects(() => ctx.oauth.iniciar('mot1'), e => e.codigo === 'marketplace_nao_confirmado');
  }

  // Motorista sem test_user, de outro site, com token TEST- ou igual ao Marketplace é bloqueado no concluir().
  for (const [tokenOauth, perfilMot, codigo, extraOauth] of [
    [respostaOauthFicticio(), { status: 200, dados: { id: 3796774566, site_id: 'MLB', tags: ['normal'] } }, 'producao_bloqueada', {}],
    [respostaOauthFicticio(), respostaPerfilTeste(3796774566, { site_id: 'MLA' }), 'producao_bloqueada', {}],
    [respostaOauthFicticio({ access_token: 'TEST-incompativel' }), respostaPerfilTeste(3796774566), 'producao_bloqueada', {}],
    [respostaOauthFicticio({ user_id: 3887138532 }), respostaPerfilTeste(3887138532), 'conta_nao_autorizada', { motoristasTeste: ['3796774566', '3887138532'] }]
  ]) {
    const ctx = montarFicticio({ configOauth: extraOauth });
    await assert.rejects(() => vincularFicticio(ctx, { tokenOauth, perfilMot }), e => e.codigo === codigo);
    assert.equal(await ctx.oauth.vinculado('mot1'), false);
  }
});

test('split contas fictícias: valida três contas test_user distintas, SALDO/init_point, live_mode=true na conciliação e reembolso', async () => {
  for (const valor of [10, 20, 39.99]) {
    const documentos = cenario();
    documentos['caronas/carona1'].valor = valor;
    const ctx = montarFicticio({ firestore: criarFirestore(documentos), configPag: { reembolsosAtivos: true } });
    await vincularFicticio(ctx);
    ctx.fila.length = 0;
    ctx.chamadas.length = 0;

    const baseCentavos = Math.round(valor * 100);
    const taxaCentavos = Math.floor((baseCentavos * 25 + 50) / 100);
    const totalCentavos = baseCentavos + taxaCentavos;
    const tarifaCentavos = Math.ceil(totalCentavos * 0.05);
    const comissaoCentavos = taxaCentavos - tarifaCentavos;
    const pref = respostaPreferenciaSplit({
      collector_id: 3796774566,
      client_id: '6537436410616802',
      marketplace_fee: comissaoCentavos / 100
    });
    ctx.fila.push(
      respostaClientCreds(),
      respostaPerfilTeste(3887138532),
      respostaPerfilTeste(3796774566),
      pref
    );
    const base = await iniciar(ctx.servidor);
    try {
      const r = await preferencia(base);
      assert.equal(r.status, 201);
      const dadosCheckout = await r.json();
      assert.equal(dadosCheckout.checkoutUrl, pref.dados.init_point);
      const enviada = ctx.chamadas.find(c => c.url.endsWith('/checkout/preferences'));
      assert.equal(enviada.headers.Authorization, `Bearer ${TOKEN_MOT_FICTICIO}`);
      assert.equal(enviada.corpo.marketplace_fee, comissaoCentavos / 100);
      assert.ok(enviada.corpo.payment_methods.excluded_payment_types.some(t => t.id === 'credit_card'));
      assert.ok(enviada.corpo.payment_methods.excluded_payment_types.some(t => t.id === 'bank_transfer'));

      const pAntes = ctx.store.docs.get('pagamentos/auto1');
      assert.equal(pAntes.splitModoTeste, 'CONTAS_FICTICIAS');
      assert.equal(pAntes.splitIsolamentoFicticioConfirmado, true);
      assert.equal(pAntes.mpMarketplaceId, '3887138532');
      assert.equal(pAntes.mpClientId, '6537436410616802');
      assert.equal(pAntes.mpCollectorId, '3796774566');
      assert.equal(pAntes.mpPayerId, '3797087942');

      const mpAprovado = pagamentoMp({
        live_mode: true,
        collector_id: 3796774566,
        payer: { id: 3797087942 },
        transaction_amount: totalCentavos / 100,
        payment_method_id: 'account_money',
        fee_details: [
          { type: 'mercadopago_fee', amount: tarifaCentavos / 100 },
          { type: 'application_fee', amount: comissaoCentavos / 100 }
        ],
        transaction_details: { net_received_amount: valor }
      });
      ctx.fila.push({ status: 200, dados: mpAprovado });
      assert.equal((await webhook(base, '987654321')).status, 200);
      const p = ctx.store.docs.get('pagamentos/auto1');
      assert.equal(p.status, 'APROVADO');
      assert.equal(p.reconciliacao, 'CONFERIDA');
      assert.equal(p.liquidoMotoristaCentavos, baseCentavos);
      assert.equal(p.comissaoRealCentavos, comissaoCentavos);

      // Reembolso em CONTAS_FICTICIAS também exige motorista test_user MLB.
      const carona = ctx.store.docs.get('caronas/carona1');
      carona.status = 'CANCELADA';
      Object.assign(p, agendarReembolso(p, carona, new Date(ctx.relogio.t)));
      const refund = { id: 9877, payment_id: 987654321, amount: totalCentavos / 100, status: 'approved' };
      ctx.fila.push(
        { status: 200, dados: mpAprovado },
        respostaPerfilTeste(3796774566),
        { status: 200, dados: [] },
        { status: 201, dados: refund },
        { status: 200, dados: [refund] }
      );
      await ctx.tratar.varrerReembolsos();
      assert.equal(ctx.store.docs.get('pagamentos/auto1').reembolso.status, 'REEMBOLSADO');
    } finally { await encerrar(ctx.servidor); }
  }
});

test('split contas fictícias: bloqueia método não SALDO, sandbox_init_point, comprador igual ao Marketplace e live_mode=true sem isolamento', async () => {
  for (const configPag of [
    { metodoSplit: 'CARTAO', tarifaCartaoBp: 399 },
    { metodoSplit: 'PIX', tarifaBp: 99 },
    { urlCheckoutSplit: 'sandbox_init_point' },
    { restringirPix: false },
    { testeMarketplaces: [] },
    { oauthModoTeste: 'INVALIDO' }
  ]) {
    const ctx = montarFicticio({ configPag });
    const base = await iniciar(ctx.servidor);
    try {
      assert.equal((await preferencia(base)).status, 503);
      assert.equal(ctx.chamadas.length, 0);
    } finally { await encerrar(ctx.servidor); }
  }

  // Comprador igual ao Marketplace (3887138532) é bloqueado antes de criar preferência.
  const mesmoComprador = montarFicticio({
    configPag: { compradoresSplit: new Map([['pass1', '3887138532']]), testeCompradores: ['3887138532'] }
  });
  await vincularFicticio(mesmoComprador);
  mesmoComprador.chamadas.length = 0;
  mesmoComprador.fila.push(respostaClientCreds(), respostaPerfilTeste(3887138532));
  let base = await iniciar(mesmoComprador.servidor);
  try {
    assert.equal((await preferencia(base)).status, 403);
    assert.equal(mesmoComprador.store.docs.has('pagamentos/auto1'), false);
  } finally { await encerrar(mesmoComprador.servidor); }

  // Preferência devolvida com client_id divergente falha confirmação e mantém isolamento false.
  const appDivergente = montarFicticio();
  await vincularFicticio(appDivergente);
  appDivergente.fila.push(
    respostaClientCreds(),
    respostaPerfilTeste(3887138532),
    respostaPerfilTeste(3796774566),
    respostaPreferenciaSplit({ collector_id: 3796774566, client_id: '5816274879284539', marketplace_fee: 3.75 })
  );
  base = await iniciar(appDivergente.servidor);
  try {
    assert.equal((await preferencia(base)).status, 502);
    const p = appDivergente.store.docs.get('pagamentos/auto1');
    assert.equal(p.splitPreferenciaConfirmada, false);
    assert.equal(p.splitIsolamentoFicticioConfirmado, false);
  } finally { await encerrar(appDivergente.servidor); }

  // Conciliação rejeita live_mode=true se o isolamento fictício não estiver confirmado ou se o meio não for account_money.
  const ctx = montarFicticio();
  await vincularFicticio(ctx);
  ctx.fila.push(
    respostaClientCreds(),
    respostaPerfilTeste(3887138532),
    respostaPerfilTeste(3796774566),
    respostaPreferenciaSplit({ collector_id: 3796774566, client_id: '6537436410616802', marketplace_fee: 3.75 })
  );
  base = await iniciar(ctx.servidor);
  try {
    assert.equal((await preferencia(base)).status, 201);
    const mpBase = pagamentoMp({
      live_mode: true, collector_id: 3796774566, payer: { id: 3797087942 },
      payment_method_id: 'account_money',
      fee_details: [{ type: 'mercadopago_fee', amount: 1.25 }, { type: 'application_fee', amount: 3.75 }],
      transaction_details: { net_received_amount: 20 }
    });
    // Sem isolamento confirmado -> DIVERGENTE
    ctx.store.docs.get('pagamentos/auto1').splitIsolamentoFicticioConfirmado = false;
    ctx.fila.push({ status: 200, dados: mpBase });
    await webhook(base, '987654321');
    assert.equal(ctx.store.docs.get('pagamentos/auto1').status, 'DIVERGENTE');

    // Meio diferente de account_money -> DIVERGENTE
    ctx.store.docs.get('pagamentos/auto1').splitIsolamentoFicticioConfirmado = true;
    ctx.fila.push({ status: 200, dados: { ...mpBase, payment_method_id: 'pix' } });
    await webhook(base, '987654321');
    assert.equal(ctx.store.docs.get('pagamentos/auto1').status, 'DIVERGENTE');
  } finally { await encerrar(ctx.servidor); }
});


test('sobraArredondamentoTarifa: aceita exclusivamente +1 centavo de arredondamento da tarifa a favor do motorista', () => {
  const esperadoR10 = {
    baseCentavos: 1000,
    totalCentavos: 1250,
    marketplaceFeeCentavos: 187,
    tarifaEstimadaCentavos: 63,
    tarifaEstimadaBp: 500
  };
  const repasseR10 = {
    situacao: 'DIVERGENTE',
    tarifaRealCentavos: 62,
    comissaoRealCentavos: 187,
    liquidoMotoristaCentavos: 1001,
    diferencaMotoristaCentavos: 1
  };
  assert.equal(sobraArredondamentoTarifa(repasseR10, esperadoR10), true);
  // Tarifa exata sem fração (R$ 20,00 -> total 2500 * 5% = 125,00 exato) não permite sobra de +1 centavo.
  assert.equal(sobraArredondamentoTarifa({
    tarifaRealCentavos: 124, comissaoRealCentavos: 375, liquidoMotoristaCentavos: 2001, diferencaMotoristaCentavos: 1
  }, {
    baseCentavos: 2000, totalCentavos: 2500, marketplaceFeeCentavos: 375, tarifaEstimadaCentavos: 125, tarifaEstimadaBp: 500
  }), false);
  // Prejuízo ao motorista (-1 centavo), diferença de +2 centavos, comissão alterada ou soma quebrada são rejeitados.
  assert.equal(sobraArredondamentoTarifa({ ...repasseR10, tarifaRealCentavos: 64, liquidoMotoristaCentavos: 999, diferencaMotoristaCentavos: -1 }, esperadoR10), false);
  assert.equal(sobraArredondamentoTarifa({ ...repasseR10, tarifaRealCentavos: 61, liquidoMotoristaCentavos: 1002, diferencaMotoristaCentavos: 2 }, esperadoR10), false);
  assert.equal(sobraArredondamentoTarifa({ ...repasseR10, comissaoRealCentavos: 186, tarifaRealCentavos: 63 }, esperadoR10), false);
  assert.equal(sobraArredondamentoTarifa({ ...repasseR10, tarifaRealCentavos: 61 }, esperadoR10), false);
});

test('split contas fictícias: R$ 10,00 com sobra de +1 centavo da tarifa aprova, registra auditoria e reembolsa de forma idempotente; conta errada, falta ao motorista e duplicidade seguem bloqueados', async () => {
  // 1) Fluxo válido (R$ 10,00 -> total R$ 12,50; tarifa MP 0,62; comissão 1,87; motorista 10,01) -> aprova e reembolsa automaticamente.
  const docs = cenario();
  docs['caronas/carona1'].valor = 10;
  const ctx = montarFicticio({ firestore: criarFirestore(docs), configPag: { reembolsosAtivos: true } });
  await vincularFicticio(ctx);
  ctx.fila.length = 0;
  ctx.chamadas.length = 0;
  ctx.fila.push(
    respostaClientCreds(),
    respostaPerfilTeste(3887138532),
    respostaPerfilTeste(3796774566),
    respostaPreferenciaSplit({ collector_id: 3796774566, client_id: '6537436410616802', marketplace_fee: 1.87 })
  );
  let base = await iniciar(ctx.servidor);
  try {
    assert.equal((await preferencia(base)).status, 201);
    const mpArredondado = pagamentoMp({
      live_mode: true,
      collector_id: 3796774566,
      payer: { id: 3797087942 },
      transaction_amount: 12.5,
      payment_method_id: 'account_money',
      fee_details: [
        { type: 'mercadopago_fee', amount: 0.62 },
        { type: 'application_fee', amount: 1.87 }
      ],
      transaction_details: { net_received_amount: 10.01 }
    });
    ctx.fila.push({ status: 200, dados: mpArredondado });
    assert.equal((await webhook(base, '987654321')).status, 200);
    const p = ctx.store.docs.get('pagamentos/auto1');
    assert.equal(p.status, 'APROVADO');
    assert.equal(p.reconciliacao, 'CONFERIDA');
    assert.equal(p.divergenciaFinanceira, false);
    assert.equal(p.sobraArredondamentoTarifa, true);
    assert.equal(p.diferencaMotoristaCentavos, 1);
    assert.equal(p.tarifaRealCentavos, 62);
    assert.equal(p.comissaoRealCentavos, 187);
    assert.equal(p.liquidoMotoristaCentavos, 1001);

    // Cancelamento da carona agenda e executa reembolso integral (R$ 12,50) de forma idempotente.
    const carona = ctx.store.docs.get('caronas/carona1');
    carona.status = 'CANCELADA';
    Object.assign(p, agendarReembolso(p, carona, new Date(ctx.relogio.t)));
    const refund = { id: 9901, payment_id: 987654321, amount: 12.5, status: 'approved' };
    ctx.fila.push(
      { status: 200, dados: mpArredondado },
      respostaPerfilTeste(3796774566),
      { status: 200, dados: [] },
      { status: 201, dados: refund },
      { status: 200, dados: [refund] }
    );
    await ctx.tratar.varrerReembolsos();
    assert.equal(ctx.store.docs.get('pagamentos/auto1').reembolso.status, 'REEMBOLSADO');
    assert.equal(ctx.store.docs.get('pagamentos/auto1').reembolso.valorDevolvidoCentavos, 1250);
    // Segunda varredura é idempotente e não gera novo POST /refunds.
    await ctx.tratar.varrerReembolsos();
    const postsReembolso = ctx.chamadas.filter(c => c.metodo === 'POST' && c.url.endsWith('/refunds'));
    assert.equal(postsReembolso.length, 1);
    assert.deepEqual(postsReembolso[0].corpo, {});
  } finally { await encerrar(ctx.servidor); }

  // 2) Pagamento feito pela conta Marketplace (3887138532) em vez do comprador (3797087942) permanece DIVERGENTE e bloqueia reembolso.
  const docsErrado = cenario();
  docsErrado['caronas/carona1'].valor = 10;
  const ctxErrado = montarFicticio({ firestore: criarFirestore(docsErrado), configPag: { reembolsosAtivos: true } });
  await vincularFicticio(ctxErrado);
  ctxErrado.fila.length = 0;
  ctxErrado.chamadas.length = 0;
  ctxErrado.fila.push(
    respostaClientCreds(),
    respostaPerfilTeste(3887138532),
    respostaPerfilTeste(3796774566),
    respostaPreferenciaSplit({ collector_id: 3796774566, client_id: '6537436410616802', marketplace_fee: 1.87 })
  );
  base = await iniciar(ctxErrado.servidor);
  try {
    assert.equal((await preferencia(base)).status, 201);
    const mpContaMarketplace = pagamentoMp({
      live_mode: true,
      collector_id: 3796774566,
      payer: { id: 3887138532 },
      transaction_amount: 12.5,
      payment_method_id: 'account_money',
      fee_details: [
        { type: 'mercadopago_fee', amount: 0.62 },
        { type: 'application_fee', amount: 1.87 }
      ],
      transaction_details: { net_received_amount: 10.01 }
    });
    ctxErrado.fila.push({ status: 200, dados: mpContaMarketplace });
    await webhook(base, '987654321');
    const pErrado = ctxErrado.store.docs.get('pagamentos/auto1');
    assert.equal(pErrado.status, 'DIVERGENTE');
    const carona = ctxErrado.store.docs.get('caronas/carona1');
    carona.status = 'CANCELADA';
    Object.assign(pErrado, agendarReembolso(pErrado, carona, new Date(ctxErrado.relogio.t)));
    ctxErrado.fila.push({ status: 200, dados: mpContaMarketplace });
    await ctxErrado.tratar.varrerReembolsos();
    assert.equal(ctxErrado.store.docs.get('pagamentos/auto1').reembolso.status, 'REEMBOLSO_FALHOU');
    assert.equal(ctxErrado.store.docs.get('pagamentos/auto1').reembolso.ultimoResultado, 'DIVERGENCIA_FINANCEIRA');
    assert.equal(ctxErrado.chamadas.filter(c => c.metodo === 'POST' && c.url.endsWith('/refunds')).length, 0);
  } finally { await encerrar(ctxErrado.servidor); }

  // 3) Motorista recebendo menos que o valor-base (-1 centavo) continua divergente e bloqueia reembolso.
  const docsMenor = cenario();
  docsMenor['caronas/carona1'].valor = 10;
  const ctxMenor = montarFicticio({ firestore: criarFirestore(docsMenor), configPag: { reembolsosAtivos: true } });
  await vincularFicticio(ctxMenor);
  ctxMenor.fila.length = 0;
  ctxMenor.chamadas.length = 0;
  ctxMenor.fila.push(
    respostaClientCreds(),
    respostaPerfilTeste(3887138532),
    respostaPerfilTeste(3796774566),
    respostaPreferenciaSplit({ collector_id: 3796774566, client_id: '6537436410616802', marketplace_fee: 1.87 })
  );
  base = await iniciar(ctxMenor.servidor);
  try {
    assert.equal((await preferencia(base)).status, 201);
    ctxMenor.fila.push({
      status: 200,
      dados: pagamentoMp({
        live_mode: true,
        collector_id: 3796774566,
        payer: { id: 3797087942 },
        transaction_amount: 12.5,
        payment_method_id: 'account_money',
        fee_details: [
          { type: 'mercadopago_fee', amount: 0.64 },
          { type: 'application_fee', amount: 1.87 }
        ],
        transaction_details: { net_received_amount: 9.99 }
      })
    });
    await webhook(base, '987654321');
    const pMenor = ctxMenor.store.docs.get('pagamentos/auto1');
    assert.equal(pMenor.status, 'APROVADO');
    assert.equal(pMenor.reconciliacao, 'DIVERGENTE');
    assert.equal(pMenor.divergenciaFinanceira, true);
    assert.equal(pMenor.sobraArredondamentoTarifa, false);
    const carona = ctxMenor.store.docs.get('caronas/carona1');
    carona.status = 'CANCELADA';
    Object.assign(pMenor, agendarReembolso(pMenor, carona, new Date(ctxMenor.relogio.t)));
    await ctxMenor.tratar.varrerReembolsos();
    assert.equal(ctxMenor.store.docs.get('pagamentos/auto1').reembolso.status, 'REEMBOLSO_FALHOU');
    assert.equal(ctxMenor.store.docs.get('pagamentos/auto1').reembolso.ultimoResultado, 'DIVERGENCIA_FINANCEIRA');
    assert.equal(ctxMenor.chamadas.filter(c => c.metodo === 'POST' && c.url.endsWith('/refunds')).length, 0);
  } finally { await encerrar(ctxMenor.servidor); }

  // 4) Segundo pagamento aprovado na mesma referência sinaliza duplicidade e bloqueia reembolso automático.
  const docsDup = cenario();
  docsDup['caronas/carona1'].valor = 10;
  const ctxDup = montarFicticio({ firestore: criarFirestore(docsDup), configPag: { reembolsosAtivos: true } });
  await vincularFicticio(ctxDup);
  ctxDup.fila.length = 0;
  ctxDup.chamadas.length = 0;
  ctxDup.fila.push(
    respostaClientCreds(),
    respostaPerfilTeste(3887138532),
    respostaPerfilTeste(3796774566),
    respostaPreferenciaSplit({ collector_id: 3796774566, client_id: '6537436410616802', marketplace_fee: 1.87 })
  );
  base = await iniciar(ctxDup.servidor);
  try {
    assert.equal((await preferencia(base)).status, 201);
    const mpBase = pagamentoMp({
      live_mode: true,
      collector_id: 3796774566,
      payer: { id: 3797087942 },
      transaction_amount: 12.5,
      payment_method_id: 'account_money',
      fee_details: [
        { type: 'mercadopago_fee', amount: 0.62 },
        { type: 'application_fee', amount: 1.87 }
      ],
      transaction_details: { net_received_amount: 10.01 }
    });
    ctxDup.fila.push({ status: 200, dados: mpBase });
    await webhook(base, '987654321');
    ctxDup.fila.push({ status: 200, dados: { ...mpBase, id: 987654322 } });
    await webhook(base, '987654322');
    const pDup = ctxDup.store.docs.get('pagamentos/auto1');
    assert.equal(pDup.mpPagamentoDuplicadoId, '987654322');
    assert.equal(pDup.divergenciaFinanceira, true);
    const carona = ctxDup.store.docs.get('caronas/carona1');
    carona.status = 'CANCELADA';
    Object.assign(pDup, agendarReembolso(pDup, carona, new Date(ctxDup.relogio.t)));
    await ctxDup.tratar.varrerReembolsos();
    assert.equal(ctxDup.store.docs.get('pagamentos/auto1').reembolso.status, 'REEMBOLSO_FALHOU');
    assert.equal(ctxDup.store.docs.get('pagamentos/auto1').reembolso.ultimoResultado, 'DIVERGENCIA_FINANCEIRA');
    assert.equal(ctxDup.chamadas.filter(c => c.metodo === 'POST' && c.url.endsWith('/refunds')).length, 0);
  } finally { await encerrar(ctxDup.servidor); }
});


test('reembolso: observabilidade segura sanitiza códigos do provedor e registra na tentativa sem vazar dados sensíveis', async () => {
  const requestId = 'ad355e9d-cf1c-4792-af39-cc23f32290cf';
  assert.equal(resumirRecusaProvedor({ status: 401, requestId }).provedorRequestId, requestId);
  assert.deepEqual(resumirRecusaProvedor({
    status: 400,
    requestId: 'Bearer segredo-nao-gravar',
    dados: {
      error: 'bad_request',
      message: 'Bearer APP_USR-segredo CPF 123.456.789-00',
      cause: [
        { code: 2007, description: 'Saldo insuficiente para passageiro@senacsp.edu.br' },
        { code: '2007', description: 'duplicado' },
        { code: 'invalid token with spaces', description: 'descartado' },
        { code: 'insufficient_funds' }
      ]
    }
  }), {
    provedorHttpStatus: 400,
    provedorErroCodigo: 'bad_request',
    provedorCausasCodigos: ['2007', 'insufficient_funds']
  });

  const docs = cenario();
  docs['caronas/carona1'].valor = 10;
  const ctx = montarFicticio({ firestore: criarFirestore(docs), configPag: { reembolsosAtivos: true } });
  await vincularFicticio(ctx);
  ctx.fila.length = 0;
  ctx.chamadas.length = 0;
  ctx.fila.push(
    respostaClientCreds(),
    respostaPerfilTeste(3887138532),
    respostaPerfilTeste(3796774566),
    respostaPreferenciaSplit({ collector_id: 3796774566, client_id: '6537436410616802', marketplace_fee: 1.87 })
  );
  const base = await iniciar(ctx.servidor);
  try {
    assert.equal((await preferencia(base)).status, 201);
    const mpPago = pagamentoMp({
      live_mode: true,
      collector_id: 3796774566,
      payer: { id: 3797087942 },
      transaction_amount: 12.5,
      payment_method_id: 'account_money',
      fee_details: [
        { type: 'mercadopago_fee', amount: 0.62 },
        { type: 'application_fee', amount: 1.87 }
      ],
      transaction_details: { net_received_amount: 10.01 }
    });
    ctx.fila.push({ status: 200, dados: mpPago });
    await webhook(base, '987654321');
    const p = ctx.store.docs.get('pagamentos/auto1');
    const carona = ctx.store.docs.get('caronas/carona1');
    carona.status = 'CANCELADA';
    Object.assign(p, agendarReembolso(p, carona, new Date(ctx.relogio.t)));
    ctx.fila.push(
      { status: 200, dados: mpPago },
      respostaPerfilTeste(3796774566),
      { status: 200, dados: [] },
      {
        status: 400,
        dados: {
          error: 'bad_request',
          message: 'segredo-nao-gravar APP_USR-123456',
          cause: [{ code: 2007, description: 'dados pessoais nao gravar' }]
        }
      },
      { status: 200, dados: [] }
    );
    await ctx.tratar.varrerReembolsos();
    const tentativa = ctx.store.docs.get('pagamentos/auto1/tentativas_reembolso/1');
    assert.equal(tentativa.resultado, 'RECUSA_DO_PROVEDOR_VERIFIQUE_SALDO_E_PRAZO');
    assert.equal(tentativa.provedorHttpStatus, 400);
    assert.equal(tentativa.provedorErroCodigo, 'bad_request');
    assert.deepEqual(tentativa.provedorCausasCodigos, ['2007']);
    assert.doesNotMatch(JSON.stringify(tentativa), /segredo-nao-gravar|APP_USR-123456|dados pessoais/);
    assert.equal(ctx.store.docs.get('pagamentos/auto1').reembolso.podeTentar, true);
  } finally { await encerrar(ctx.servidor); }
});

// ───────────────────────── Operação Real (PRODUCAO — Pix + Split 1:1 + Reembolso API) ─────────────────────────

const TOKEN_MKT_REAL = 'APP_USR-mkt-real-99001122';
const TOKEN_MOT_REAL = 'APP_USR-mot-real-88001122';
const respostaClientCredsReal = (extra = {}) => ({
  status: 200,
  dados: { access_token: TOKEN_MKT_REAL, token_type: 'bearer', expires_in: 21600, user_id: 9001001, ...extra }
});
const respostaPerfilReal = (id = 9002002, extra = {}) => ({
  status: 200,
  dados: { id, site_id: 'MLB', tags: ['normal'], status: { site_status: 'active' }, ...extra }
});
const respostaOauthReal = (extra = {}) => ({
  status: 200,
  dados: {
    access_token: TOKEN_MOT_REAL,
    refresh_token: 'TG-refresh-real-1',
    expires_in: 21600,
    user_id: 9002002,
    live_mode: true,
    ...extra
  }
});

function montarProducao({ firestore = criarFirestore(cenario()), bancoOauth = new DatabaseSync(':memory:'), configOauth = {}, configPag = {} } = {}) {
  return montar({
    firestore,
    bancoOauth,
    configOauth: {
      ambiente: 'PRODUCAO',
      clientId: '9999000011112222',
      clientSecret: 'secret-producao-real',
      marketplaceProducaoId: '9001001',
      motoristasTeste: [],
      marketplacesTeste: [],
      ...configOauth
    },
    configPag: {
      ambiente: 'PRODUCAO',
      clientId: '9999000011112222',
      marketplaceProducaoId: '9001001',
      splitAtivo: true,
      metodoSplit: 'PIX',
      tarifaBp: 99,
      urlCheckoutSplit: 'init_point',
      restringirPix: true,
      reembolsosAtivos: true,
      testeCompradores: [],
      testeVendedores: [],
      testeMarketplaces: [],
      compradoresSplit: new Map(),
      ...configPag
    }
  });
}

async function vincularReal(ctx, {
  tokenOauth = respostaOauthReal(),
  perfilMkt = respostaPerfilReal(9001001),
  perfilMot = respostaPerfilReal(9002002),
  uid = 'mot1'
} = {}) {
  ctx.fila.push(respostaClientCredsReal(), perfilMkt);
  const url = new URL(await ctx.oauth.iniciar(uid));
  ctx.fila.push(respostaClientCredsReal(), perfilMkt, tokenOauth, perfilMot);
  return ctx.oauth.concluir('codigo-real-1', url.searchParams.get('state'));
}

test('producao oauth: vincula motorista real brasileiro, isola de contas de teste e bloqueia test_user ou configuracao contaminada', async () => {
  const bancoOauth = new DatabaseSync(':memory:');
  try {
    // Vínculo prévio em CONTAS_FICTICIAS no mesmo SQLite não é aceito em PRODUCAO.
    const demo = montarFicticio({ bancoOauth });
    await vincularFicticio(demo);
    assert.equal(await demo.oauth.vinculado('mot1'), true);

    const prod = montarProducao({ bancoOauth });
    assert.equal(await prod.oauth.vinculado('mot1'), false);
    assert.equal(await prod.oauth.obterContaMotorista('mot1'), null);

    // Vínculo real envia authorization_code sem test_token e grava modo_teste='PRODUCAO'.
    await vincularReal(prod);
    const troca = prod.chamadas.find(c => c.corpo?.grant_type === 'authorization_code');
    assert.equal(troca.corpo.test_token, undefined);
    assert.equal(await prod.oauth.vinculado('mot1'), true);
    const conta = await prod.oauth.obterContaMotorista('mot1');
    assert.equal(conta.modoTeste, 'PRODUCAO');
    assert.equal(conta.collectorId, '9002002');
    assert.equal(conta.marketplaceId, '9001001');

    // Bloqueia motorista test_user em PRODUCAO.
    const comMotTeste = montarProducao();
    await assert.rejects(
      () => vincularReal(comMotTeste, { perfilMot: respostaPerfilTeste(9002002) }),
      erro => erro.codigo === 'conta_ficticia_bloqueada' && erro.status === 403
    );

    // Bloqueia Marketplace test_user em PRODUCAO.
    const comMktTeste = montarProducao();
    comMktTeste.fila.push(respostaClientCredsReal(), respostaPerfilTeste(9001001));
    await assert.rejects(
      () => comMktTeste.oauth.iniciar('mot1'),
      erro => erro.codigo === 'conta_ficticia_bloqueada' && erro.status === 403
    );

    // Bloqueia token TEST- / live_mode=false em PRODUCAO.
    const comTokenSandbox = montarProducao();
    await assert.rejects(
      () => vincularReal(comTokenSandbox, { tokenOauth: respostaOauthReal({ access_token: 'TEST-nao-permitido', live_mode: false }) }),
      erro => erro.codigo === 'conta_ficticia_bloqueada' && erro.status === 403
    );

    // Bloqueia configuração de produção contaminada com IDs de teste.
    const contaminado = montarProducao({ configOauth: { motoristasTeste: ['3796774566'] } });
    await assert.rejects(
      () => contaminado.oauth.iniciar('mot1'),
      erro => erro.codigo === 'oauth_nao_configurado' && erro.status === 503
    );
  } finally { bancoOauth.close(); }
});

test('producao split Pix: checkout init_point, webhook reconcilia Pix real, reembolso automatico envia X-Render-In-Process-Refunds e confirma apos in_process', async () => {
  const docs = cenario();
  docs['caronas/carona1'].valor = 20; // R$ 20,00 base -> taxa 5,00 -> total 25,00 -> tarifa Pix 0,99% = ceil(24,75) = 25c -> mkt 4,75
  const ctx = montarProducao({ firestore: criarFirestore(docs) });
  await vincularReal(ctx);
  ctx.fila.length = 0;
  ctx.chamadas.length = 0;

  const pref = respostaPreferenciaSplit({
    collector_id: 9002002,
    client_id: '9999000011112222',
    marketplace_fee: 4.75
  });
  ctx.fila.push(
    respostaClientCredsReal(),
    respostaPerfilReal(9001001),
    respostaPerfilReal(9002002),
    pref
  );

  const base = await iniciar(ctx.servidor);
  try {
    const r = await preferencia(base);
    assert.equal(r.status, 201);
    const corpo = await r.json();
    assert.equal(corpo.modoCheckout, 'PRODUCAO_COM_SPLIT');
    assert.equal(corpo.checkoutUrl, pref.dados.init_point);

    const enviada = ctx.chamadas.find(c => c.url.endsWith('/checkout/preferences'));
    assert.equal(enviada.headers.Authorization, `Bearer ${TOKEN_MOT_REAL}`);
    assert.equal(enviada.corpo.items[0].title, 'Carona Hitchhike');
    assert.equal(enviada.corpo.marketplace_fee, 4.75);
    assert.equal(enviada.corpo.payment_methods.default_payment_method_id, 'pix');
    assert.ok(enviada.corpo.payment_methods.excluded_payment_types.some(t => t.id === 'credit_card'));
    assert.equal(enviada.corpo.notification_url, 'https://exemplo-teste.onrender.com/api/pagamentos/webhook?source_news=webhooks&pid=auto1');

    const pagCriado = ctx.store.docs.get('pagamentos/auto1');
    assert.equal(pagCriado.ambiente, 'PRODUCAO');
    assert.equal(pagCriado.splitModoTeste, 'PRODUCAO');
    assert.equal(pagCriado.splitMetodo, 'PIX');
    assert.equal(pagCriado.mpPayerId, null);

    // Webhook assinado em PRODUCAO sem ?pid= (ex.: simulador MP ou pagamento fora do Hitchhike) é confirmado com 200 sem consultar API.
    const semPid = await webhook(base, '123456', null);
    assert.equal(semPid.status, 200);
    assert.equal((await semPid.json()).ignorado, 'evento_sem_contexto_split');

    // Webhook reconcilia Pix real (live_mode=true, payment_method_id='pix', comprador real qualquer distinto do motorista/marketplace).
    const mpPixReal = pagamentoMp({
      live_mode: true,
      collector_id: 9002002,
      payer: { id: 9003003, email: 'passageiro.real@senacsp.edu.br' },
      transaction_amount: 25,
      payment_method_id: 'pix',
      payment_type_id: 'bank_transfer',
      fee_details: [
        { type: 'mercadopago_fee', amount: 0.25 },
        { type: 'application_fee', amount: 4.75 }
      ],
      transaction_details: { net_received_amount: 20 }
    });
    ctx.fila.push({ status: 200, dados: mpPixReal });
    assert.equal((await webhook(base, '987654321')).status, 200);
    const aprovado = ctx.store.docs.get('pagamentos/auto1');
    assert.equal(aprovado.status, 'APROVADO');
    assert.equal(aprovado.reconciliacao, 'CONFERIDA');
    assert.equal(aprovado.divergenciaFinanceira, false);
    assert.equal(aprovado.liquidoMotoristaCentavos, 2000);
    assert.equal(aprovado.comissaoRealCentavos, 475);

    // Cancelamento da carona dispara reembolso automático com X-Render-In-Process-Refunds: true.
    // 1a varredura: contingência Pix retorna 201 in_process -> REEMBOLSO_EM_PROCESSAMENTO.
    const carona = ctx.store.docs.get('caronas/carona1');
    carona.status = 'CANCELADA';
    Object.assign(aprovado, agendarReembolso(aprovado, carona, new Date(ctx.relogio.t)));
    const refundEmProc = { id: 778899, payment_id: 987654321, amount: 25, status: 'in_process' };
    ctx.fila.push(
      { status: 200, dados: mpPixReal },
      respostaPerfilReal(9002002),
      { status: 200, dados: [] },
      { status: 201, dados: refundEmProc },
      { status: 200, dados: [refundEmProc] }
    );
    await ctx.tratar.varrerReembolsos();
    const postRefund = ctx.chamadas.find(c => c.metodo === 'POST' && c.url.endsWith('/v1/payments/987654321/refunds'));
    assert.ok(postRefund);
    assert.equal(postRefund.headers.Authorization, `Bearer ${TOKEN_MOT_REAL}`);
    assert.equal(postRefund.headers['X-Render-In-Process-Refunds'], 'true');
    assert.ok(postRefund.headers['X-Idempotency-Key']);
    assert.equal(ctx.store.docs.get('pagamentos/auto1').reembolso.status, 'REEMBOLSO_EM_PROCESSAMENTO');

    // 2a varredura (após 2 min): GET /refunds confirma approved -> REEMBOLSADO sem reenviar POST.
    ctx.relogio.t += 3 * 60_000;
    const refundAprovado = { id: 778899, payment_id: 987654321, amount: 25, status: 'approved' };
    ctx.fila.push(
      { status: 200, dados: { ...mpPixReal, status: 'refunded' } },
      respostaPerfilReal(9002002),
      { status: 200, dados: [refundAprovado] }
    );
    await ctx.tratar.varrerReembolsos();
    assert.equal(ctx.chamadas.filter(c => c.metodo === 'POST' && c.url.endsWith('/refunds')).length, 1);
    const final = ctx.store.docs.get('pagamentos/auto1').reembolso;
    assert.equal(final.status, 'REEMBOLSADO');
    assert.equal(final.operacaoId, '778899');
    assert.equal(final.valorDevolvidoCentavos, 2500);
  } finally { await encerrar(ctx.servidor); }
});

test('produção bloqueada impede criação e retomada antes de consultar o provedor ou alterar registros', async () => {
  for (const comPreferencia of [false, true]) {
    const docs = cenario();
    if (comPreferencia) docs['pagamentos/auto1'] = {
      id: 'auto1', ambiente: 'PRODUCAO', status: 'PREFERENCIA_CRIADA',
      caronaId: 'carona1', solicitacaoId: 'carona1_pass1', passageiroUid: 'pass1',
      motoristaUid: 'mot1', mpPreferenceId: 'pref-existente', split: true,
      checkoutVenceEm: new Date(T0 + 600_000)
    };
    const ctx = montarProducao({ firestore: criarFirestore(docs), configPag: { splitAtivo: false } });
    const antes = structuredClone([...ctx.store.docs]);
    const base = await iniciar(ctx.servidor);
    try {
      const resposta = await preferencia(base);
      assert.equal(resposta.status, 503);
      assert.match((await resposta.json()).error, /cobranças reais estão bloqueadas/);
      assert.equal(ctx.chamadas.length, 0);
      assert.deepEqual([...ctx.store.docs], antes);
    } finally { await encerrar(ctx.servidor); }
  }
});

test('producao split Pix: bloqueia meio nao-Pix, comprador @testuser.com, configuracao com IDs de teste e isolamento cruzado', async () => {
  // 1. Bloqueia criação em PRODUCAO com qualquer configuração de teste presente ou meio diferente de PIX.
  for (const cfgInvalida of [
    { testeCompradores: ['3797087942'] },
    { testeVendedores: ['3797087920'] },
    { testeMarketplaces: ['3887138532'] },
    { compradoresSplit: new Map([['pass1', '3797087942']]) },
    { metodoSplit: 'SALDO', tarifaSaldoBp: 500 },
    { urlCheckoutSplit: 'sandbox_init_point' },
    { splitAtivo: false }
  ]) {
    const ctx = montarProducao({ configPag: cfgInvalida });
    const base = await iniciar(ctx.servidor);
    try {
      assert.equal((await preferencia(base)).status, 503);
      assert.equal(ctx.chamadas.length, 0);
    } finally { await encerrar(ctx.servidor); }
  }

  // 2. Pagamento com account_money (não-Pix) ou comprador @testuser.com em PRODUCAO vira DIVERGENTE.
  for (const extraMp of [
    { payment_method_id: 'account_money', payment_type_id: 'account_money' },
    { payer: { id: 9003003, email: 'test_user_123@testuser.com' } },
    { live_mode: false },
    { payer: { id: 9001001, email: 'mkt@real.com' } } // comprador igual ao Marketplace
  ]) {
    const ctx = montarProducao();
    await vincularReal(ctx);
    ctx.fila.length = 0;
    ctx.fila.push(
      respostaClientCredsReal(),
      respostaPerfilReal(9001001),
      respostaPerfilReal(9002002),
      respostaPreferenciaSplit({ collector_id: 9002002, client_id: '9999000011112222', marketplace_fee: 4.75 })
    );
    const base = await iniciar(ctx.servidor);
    try {
      assert.equal((await preferencia(base)).status, 201);
      ctx.fila.push({
        status: 200,
        dados: pagamentoMp({
          live_mode: true,
          collector_id: 9002002,
          payer: { id: 9003003, email: 'ok@real.com' },
          transaction_amount: 25,
          payment_method_id: 'pix',
          fee_details: [{ type: 'mercadopago_fee', amount: 0.25 }, { type: 'application_fee', amount: 4.75 }],
          transaction_details: { net_received_amount: 20 },
          ...extraMp
        })
      });
      await webhook(base, '987654321');
      assert.equal(ctx.store.docs.get('pagamentos/auto1').status, 'DIVERGENTE');
    } finally { await encerrar(ctx.servidor); }
  }
});
