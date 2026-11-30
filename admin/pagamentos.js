// Pagamentos de TESTE com Mercado Pago Checkout Pro.
// O aplicativo nunca informa valores nem altera o status: tudo é recalculado e
// confirmado aqui, consultando a API do Mercado Pago. Credenciais só via ambiente.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldPath } from 'firebase-admin/firestore';
import { obterFirestore } from './firebaseMotoristas.js';
import { calcularSplit, conferirRepasse, lerTarifaEstimadaBp, meiosDoSplit, meioSplitConfere, sobraArredondamentoTarifa } from './split.js';
import { criarOauthMercadoPago, contaOAuthTesteVerificada, contaOAuthFicticiaVerificada, contaOAuthRealVerificada } from './mercadopagoOauth.js';
import { caronaAceitaPagamento, caronaPrazoDeInicioEncerrado, millis, pagamentoQueBloqueiaCheckout,
  preferenciaSemCobranca, statusPagamentoExibicao } from './caronasCiclo.js';
import { agendarReembolso, criarProcessadorReembolsos, reembolsoPublico, reservaRemovida } from './reembolsos.js';

const MP_API = 'https://api.mercadopago.com';
const TAXA_PERCENTUAL = 25;
const MINIMO_CENTAVOS = 250; // R$ 2,50
const MAXIMO_CENTAVOS = 100000; // R$ 1.000,00 (limite de segurança para o valor-base)
const ID_SEGURO = /^[A-Za-z0-9_-]{1,128}$/;
const ID_MP = /^\d{1,20}$/;
const VIGENCIA_CHECKOUT_MS = 15 * 60_000;
const ESPERA_CONCILIACAO_MS = 60_000;

function idMp(valor) {
  const id = typeof valor === 'string' || Number.isSafeInteger(valor) ? String(valor) : '';
  return ID_MP.test(id) ? id : '';
}

function idsTeste(valor = '') {
  const ids = valor.split(',').map(id => id.trim()).filter(Boolean);
  return ids.every(id => ID_MP.test(id)) ? ids : [];
}

function compradoresSplit(valor = '') {
  const pares = new Map();
  for (const item of valor.split(',').map(item => item.trim()).filter(Boolean)) {
    const [uid, mpId, ...extras] = item.split(':').map(campo => campo.trim());
    if (!ID_SEGURO.test(uid) || !idMp(mpId) || extras.length || pares.has(uid)) return new Map();
    pares.set(uid, mpId);
  }
  return pares;
}

function urlCheckoutMp(valor, prefId, campo) {
  try {
    const url = new URL(valor);
    const origens = campo === 'sandbox_init_point'
      ? ['https://sandbox.mercadopago.com.br', 'https://sandbox.mercadopago.com']
      : ['https://www.mercadopago.com.br', 'https://www.mercadopago.com'];
    return origens.includes(url.origin)
      && !url.username && !url.password && url.searchParams.get('pref_id') === prefId ? url.href : null;
  } catch { return null; }
}

const modoCheckout = p => p.ambiente === 'PRODUCAO'
  ? 'PRODUCAO_COM_SPLIT'
  : (p.split === true ? 'TESTE_COM_SPLIT' : 'TESTE_SEM_SPLIT');

export function basePublicaPagamentos(base, redirectUri) {
  if (base) return base.replace(/\/+$/, '');
  try {
    const url = new URL(redirectUri);
    if (url.protocol === 'https:' && !url.username && !url.password
      && url.port === '' && url.pathname === '/api/mercadopago/oauth/callback'
      && !url.search && !url.hash) return url.origin;
  } catch { /* Callback ausente ou inválido mantém a operação local sem URL pública. */ }
  return '';
}

function falhar(status, mensagem) {
  throw Object.assign(new Error(mensagem), { status });
}

function json(res, status, dados) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(dados));
}

/** Cálculo em centavos inteiros: taxa de 25% com arredondamento "meio para cima". */
export function calcularValores(valorBase) {
  if (typeof valorBase !== 'number' || !Number.isFinite(valorBase) || valorBase <= 0) return null;
  const baseCentavos = Math.round(Number((valorBase * 100).toFixed(4)));
  const taxaCentavos = Math.floor((baseCentavos * TAXA_PERCENTUAL + 50) / 100);
  return { baseCentavos, taxaCentavos, totalCentavos: baseCentavos + taxaCentavos };
}

const reais = centavos => centavos / 100;

export function statusInterno(statusMp) {
  switch (statusMp) {
    case 'approved': return 'APROVADO';
    case 'rejected': return 'RECUSADO';
    case 'cancelled': return 'CANCELADO';
    case 'pending': case 'in_process': case 'in_mediation': case 'authorized': return 'EM_PROCESSAMENTO';
    default: return null;
  }
}

/** Valida x-signature conforme a documentação oficial: HMAC-SHA256 do manifesto. */
export function assinaturaWebhookValida({ segredo, xSignature, xRequestId, dataId }) {
  if (!segredo || typeof xSignature !== 'string') return false;
  let ts = '';
  let v1 = '';
  for (const parte of xSignature.split(',')) {
    const [chave, valor] = parte.split('=').map(x => x?.trim());
    if (chave === 'ts') ts = valor || '';
    if (chave === 'v1') v1 = (valor || '').toLowerCase();
  }
  if (!ts || !/^[a-f0-9]{64}$/.test(v1)) return false;
  let manifesto = '';
  if (dataId) manifesto += `id:${/^[A-Za-z0-9]+$/.test(dataId) ? dataId.toLowerCase() : dataId};`;
  if (xRequestId) manifesto += `request-id:${xRequestId};`;
  manifesto += `ts:${ts};`;
  const esperado = createHmac('sha256', segredo).update(manifesto).digest();
  return timingSafeEqual(esperado, Buffer.from(v1, 'hex'));
}

async function lerJson(req, limite = 16384) {
  let texto = '';
  for await (const pedaco of req) {
    texto += pedaco;
    if (Buffer.byteLength(texto) > limite) falhar(413, 'Requisição muito grande.');
  }
  try { return JSON.parse(texto || '{}'); } catch { return falhar(400, 'JSON inválido.'); }
}

function data(valor) {
  if (typeof valor?.toDate === 'function') return valor.toDate();
  return valor instanceof Date ? valor : null;
}

export function criarTratadorPagamentos(deps = {}) {
  const d = {
    config: () => ({
      ambiente: (process.env.MERCADOPAGO_AMBIENTE || 'TESTE').trim().toUpperCase(),
      accessToken: process.env.MERCADOPAGO_ACCESS_TOKEN || '',
      webhookSecret: [process.env.MERCADOPAGO_WEBHOOK_SECRET, process.env.MERCADOPAGO_WEBHOOK_SECRET_PRODUCAO].filter(Boolean).join(','),
      baseUrl: basePublicaPagamentos(process.env.PUBLIC_BASE_URL, process.env.MERCADOPAGO_REDIRECT_URI),
      urlCheckout: process.env.MERCADOPAGO_CHECKOUT_URL === 'sandbox_init_point' ? 'sandbox_init_point' : 'init_point',
      meioDemonstracao: process.env.MERCADOPAGO_DEMO_PAYMENT_METHOD || '',
      testeCompradores: idsTeste(process.env.MERCADOPAGO_TEST_BUYER_IDS),
      compradoresSplit: compradoresSplit(process.env.MERCADOPAGO_SPLIT_TEST_BUYERS),
      testeVendedores: idsTeste(process.env.MERCADOPAGO_TEST_SELLER_IDS),
      reembolsosAtivos: process.env.MERCADOPAGO_REFUNDS_ENABLED === 'true'
        && (!process.env.MERCADOPAGO_REFUND_PAYMENT_IDS || idsTeste(process.env.MERCADOPAGO_REFUND_PAYMENT_IDS).length > 0),
      reembolsoPagamentoIds: idsTeste(process.env.MERCADOPAGO_REFUND_PAYMENT_IDS),
      // Split 1:1: DESLIGADO por padrão. Só ativa com MERCADOPAGO_SPLIT_ENABLED=true.
      splitAtivo: process.env.MERCADOPAGO_SPLIT_ENABLED === 'true',
      oauthModoTeste: process.env.MERCADOPAGO_OAUTH_TEST_MODE || 'SANDBOX',
      testeMarketplaces: idsTeste(process.env.MERCADOPAGO_TEST_MARKETPLACE_IDS),
      marketplaceProducaoId: idMp(process.env.MERCADOPAGO_MARKETPLACE_ID || ''),
      clientId: process.env.MERCADOPAGO_CLIENT_ID || '',
      urlCheckoutSplit: process.env.MERCADOPAGO_SPLIT_CHECKOUT_URL
        || ((process.env.MERCADOPAGO_AMBIENTE || 'TESTE').trim().toUpperCase() === 'PRODUCAO' ? 'init_point' : 'sandbox_init_point'),
      // Tarifa Mercado Pago ESTIMADA (%). Sem valor configurado o split não é habilitado.
      tarifaBp: lerTarifaEstimadaBp(process.env.MERCADOPAGO_TARIFA_PIX_PERCENT || ''),
      tarifaCartaoBp: lerTarifaEstimadaBp(process.env.MERCADOPAGO_TARIFA_CARTAO_PERCENT || ''),
      tarifaSaldoBp: lerTarifaEstimadaBp(process.env.MERCADOPAGO_TARIFA_SALDO_PERCENT || ''),
      metodoSplit: process.env.MERCADOPAGO_SPLIT_TEST_METHOD || 'PIX',
      // Restringe o checkout a Pix (bank_transfer) para a estimativa de tarifa fazer sentido.
      restringirPix: process.env.MERCADOPAGO_SPLIT_SOMENTE_PIX !== 'false'
    }),
    firestore: () => obterFirestore(),
    verificarToken: async token => {
      const app = getApps()[0];
      if (!app) throw new Error('Firebase Admin indisponível.');
      return getAuth(app).verifyIdToken(token, true);
    },
    fetch: (...args) => globalThis.fetch(...args),
    agora: () => new Date(),
    ...deps
  };

  const banco = () => d.firestore() || falhar(503, 'Integração com o Firebase indisponível.');

  function configuracao({ exigirToken = false, exigirSegredo = false } = {}) {
    const c = d.config();
    if (exigirToken && !c.accessToken) falhar(503, 'Pagamentos de teste não configurados.');
    if (exigirSegredo && !c.webhookSecret) falhar(503, 'Webhook de pagamentos não configurado.');
    return c;
  }

  const oauth = d.oauth || criarOauthMercadoPago({ fetch: d.fetch, agora: d.agora });

  async function tokenDoSplit(p) {
    const conta = await oauth.obterContaMotorista(p.motoristaUid);
    if (!conta || conta.collectorId !== p.mpCollectorId) return '';
    if (p.ambiente === 'PRODUCAO' || p.splitModoTeste === 'PRODUCAO') {
      if (!contaOAuthRealVerificada(conta)) return '';
      if (conta.marketplaceId !== p.mpMarketplaceId) return '';
      if (p.mpClientId && conta.clientId !== p.mpClientId) return '';
      return conta.accessToken;
    }
    if (!contaOAuthTesteVerificada(conta)) return '';
    const modoRegistro = p.splitModoTeste || 'SANDBOX';
    const modoConta = conta.modoTeste || 'SANDBOX';
    if (modoRegistro !== modoConta) return '';
    if (modoRegistro === 'CONTAS_FICTICIAS') {
      if (!contaOAuthFicticiaVerificada(conta)) return '';
      if (conta.marketplaceId !== p.mpMarketplaceId) return '';
      if (p.mpClientId && conta.clientId !== p.mpClientId) return '';
    }
    return conta.accessToken;
  }

  async function mercadoPago(caminho, { method = 'GET', body, chaveIdempotencia, token, headers = {} } = {}) {
    const accessToken = token || d.config().accessToken;
    const cabecalhos = { ...headers, Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };
    if (body) cabecalhos['Content-Type'] = 'application/json';
    if (chaveIdempotencia) cabecalhos['X-Idempotency-Key'] = chaveIdempotencia;
    const resposta = await d.fetch(MP_API + caminho, {
      method,
      headers: cabecalhos,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000)
    });
    let dados = null;
    try { dados = await resposta.json(); } catch { /* corpo vazio ou inválido */ }
    const resultado = { ok: resposta.ok, status: resposta.status, dados };
    if (!resposta.ok && method === 'POST' && caminho.endsWith('/refunds')) {
      resultado.requestId = resposta.headers?.get?.('x-request-id');
    }
    return resultado;
  }

  async function autenticar(req) {
    const db = banco();
    const correspondencia = /^Bearer ([A-Za-z0-9._-]{20,4096})$/.exec(req.headers.authorization || '');
    if (!correspondencia) falhar(401, 'Faça login para continuar.');
    let token;
    try { token = await d.verificarToken(correspondencia[1]); } catch { return falhar(401, 'Sessão inválida ou expirada.'); }
    if (!token?.uid || !ID_SEGURO.test(token.uid)) falhar(401, 'Sessão inválida ou expirada.');
    if (token.email_verified !== true) falhar(403, 'Confirme seu e-mail institucional para pagar.');
    const perfil = await db.collection('usuarios').doc(token.uid).get();
    if (!perfil.exists || perfil.data()?.status !== 'ATIVO') falhar(403, 'Seu cadastro não está ativo.');
    return token.uid;
  }

  function validarPagamento(atual, mp, referencia, config, paraReembolso = false) {
    if (!mp || mp.external_reference !== referencia) return false;
    const coletor = idMp(mp.collector_id);
    const comprador = idMp(mp.payer?.id);
    const valorConfere = typeof mp.transaction_amount === 'number'
      && Math.round(Number((mp.transaction_amount * 100).toFixed(4))) === atual.totalCentavos;
    if (mp.currency_id !== 'BRL' || !valorConfere) return false;
    if (atual.split === true) {
      const marketplace = idMp(atual.mpMarketplaceId);
      const ambienteConfig = (config.ambiente || 'TESTE').trim().toUpperCase();
      if (atual.ambiente === 'PRODUCAO') {
        const emailTeste = typeof mp.payer?.email === 'string' && /@testuser\.com$/i.test(mp.payer.email.trim());
        const contaminadoPorTeste = Boolean(config.testeCompradores?.length || config.testeVendedores?.length
          || config.testeMarketplaces?.length || config.compradoresSplit?.size);
        return ambienteConfig === 'PRODUCAO'
          && !contaminadoPorTeste
          && atual.splitPreferenciaConfirmada === true
          && atual.splitModoTeste === 'PRODUCAO'
          && atual.splitMetodo === 'PIX'
          && mp.live_mode === true
          && Boolean(marketplace) && marketplace !== coletor && marketplace !== comprador
          && (!config.marketplaceProducaoId || marketplace === config.marketplaceProducaoId)
          && coletor && coletor === atual.mpCollectorId
          && comprador && comprador !== coletor && !emailTeste
          && meioSplitConfere('PIX', mp);
      }
      if (ambienteConfig !== 'TESTE') return false;
      const modoFicticio = atual.splitModoTeste === 'CONTAS_FICTICIAS'
        && atual.splitIsolamentoFicticioConfirmado === true
        && Boolean(marketplace) && Boolean(config.testeMarketplaces?.includes(marketplace))
        && marketplace !== coletor && marketplace !== comprador
        && Boolean(config.testeCompradores?.includes(comprador))
        && atual.splitMetodo === 'SALDO';
      const liveModeValido = modoFicticio ? typeof mp.live_mode === 'boolean' : mp.live_mode === false;
      return atual.ambiente === 'TESTE' && atual.splitPreferenciaConfirmada === true
        && liveModeValido && coletor && coletor === atual.mpCollectorId && comprador && comprador !== coletor
        && comprador === atual.mpPayerId && meioSplitConfere(atual.splitMetodo || 'PIX', mp)
        && (!paraReembolso || config.testeCompradores?.includes(comprador));
    }
    const vendedores = config.testeVendedores || [];
    const coletorConfere = atual.mpCollectorId ? coletor === atual.mpCollectorId
      : atual.split !== true && (!vendedores.length || vendedores.includes(coletor));
    const parTeste = atual.ambiente === 'TESTE' && atual.split !== true
      && coletor !== comprador && vendedores.includes(coletor) && (config.testeCompradores || []).includes(comprador);
    if (atual.demonstracaoMetodo) {
      return parTeste && coletorConfere && comprador === atual.mpPayerId
        && typeof mp.live_mode === 'boolean' && meioSplitConfere(atual.demonstracaoMetodo, mp);
    }
    const sandbox = mp.live_mode === false && (atual.ambiente == null || atual.ambiente === 'TESTE');
    return paraReembolso ? parTeste && coletorConfere && typeof mp.live_mode === 'boolean'
      : coletorConfere && (sandbox || (mp.live_mode === true && parTeste));
  }

  /** Aplica um pagamento já confirmado na API do Mercado Pago. Idempotente. */
  async function aplicarPagamentoMp(db, mp) {
    const pagamentoId = typeof mp?.external_reference === 'string' ? mp.external_reference : '';
    if (!ID_SEGURO.test(pagamentoId)) return { ignorado: 'sem_referencia' };
    const novoStatus = statusInterno(mp.status);
    const mpId = idMp(mp.id);
    if (!novoStatus || !mpId) return { ignorado: 'pagamento_invalido' };
    const ref = db.collection('pagamentos').doc(pagamentoId);
    return db.runTransaction(async tx => {
      const doc = await tx.get(ref);
      if (!doc.exists) return { ignorado: 'nao_encontrado' };
      const atual = doc.data() || {};
      const consistente = validarPagamento(atual, mp, pagamentoId, d.config());
      const outroPagamento = atual.mpPaymentId && atual.mpPaymentId !== mpId;
      const financeiro = () => {
        if (atual.split !== true || mp.status !== 'approved') return {};
        const c = conferirRepasse(mp, atual.valorBaseCentavos, atual.marketplaceFeeCentavos);
        const sobraArredondamento = c.situacao === 'DIVERGENTE' && sobraArredondamentoTarifa(c, {
          baseCentavos: atual.valorBaseCentavos,
          totalCentavos: atual.totalCentavos,
          marketplaceFeeCentavos: atual.marketplaceFeeCentavos,
          tarifaEstimadaCentavos: atual.tarifaEstimadaCentavos,
          tarifaEstimadaBp: atual.tarifaEstimadaBp
        });
        const campos = {
          reconciliacao: sobraArredondamento ? 'CONFERIDA' : c.situacao,
          tarifaRealCentavos: c.tarifaRealCentavos ?? null,
          comissaoRealCentavos: c.comissaoRealCentavos ?? null,
          liquidoMotoristaCentavos: c.liquidoMotoristaCentavos ?? null,
          diferencaMotoristaCentavos: c.diferencaMotoristaCentavos ?? null,
          sobraArredondamentoTarifa: sobraArredondamento,
          divergenciaFinanceira: c.situacao === 'DIVERGENTE' && !sobraArredondamento
        };
        return campos;
      };
      if (atual.status === 'APROVADO') {
        // Aprovação nunca regride; só completa a conferência financeira se ainda estava indisponível.
        if (outroPagamento && novoStatus === 'APROVADO' && consistente && atual.mpPagamentoDuplicadoId !== mpId) {
          tx.update(ref, { mpPagamentoDuplicadoId: mpId, divergenciaFinanceira: true, atualizadoEm: d.agora() });
        }
        if (consistente && atual.split === true && atual.reconciliacao === 'INDISPONIVEL' && novoStatus === 'APROVADO'
          && !outroPagamento) {
          const extra = financeiro();
          if (extra.reconciliacao && extra.reconciliacao !== 'INDISPONIVEL') tx.update(ref, { ...extra, atualizadoEm: d.agora() });
        }
        return { ignorado: 'ja_aprovado', status: 'APROVADO' };
      }
      if (outroPagamento && ['DIVERGENTE', 'EM_PROCESSAMENTO'].includes(atual.status)) {
        if (novoStatus === 'APROVADO' && consistente && atual.mpPagamentoDuplicadoId !== mpId) {
          tx.update(ref, { status: 'DIVERGENTE', mpPagamentoDuplicadoId: mpId, divergenciaFinanceira: true, atualizadoEm: d.agora() });
        }
        return { ignorado: 'outra_tentativa', status: atual.status };
      }
      const ultimaMp = mp.date_last_updated ? Date.parse(mp.date_last_updated) : NaN;
      const ultimaGravada = atual.mpUltimaAtualizacao ? Date.parse(atual.mpUltimaAtualizacao) : NaN;
      if (novoStatus !== 'APROVADO' && Number.isFinite(ultimaMp) && Number.isFinite(ultimaGravada) && ultimaMp < ultimaGravada) {
        return { ignorado: 'tentativa_antiga', status: atual.status };
      }
      const agora = d.agora();
      const campos = {
        mpPaymentId: mpId,
        mpStatus: String(mp.status),
        mpStatusDetail: typeof mp.status_detail === 'string' ? mp.status_detail.slice(0, 100) : null,
        mpUltimaAtualizacao: typeof mp.date_last_updated === 'string' ? mp.date_last_updated : null,
        atualizadoEm: agora
      };
      if (!consistente) {
        tx.update(ref, { ...campos, status: 'DIVERGENTE' });
        return { status: 'DIVERGENTE' };
      }
      if (atual.mpPagamentoDuplicadoId) return { status: 'DIVERGENTE' };
      if (novoStatus === 'APROVADO' && ID_SEGURO.test(atual.solicitacaoId || '')) {
        const anteriores = await tx.get(db.collection('pagamentos').where('solicitacaoId', '==', atual.solicitacaoId));
        if (anteriores.docs.some(p => p.id !== pagamentoId && p.data().status === 'APROVADO')) {
          tx.update(ref, { ...campos, status: 'DIVERGENTE', divergenciaFinanceira: true });
          return { status: 'DIVERGENTE' };
        }
      }
      if (novoStatus === 'APROVADO') {
        Object.assign(campos, { aprovadoEm: agora }, financeiro());
        if (ID_SEGURO.test(atual.caronaId || '')) {
          const carona = (await tx.get(db.collection('caronas').doc(atual.caronaId))).data();
          const encerramento = carona?.status === 'CANCELADA'
            ? (await tx.get(db.collection('caronas_encerramentos').doc(atual.caronaId))).data() : null;
          const pedido = ID_SEGURO.test(atual.solicitacaoId || '')
            ? (await tx.get(db.collection('solicitacoes_caronas').doc(atual.solicitacaoId))).data() : null;
          Object.assign(campos, agendarReembolso({ ...atual, ...campos, status: novoStatus },
            { ...encerramento, ...carona }, agora, reservaRemovida(atual, carona, pedido)));
          if (atual.reembolso && !atual.reembolsoProximaEm
              && ['SEM_PAGAMENTO_APROVADO', 'DIVERGENCIA_FINANCEIRA'].includes(atual.reembolso.ultimoResultado)) {
            campos.reembolso = { ...atual.reembolso, status: 'REEMBOLSO_PENDENTE', intervencao: false, podeTentar: false };
            campos.reembolsoProximaEm = agora;
          }
        }
      }
      tx.update(ref, { ...campos, status: novoStatus });
      return { status: novoStatus };
    });
  }

  async function pesquisarPagamentos(pagamentoId, token) {
    const r = await mercadoPago(`/v1/payments/search?external_reference=${encodeURIComponent(pagamentoId)}&sort=date_created&criteria=desc&limit=10`, { token });
    return r.ok && Array.isArray(r.dados?.results) ? r.dados : null;
  }

  async function reconciliarPorReferencia(db, pagamentoId, token) {
    const pesquisa = await pesquisarPagamentos(pagamentoId, token);
    if (!pesquisa) return false;
    await aplicarResultados(db, pagamentoId, pesquisa.results);
    return true;
  }

  async function aplicarResultados(db, pagamentoId, resultados) {
    const ordenados = resultados
      .filter(p => p?.external_reference === pagamentoId)
      .sort((a, b) => Date.parse(a.date_last_updated || 0) - Date.parse(b.date_last_updated || 0));
    for (const pagamento of ordenados) await aplicarPagamentoMp(db, pagamento);
  }

  async function reconciliarExistente(db, id, pagamento, token) {
    const mpId = idMp(pagamento.mpPaymentId);
    if (!mpId) return reconciliarPorReferencia(db, id, token);
    const consulta = await mercadoPago(`/v1/payments/${mpId}`, { token });
    if (!consulta.ok || idMp(consulta.dados?.id) !== mpId || consulta.dados.external_reference !== id) return false;
    await aplicarPagamentoMp(db, consulta.dados);
    return true;
  }

  const reembolsos = criarProcessadorReembolsos({ banco, agora: d.agora, config: d.config,
    mercadoPago, idMp, validarPagamento, reconciliarExistente, tokenDoSplit });

  function respostaCheckout(res, codigo, p, checkoutUrl) {
    json(res, codigo, {
      pagamentoId: p.id, checkoutUrl, valorBase: p.valorBase, taxa: p.taxa, total: p.total,
      status: 'PREFERENCIA_CRIADA', modoCheckout: modoCheckout(p)
    });
  }

  async function conferirPreferenciaAnterior(db, p, config) {
    const ambienteAtivo = (config.ambiente || 'TESTE').trim().toUpperCase();
    if (!preferenciaSemCobranca(p) || !['TESTE', 'PRODUCAO'].includes(p.ambiente) || p.ambiente !== ambienteAtivo) return null;
    try {
      const token = p.split === true ? await tokenDoSplit(p) : config.accessToken;
      if (!token) return null;
      let coletor = p.mpCollectorId;
      if (!coletor && p.split !== true && token.startsWith('TEST-')) {
        const titular = await mercadoPago('/users/me', { token });
        if (titular.ok) coletor = idMp(titular.dados?.id);
      }
      const prefId = encodeURIComponent(p.mpPreferenceId);
      const consulta = await mercadoPago(`/checkout/preferences/${prefId}`, { token });
      const pref = consulta.dados;
      if (!coletor || !consulta.ok || pref?.id !== p.mpPreferenceId || pref.external_reference !== p.id
          || idMp(pref.collector_id) !== coletor) return null;

      const fim = Date.parse(pref.expiration_date_to);
      const agora = d.agora().getTime();
      const expirada = pref.preference_expired === true || (pref.expires === true && fim <= agora);
      const pesquisa = await pesquisarPagamentos(p.id, token);
      if (!pesquisa) return null;
      await aplicarResultados(db, p.id, pesquisa.results);
      if (pesquisa.paging?.total !== 0 || pesquisa.results.length !== 0) return null;

      if (!expirada) {
        if (p.checkoutEncerradoEm || pref.expires !== true || !Number.isFinite(fim) || fim <= agora
          || (p.split === true) !== (config.splitAtivo === true)) return null;
        if (p.split === true && p.ambiente === 'PRODUCAO') {
          if (p.splitModoTeste !== 'PRODUCAO' || p.splitMetodo !== 'PIX'
            || (p.mpClientId && config.clientId && p.mpClientId !== config.clientId)
            || (config.marketplaceProducaoId && p.mpMarketplaceId !== config.marketplaceProducaoId)) return null;
        } else if (p.split === true && (config.compradoresSplit?.get(p.passageiroUid) !== p.mpPayerId
          || !config.testeCompradores?.includes(p.mpPayerId)
          || (p.splitModoTeste || 'SANDBOX') !== (config.oauthModoTeste || 'SANDBOX')
          || ((p.splitModoTeste || 'SANDBOX') === 'CONTAS_FICTICIAS' && (p.splitIsolamentoFicticioConfirmado !== true
            || !config.testeMarketplaces?.includes(p.mpMarketplaceId)
            || (p.mpClientId && config.clientId && p.mpClientId !== config.clientId))))) return null;
        if (p.demonstracaoMetodo && (config.meioDemonstracao !== p.demonstracaoMetodo
          || config.compradoresSplit?.get(p.passageiroUid) !== p.mpPayerId
          || !config.testeCompradores?.includes(p.mpPayerId) || !config.testeVendedores?.includes(coletor))) return null;
        const campoSplit = p.splitCheckoutUrl || config.urlCheckoutSplit || 'sandbox_init_point';
        if (p.split === true && !['init_point', 'sandbox_init_point'].includes(campoSplit)) return null;
        const url = p.split === true
          ? p.splitPreferenciaConfirmada === true && pref.marketplace_fee === reais(p.marketplaceFeeCentavos)
            && urlCheckoutMp(pref[campoSplit], p.mpPreferenceId, campoSplit)
          : urlCheckoutMp(pref[config.urlCheckout], p.mpPreferenceId, config.urlCheckout);
        return url ? { url, fim } : null;
      }

      // Só reemite depois da expiração remota, de uma janela de propagação e de duas fontes sem cobrança.
      const encerradaEm = Number.isFinite(fim) && fim <= agora ? fim : millis(p.checkoutEncerradoEm);
      const ref = db.collection('pagamentos').doc(p.id);
      if (encerradaEm === null || agora - encerradaEm < ESPERA_CONCILIACAO_MS) {
        if (!p.checkoutEncerradoEm) await ref.update({ checkoutEncerradoEm: new Date(encerradaEm ?? agora) });
        return null;
      }
      const pedidos = await mercadoPago(`/merchant_orders/search?preference_id=${prefId}&limit=10`, { token });
      const ordens = pedidos.dados?.elements;
      if (!pedidos.ok || !Array.isArray(ordens) || pedidos.dados.total !== ordens.length
          || !ordens.every(o => o.preference_id === p.mpPreferenceId && o.external_reference === p.id
            && Array.isArray(o.payments))) return null;
      const pagamentos = ordens.flatMap(o => o.payments);
      if (pagamentos.length) {
        for (const item of pagamentos.slice(0, 10)) {
          if (idMp(item?.id)) await reconciliarExistente(db, p.id, { mpPaymentId: item.id }, token);
        }
        return null;
      }
      const liberada = await db.runTransaction(async tx => {
        const atual = (await tx.get(ref)).data();
        if (!preferenciaSemCobranca(atual) || atual.mpPreferenceId !== p.mpPreferenceId) return false;
        tx.update(ref, {
          status: 'PREFERENCIA_EXPIRADA', checkoutEncerradoEm: new Date(encerradaEm),
          checkoutSemPagamentoEm: d.agora(), checkoutReemissaoConfirmadaEm: d.agora(), atualizadoEm: d.agora()
        });
        return true;
      });
      return liberada ? { expirada: true } : null;
    } catch {
      return null;
    }
  }

  async function encerrarCheckoutComPagamentoRegistrado(db, id) {
    const p = (await db.collection('pagamentos').doc(id).get()).data();
    if (!p?.mpPaymentId || (!p.mpCollectorId && !d.config().testeVendedores?.length)) return;
    let checkouts = [{ ...p, id }];
    if (['APROVADO', 'DIVERGENTE', 'EM_PROCESSAMENTO'].includes(p.status) && ID_SEGURO.test(p.solicitacaoId || '')) {
      const { docs } = await db.collection('pagamentos').where('solicitacaoId', '==', p.solicitacaoId).get();
      checkouts = docs.map(doc => ({ ...doc.data(), id: doc.id }));
    }
    const agora = d.agora().getTime();
    await Promise.allSettled(checkouts.filter(x => x.mpPreferenceId && (x.split !== true || x.id !== id))
      .map(x => programarCheckout(x, agora, db)));
  }

  /** Encerra ou programa apenas a preferência. Pagamentos já iniciados continuam conciliáveis. */
  async function programarCheckout(p, fimMs, db = banco()) {
    const ambienteAtivo = (d.config().ambiente || 'TESTE').trim().toUpperCase();
    if (!['TESTE', 'PRODUCAO'].includes(p.ambiente) || p.ambiente !== ambienteAtivo || !ID_SEGURO.test(p.id)) return false;
    const ref = db.collection('pagamentos').doc(p.id);
    const reserva = await db.runTransaction(async tx => {
      const atual = (await tx.get(ref)).data();
      if (!atual || atual.ambiente !== ambienteAtivo) return null;
      const vence = millis(atual.checkoutVenceEm);
      if (atual.checkoutEncerradoEm || (vence !== null && vence <= fimMs)) return { concluida: true };
      if (atual.checkoutEmCriacao || atual.checkoutIncerto || !atual.mpPreferenceId) return null;
      const agora = d.agora().getTime();
      if (atual.checkoutSincronizandoAte > agora) return null;
      tx.update(ref, { checkoutSincronizandoAte: agora + 120000 });
      return { atual: { ...atual, id: p.id } };
    });
    if (!reserva || reserva.concluida) return reserva?.concluida === true;
    try {
      return await atualizarVigencia(reserva.atual, fimMs, ref);
    } finally {
      await ref.update({ checkoutSincronizandoAte: null });
    }
  }

  async function atualizarVigencia(p, fimMs, ref) {
    const config = d.config();
    const token = p.split === true ? await tokenDoSplit(p) : config.accessToken;
    if (!token) return false;
    const caminho = `/checkout/preferences/${encodeURIComponent(p.mpPreferenceId)}`;
    const consulta = await mercadoPago(caminho, { token });
    const pref = consulta.dados;
    const coletor = idMp(pref?.collector_id);
    const mesmoColetor = coletor && (p.mpCollectorId ? p.mpCollectorId === coletor : config.testeVendedores?.includes(coletor));
    if (!consulta.ok || pref.id !== p.mpPreferenceId || pref.external_reference !== p.id || !mesmoColetor) return false;
    const fimRemoto = Date.parse(pref.expiration_date_to);
    if (!(pref.expires === true && Number.isFinite(fimRemoto) && fimRemoto <= fimMs)) {
      const inicioOriginal = Date.parse(pref.expiration_date_from || pref.date_created);
      const inicioMs = Number.isFinite(inicioOriginal) ? Math.min(inicioOriginal, fimMs - 1000) : fimMs - 1000;
      const fim = new Date(fimMs).toISOString();
      const atualizada = await mercadoPago(caminho, {
        method: 'PUT', token, body: {
          expires: true, expiration_date_from: new Date(inicioMs).toISOString(), expiration_date_to: fim
        }
      });
      const confirmado = Date.parse(atualizada.dados?.expiration_date_to);
      if (!atualizada.ok || atualizada.dados?.expires !== true || !Number.isFinite(confirmado) || confirmado > fimMs) return false;
    }
    await ref.update({ mpCollectorId: coletor, checkoutVenceEm: new Date(fimMs), ...(fimMs <= d.agora().getTime() ? { checkoutEncerradoEm: d.agora() } : {}) });
    return true;
  }

  async function conferirCheckoutSemPagamento(db, p) {
    if (!preferenciaSemCobranca(p) || p.checkoutSemPagamentoEm || !p.mpCollectorId) return;
    const token = p.split === true ? await tokenDoSplit(p) : d.config().accessToken;
    if (!token) return;
    const titular = await mercadoPago('/users/me', { token });
    if (!titular.ok || idMp(titular.dados?.id) !== p.mpCollectorId) return;
    const pesquisa = await pesquisarPagamentos(p.id, token);
    if (!pesquisa) return;
    if (pesquisa.paging?.total !== 0 || pesquisa.results.length !== 0) {
      for (const item of pesquisa.results) {
        if (item?.external_reference === p.id) await aplicarPagamentoMp(db, item);
      }
      return;
    }
    const ref = db.collection('pagamentos').doc(p.id);
    await db.runTransaction(async tx => {
      const atual = (await tx.get(ref)).data();
      if (preferenciaSemCobranca(atual) && atual.checkoutEncerradoEm && !atual.checkoutSemPagamentoEm) {
        // Esta varredura atua depois do prazo da carona e não autoriza reemissão.
        tx.update(ref, { checkoutSemPagamentoEm: d.agora() });
      }
    });
  }

  async function varrerCheckouts() {
    const db = banco();
    let cursor;
    for (;;) {
      const consulta = db.collection('pagamentos').orderBy(FieldPath.documentId()).limit(100);
      const { docs } = await (cursor ? consulta.startAfter(cursor) : consulta).get();
      for (const doc of docs) {
        const p = { ...doc.data(), id: doc.id };
        const ambienteAtivo = (d.config().ambiente || 'TESTE').trim().toUpperCase();
        if (!p.mpPreferenceId || p.ambiente !== ambienteAtivo || !ID_SEGURO.test(p.caronaId || '')) continue;
        if (p.checkoutEncerradoEm && (!preferenciaSemCobranca(p) || p.checkoutSemPagamentoEm)) continue;
        const c = (await db.collection('caronas').doc(p.caronaId).get()).data();
        const agora = d.agora().getTime();
        if (p.checkoutEncerradoEm) {
          if (c && caronaPrazoDeInicioEncerrado(c, agora)) {
            try { await conferirCheckoutSemPagamento(db, p); } catch { /* mantém a pendência até confirmar */ }
          }
          continue;
        }
        const partida = millis(c?.dataHoraSaida);
        const inicio = millis(c?.iniciadaEm);
        const encerrar = Boolean(p.mpPaymentId) || ['APROVADO', 'RECUSADO', 'CANCELADO'].includes(p.status) || c?.encerrandoCheckouts === true
          || ['EM_ANDAMENTO', 'CONCLUIDA', 'CANCELADA', 'EXPIRADA'].includes(c?.status);
        if (!encerrar && partida === null && inicio === null) continue;
        const fim = Math.min(partida ?? Infinity, inicio ?? Infinity, encerrar ? agora : Infinity);
        if (millis(p.checkoutVenceEm) !== null && millis(p.checkoutVenceEm) <= agora && millis(p.checkoutVenceEm) <= fim) {
          await doc.ref.update({ checkoutEncerradoEm: d.agora() });
          continue;
        }
        try { await programarCheckout(p, fim, db); } catch { /* tenta novamente na próxima varredura */ }
      }
      if (docs.length < 100) return;
      cursor = docs.at(-1);
    }
  }

  async function criarPreferencia(req, res) {
    const config = configuracao();
    // O bloqueio de produção também deve impedir a retomada de checkouts já existentes.
    if ((config.ambiente || 'TESTE').trim().toUpperCase() === 'PRODUCAO' && config.splitAtivo !== true) {
      falhar(503, 'Novas cobranças reais estão bloqueadas até a conclusão do isolamento financeiro.');
    }
    if (!config.splitAtivo && !config.accessToken) falhar(503, 'Pagamentos de teste não configurados.');
    if (!req.headers['content-type']?.startsWith('application/json')) falhar(415, 'Use application/json.');
    const corpo = await lerJson(req);
    const caronaId = corpo?.caronaId;
    if (typeof caronaId !== 'string' || !ID_SEGURO.test(caronaId)) falhar(400, 'Carona inválida.');
    const uid = await autenticar(req);
    const db = banco();

    // Valores e passageiroUid enviados pelo app são ignorados: tudo vem do Firestore.
    const solicitacaoId = `${caronaId}_${uid}`;
    const solicitacao = await db.collection('solicitacoes_caronas').doc(solicitacaoId).get();
    if (!solicitacao.exists) falhar(404, 'Solicitação não encontrada.');
    const pedido = solicitacao.data() || {};
    if (pedido.passageiroUid !== uid || pedido.caronaId !== caronaId) falhar(403, 'Solicitação não pertence a este passageiro.');
    if (pedido.status !== 'ACEITA') falhar(409, 'O pagamento só é liberado após o motorista aceitar o pedido.');

    const carona = await db.collection('caronas').doc(caronaId).get();
    if (!carona.exists) falhar(404, 'Carona não encontrada.');
    const dadosCarona = carona.data() || {};
    if (dadosCarona.status === 'CANCELADA') falhar(409, 'Esta carona foi cancelada.');
    if (!caronaAceitaPagamento(dadosCarona, d.agora().getTime())) falhar(409, 'Esta carona não aceita mais pagamentos (cancelada, concluída ou expirada).');
    if (!dadosCarona.motoristaUid || dadosCarona.motoristaUid !== pedido.motoristaUid || dadosCarona.motoristaUid === uid) {
      falhar(409, 'Dados da carona inconsistentes.');
    }
    const valores = calcularValores(dadosCarona.valor);
    if (!valores || valores.baseCentavos < MINIMO_CENTAVOS) falhar(422, 'O valor-base mínimo para pagamento é R$ 2,50.');
    if (valores.baseCentavos > MAXIMO_CENTAVOS) falhar(422, 'Valor-base acima do limite permitido no ambiente de teste.');

    const pagamentosDoPedido = db.collection('pagamentos').where('solicitacaoId', '==', solicitacaoId);
    function conferirTentativas(docs) {
      const existente = pagamentoQueBloqueiaCheckout(docs.map(doc => doc.data()));
      if (existente) falhar(409, existente.status === 'APROVADO' ? 'Esta solicitação já foi paga.' : 'Já existe um pagamento desta carona. Consulte o resultado antes de tentar novamente.');
    }
    const tentativas = (await pagamentosDoPedido.get()).docs;
    const anterior = pagamentoQueBloqueiaCheckout(tentativas.map(doc => ({ ...doc.data(), id: doc.id })));
    if (anterior) {
      const confira = anterior.passageiroUid === uid && anterior.caronaId === caronaId
        ? await conferirPreferenciaAnterior(db, anterior, config) : null;
      if (confira?.url) {
        const caronaAtual = (await db.collection('caronas').doc(caronaId).get()).data();
        const pedidoAtual = (await db.collection('solicitacoes_caronas').doc(solicitacaoId).get()).data();
        const atual = pagamentoQueBloqueiaCheckout((await pagamentosDoPedido.get()).docs.map(doc => ({ ...doc.data(), id: doc.id })));
        const agora = d.agora().getTime();
        const fimGravado = millis(atual?.checkoutVenceEm);
        if (atual?.id !== anterior.id || !preferenciaSemCobranca(atual) || atual.checkoutEncerradoEm
          || pedidoAtual?.status !== 'ACEITA' || !caronaAceitaPagamento(caronaAtual, agora) || confira.fim <= agora
          || confira.fim > millis(caronaAtual.dataHoraSaida) || (fimGravado !== null && confira.fim > fimGravado)) {
          falhar(409, 'O checkout anterior não está mais disponível. Atualize a situação do pagamento.');
        }
        respostaCheckout(res, 200, anterior, confira.url);
        return;
      }
      if (!confira?.expirada) {
        if (preferenciaSemCobranca(anterior) && (anterior.split === true) !== (config.splitAtivo === true)) {
          falhar(409, 'A preferência anterior foi criada em outro modo de teste. Aguarde a expiração e atualize a situação antes de tentar novamente.');
        }
        conferirTentativas(tentativas);
      }
    }

    // Split 1:1 (desligado por padrão): usa a conta OAuth do motorista e marketplace_fee.
    const ambiente = (config.ambiente || 'TESTE').trim().toUpperCase();
    if (!['TESTE', 'PRODUCAO'].includes(ambiente)) falhar(503, 'Configure um ambiente Mercado Pago válido (TESTE ou PRODUCAO).');
    const emProducao = ambiente === 'PRODUCAO';
    if (emProducao) {
      if (config.testeCompradores?.length || config.testeVendedores?.length || config.testeMarketplaces?.length
        || config.compradoresSplit?.size || config.meioDemonstracao) {
        falhar(503, 'A configuração de produção não permite contas ou modos de teste.');
      }
      if (!/^https:\/\/[^\s/]+/.test(config.baseUrl)) {
        falhar(503, 'A operação em produção exige PUBLIC_BASE_URL HTTPS válida.');
      }
    }
    let split = null;
    if (config.splitAtivo) {
      const modoTeste = emProducao ? 'PRODUCAO' : (config.oauthModoTeste || 'SANDBOX');
      if (!emProducao && !['SANDBOX', 'CONTAS_FICTICIAS'].includes(modoTeste)) {
        falhar(503, 'Configure um modo de teste OAuth válido para o split.');
      }
      const modoFicticio = !emProducao && modoTeste === 'CONTAS_FICTICIAS';
      const campoCheckout = config.urlCheckoutSplit || (emProducao ? 'init_point' : 'sandbox_init_point');
      if (!['init_point', 'sandbox_init_point'].includes(campoCheckout)) {
        falhar(503, 'Configure uma URL de checkout válida para o split.');
      }
      const metodo = config.metodoSplit || 'PIX';
      const meios = meiosDoSplit(metodo);
      if (!meios || (metodo === 'PIX' && config.restringirPix !== true)) falhar(503, 'Configure um meio de pagamento válido para o split.');
      if (emProducao && (metodo !== 'PIX' || campoCheckout !== 'init_point' || config.restringirPix !== true)) {
        falhar(503, 'A operação em produção exige Pix exclusivo e init_point.');
      }
      if (modoFicticio && (metodo !== 'SALDO' || campoCheckout !== 'init_point' || config.restringirPix !== true)) {
        falhar(503, 'A homologação por contas fictícias exige método SALDO, init_point e restrição Pix preservada.');
      }
      const tarifaBp = { PIX: config.tarifaBp, CARTAO: config.tarifaCartaoBp, SALDO: config.tarifaSaldoBp }[metodo];
      if (!Number.isSafeInteger(tarifaBp)) falhar(503, 'Configure a tarifa estimada do meio escolhido para o split.');
      let comprador = null;
      if (!emProducao) {
        if (!config.compradoresSplit?.size || !config.testeCompradores?.length) {
          falhar(503, 'Configure o vínculo entre o passageiro e o comprador de teste no servidor.');
        }
        if (modoFicticio && !config.testeMarketplaces?.length) {
          falhar(503, 'Configure a conta Marketplace fictícia autorizada no servidor.');
        }
        comprador = config.compradoresSplit.get(uid);
        if (!comprador || !config.testeCompradores.includes(comprador)) falhar(403, 'Este passageiro não está autorizado para o teste de split.');
      }
      const conta = await oauth.obterContaMotorista(dadosCarona.motoristaUid);
      if (!conta) falhar(409, 'O motorista ainda não vinculou a conta do Mercado Pago.');
      if (emProducao) {
        if (!contaOAuthRealVerificada(conta)) {
          falhar(403, 'O vínculo OAuth do motorista não corresponde a uma conta real de produção.');
        }
      } else if (!contaOAuthTesteVerificada(conta) || comprador === conta.collectorId) {
        falhar(403, 'O split exige contas de teste distintas e uma credencial de teste verificada do motorista.');
      }
      let marketplace = null;
      if (emProducao) {
        try {
          marketplace = await oauth.confirmarMarketplaceReal();
        } catch (erro) {
          falhar(erro?.status || 403, erro?.message || 'Não foi possível confirmar a conta Marketplace real.');
        }
        if (!marketplace || marketplace.marketplaceId !== conta.marketplaceId
          || marketplace.clientId !== conta.clientId || marketplace.marketplaceId === conta.collectorId
          || (config.marketplaceProducaoId && marketplace.marketplaceId !== config.marketplaceProducaoId)) {
          falhar(403, 'A conta Marketplace real não coincide com o vínculo OAuth do motorista.');
        }
      } else if (modoFicticio) {
        if (!contaOAuthFicticiaVerificada(conta) || !config.testeMarketplaces.includes(conta.marketplaceId)) {
          falhar(403, 'O vínculo OAuth do motorista não corresponde à homologação por contas fictícias.');
        }
        try {
          marketplace = await oauth.confirmarMarketplaceFicticio();
        } catch (erro) {
          falhar(erro?.status || 403, erro?.message || 'Não foi possível confirmar a conta Marketplace fictícia.');
        }
        if (!marketplace || !config.testeMarketplaces.includes(marketplace.marketplaceId)
          || marketplace.marketplaceId !== conta.marketplaceId || marketplace.clientId !== conta.clientId
          || marketplace.marketplaceId === conta.collectorId || marketplace.marketplaceId === comprador) {
          falhar(403, 'O split por contas fictícias exige três contas de teste distintas (Marketplace, motorista e comprador).');
        }
      } else if ((conta.modoTeste || 'SANDBOX') !== 'SANDBOX') {
        falhar(403, 'O vínculo OAuth do motorista pertence a outro modo de teste.');
      }
      const calculo = calcularSplit({ baseCentavos: valores.baseCentavos, taxaCentavos: valores.taxaCentavos, tarifaBp });
      if (!calculo.viavel) falhar(422, 'Valor insuficiente para dividir o pagamento.');
      const titular = await mercadoPago('/users/me', { token: conta.accessToken });
      if (!titular.ok || idMp(titular.dados?.id) !== conta.collectorId) {
        falhar(403, 'Não foi possível confirmar a conta vinculada ao motorista.');
      }
      if (emProducao && (titular.dados?.site_id !== 'MLB'
        || (Array.isArray(titular.dados?.tags) && titular.dados.tags.includes('test_user')))) {
        falhar(403, 'Contas fictícias não são permitidas em produção. O motorista deve vincular uma conta real brasileira.');
      }
      if (modoFicticio && (titular.dados?.site_id !== 'MLB'
        || !Array.isArray(titular.dados?.tags) || !titular.dados.tags.includes('test_user'))) {
        falhar(403, 'O Mercado Pago não confirmou que a conta vinculada ao motorista é uma conta fictícia brasileira.');
      }
      split = { calculo, conta, comprador, metodo, meios, tarifaBp, campoCheckout, modoTeste, marketplace };
    }

    let coletorTeste = null;
    let demonstracao = null;
    if (!split && config.meioDemonstracao) {
      const metodo = config.meioDemonstracao;
      if (!['SALDO', 'CARTAO'].includes(metodo) || !config.testeVendedores?.length || !config.testeCompradores?.length) {
        falhar(503, 'Configure o meio e as contas autorizadas da demonstração sem split.');
      }
      const comprador = config.compradoresSplit?.get(uid);
      if (!comprador || !config.testeCompradores.includes(comprador)) {
        falhar(403, 'Este passageiro não está autorizado para a demonstração sem split.');
      }
      demonstracao = { metodo, comprador };
    }
    if (!split && !config.testeVendedores?.length && !config.accessToken.startsWith('TEST-')) {
      falhar(503, 'Configure os IDs de teste antes de criar pagamentos com esta credencial.');
    }
    if (!split && config.testeVendedores?.length) {
      if (!config.testeCompradores?.length) falhar(503, 'Configure o comprador de teste autorizado.');
      const titular = await mercadoPago('/users/me', { token: config.accessToken });
      coletorTeste = idMp(titular.dados?.id);
      if (!titular.ok || !config.testeVendedores.includes(coletorTeste)) falhar(503, 'As credenciais não correspondem a um vendedor de teste autorizado.');
      if (demonstracao && (demonstracao.comprador === coletorTeste || titular.dados.site_id !== 'MLB'
        || !Array.isArray(titular.dados.tags) || !titular.dados.tags.includes('test_user'))) {
        falhar(503, 'O Mercado Pago não confirmou o vendedor brasileiro de teste da demonstração.');
      }
    }

    const ref = db.collection('pagamentos').doc();
    const pagamentoId = ref.id;
    const partida = millis(dadosCarona.dataHoraSaida);
    const venceEm = Math.min(partida, d.agora().getTime() + VIGENCIA_CHECKOUT_MS);
    const corpoPreferencia = {
      items: [{
        id: caronaId,
        title: emProducao ? 'Carona Hitchhike' : 'Carona Hitchhike (pagamento de teste)',
        quantity: 1,
        currency_id: 'BRL',
        unit_price: reais(valores.totalCentavos)
      }],
      external_reference: pagamentoId,
      statement_descriptor: 'HITCHHIKE',
      expires: true,
      expiration_date_from: d.agora().toISOString(),
      expiration_date_to: new Date(venceEm).toISOString()
    };
    if (split) {
      corpoPreferencia.marketplace_fee = reais(split.calculo.marketplaceFeeCentavos);
      corpoPreferencia.payment_methods = split.meios;
    }
    if (demonstracao) corpoPreferencia.payment_methods = meiosDoSplit(demonstracao.metodo);
    if (/^https:\/\/[^\s/]+/.test(config.baseUrl)) {
      // No split o pid indica qual conta de motorista consultar; a aprovação continua dependendo da assinatura e da API.
      corpoPreferencia.notification_url = `${config.baseUrl}/api/pagamentos/webhook?source_news=webhooks${split ? `&pid=${pagamentoId}` : ''}`;
      const retorno = `${config.baseUrl}/api/pagamentos/retorno`;
      corpoPreferencia.back_urls = { success: retorno, pending: retorno, failure: retorno };
      corpoPreferencia.auto_return = 'approved';
    }
    const agora = d.agora();
    const reserva = {
      id: pagamentoId,
      caronaId,
      solicitacaoId,
      passageiroUid: uid,
      motoristaUid: dadosCarona.motoristaUid,
      valorBaseCentavos: valores.baseCentavos,
      taxaCentavos: valores.taxaCentavos,
      totalCentavos: valores.totalCentavos,
      valorBase: reais(valores.baseCentavos),
      taxa: reais(valores.taxaCentavos),
      total: reais(valores.totalCentavos),
      taxaPercentual: TAXA_PERCENTUAL,
      moeda: 'BRL',
      ambiente,
      status: 'PENDENTE',
      mpPreferenceId: null,
      mpPaymentId: null,
      mpStatus: null,
      checkoutEmCriacao: true,
      checkoutVenceEm: null,
      ...(split ? {
        split: true,
        splitModoTeste: split.modoTeste,
        splitIsolamentoFicticioConfirmado: false,
        splitCheckoutUrl: split.campoCheckout,
        mpCollectorId: split.conta.collectorId,
        mpPayerId: split.comprador,
        ...(split.marketplace ? { mpMarketplaceId: split.marketplace.marketplaceId, mpClientId: split.marketplace.clientId } : {}),
        splitPreferenciaConfirmada: false,
        marketplaceFeeCentavos: split.calculo.marketplaceFeeCentavos,
        tarifaEstimadaCentavos: split.calculo.tarifaEstimadaCentavos,
        tarifaEstimadaBp: split.tarifaBp,
        motoristaPrevistoCentavos: split.calculo.motoristaPrevistoCentavos,
        somentePix: split.metodo === 'PIX',
        splitMetodo: split.metodo,
        reconciliacao: 'PENDENTE',
        divergenciaFinanceira: false
      } : {
        split: false,
        ...(coletorTeste ? { mpCollectorId: coletorTeste } : {}),
        ...(demonstracao ? { demonstracaoMetodo: demonstracao.metodo, mpPayerId: demonstracao.comprador } : {})
      }),
      criadoEm: agora,
      atualizadoEm: agora
    };
    await db.runTransaction(async tx => {
      const caronaAtual = await tx.get(db.collection('caronas').doc(caronaId));
      const pedidoRef = db.collection('solicitacoes_caronas').doc(solicitacaoId);
      const pedidoAtual = await tx.get(pedidoRef);
      const anteriores = await tx.get(pagamentosDoPedido);
      if (!caronaAtual.exists || !caronaAceitaPagamento(caronaAtual.data(), d.agora().getTime())
        || millis(caronaAtual.data().dataHoraSaida) !== partida || caronaAtual.data().valor !== dadosCarona.valor
        || pedidoAtual.data()?.status !== 'ACEITA') falhar(409, 'O prazo para pagar esta carona foi encerrado.');
      conferirTentativas(anteriores.docs);
      // O mesmo documento de solicitação serializa criações concorrentes, inclusive em instâncias diferentes.
      tx.update(pedidoRef, { ultimoCheckoutId: pagamentoId });
      tx.set(ref, reserva);
    });

    let criada;
    const caronaAntesDoEnvio = (await db.collection('caronas').doc(caronaId).get()).data();
    const checkoutBloqueado = !caronaAceitaPagamento(caronaAntesDoEnvio, d.agora().getTime());
    if (checkoutBloqueado) {
      criada = { ok: false, status: 400 };
    } else {
      try {
        criada = await mercadoPago('/checkout/preferences', { method: 'POST', body: corpoPreferencia, chaveIdempotencia: pagamentoId, token: split?.conta.accessToken });
      } catch { /* Resposta ambígua: a reserva impede uma segunda criação. */ }
    }
    const expiracao = Date.parse(criada?.dados?.expiration_date_to);
    const vigenciaConfirmada = criada?.dados?.expires === true && Number.isFinite(expiracao) && expiracao <= venceEm;
    const prefId = typeof criada?.dados?.id === 'string' ? criada.dados.id : null;
    if (!criada?.ok || !prefId) {
      const rejeitada = criada && [400, 401, 403, 404, 422].includes(criada.status);
      await db.runTransaction(async tx => {
        const p = (await tx.get(ref)).data();
        tx.update(ref, {
          checkoutEmCriacao: false, checkoutIncerto: !rejeitada,
          ...(p.status === 'PENDENTE' && !p.mpPaymentId ? { status: rejeitada ? 'RECUSADO' : 'DIVERGENTE' } : {}),
          atualizadoEm: d.agora()
        });
      });
      if (checkoutBloqueado) falhar(409, 'O prazo para pagar esta carona foi encerrado.');
      console.warn('Criação de checkout de teste não confirmada.', { http: criada?.status ?? null, modo: modoCheckout(reserva), rejeitada: Boolean(rejeitada) });
      falhar(502, rejeitada ? 'Não foi possível criar o checkout de teste. Tente novamente.' : 'O checkout anterior precisa de conferência antes de uma nova tentativa.');
    }
    const campoCheckout = split ? split.campoCheckout : config.urlCheckout;
    const urlCheckout = urlCheckoutMp(criada.dados?.[campoCheckout], prefId, campoCheckout);
    const clientIdPreferencia = criada.dados.client_id !== undefined && criada.dados.client_id !== null
      ? String(criada.dados.client_id) : null;
    const splitConfirmado = split && Boolean(urlCheckout) && vigenciaConfirmada
      && idMp(criada.dados.collector_id) === split.conta.collectorId
      && criada.dados.external_reference === pagamentoId
      && criada.dados.marketplace_fee === corpoPreferencia.marketplace_fee
      && (!split.marketplace || !clientIdPreferencia || clientIdPreferencia === split.marketplace.clientId);
    const isolamentoFicticioConfirmado = Boolean(splitConfirmado && split.modoTeste === 'CONTAS_FICTICIAS'
      && split.marketplace && split.metodo === 'SALDO');
    const demonstracaoConfirmada = !demonstracao || (idMp(criada.dados.collector_id) === coletorTeste
      && criada.dados.external_reference === pagamentoId && criada.dados.marketplace_fee === 0);
    const checkoutDisponivel = await db.runTransaction(async tx => {
      const atual = (await tx.get(ref)).data();
      const disponivel = atual.status === 'PENDENTE' && !atual.mpPaymentId;
      tx.update(ref, {
        mpPreferenceId: prefId, checkoutEmCriacao: false,
        checkoutVenceEm: vigenciaConfirmada ? new Date(expiracao) : null, atualizadoEm: d.agora(),
        ...(split ? {
          splitPreferenciaConfirmada: splitConfirmado,
          splitIsolamentoFicticioConfirmado: isolamentoFicticioConfirmado
        } : {}),
        ...(disponivel ? { status: 'PREFERENCIA_CRIADA' } : {})
      });
      return disponivel;
    });
    if (split && !splitConfirmado) {
      console.warn('Preferência com split não confirmada.', { http: criada.status, vigenciaConfirmada, urlConfirmada: Boolean(urlCheckout) });
      void programarCheckout({ id: pagamentoId, ambiente }, d.agora().getTime(), db).catch(() => {});
      falhar(502, 'O Mercado Pago não confirmou a preferência com split. Consulte a cobrança existente.');
    }
    if (!vigenciaConfirmada || typeof urlCheckout !== 'string' || !demonstracaoConfirmada) {
      if (demonstracao && !demonstracaoConfirmada) {
        void programarCheckout({ id: pagamentoId, ambiente }, d.agora().getTime(), db).catch(() => {});
      }
      console.warn('Checkout com resposta inconclusiva.', { http: criada.status, vigenciaConfirmada, urlConfirmada: Boolean(urlCheckout) });
      falhar(502, 'O Mercado Pago não confirmou os dados do checkout. Consulte a cobrança existente antes de tentar novamente.');
    }
    const caronaDepois = await db.collection('caronas').doc(caronaId).get();
    if (!caronaDepois.exists || !caronaAceitaPagamento(caronaDepois.data() || {}, d.agora().getTime())) {
      void programarCheckout({ id: pagamentoId, ambiente }, d.agora().getTime(), db).catch(() => {});
      falhar(409, 'O prazo da carona encerrou durante a criação do checkout. Consulte o pagamento registrado.');
    }
    const atual = pagamentoQueBloqueiaCheckout((await pagamentosDoPedido.get()).docs.map(doc => ({ ...doc.data(), id: doc.id })));
    if (!checkoutDisponivel || atual?.id !== pagamentoId || !preferenciaSemCobranca(atual)
      || atual.checkoutEncerradoEm || expiracao <= d.agora().getTime()) {
      void programarCheckout({ id: pagamentoId, ambiente }, d.agora().getTime(), db).catch(() => {});
      falhar(409, 'O checkout não está mais disponível. Atualize a situação do pagamento.');
    }
    respostaCheckout(res, 201, reserva, urlCheckout);
  }

  async function consultarStatus(req, res, pagamentoId) {
    const uid = await autenticar(req);
    const db = banco();
    const ref = db.collection('pagamentos').doc(pagamentoId);
    let doc = await ref.get();
    const inicial = doc.exists ? doc.data() || {} : null;
    if (!inicial || (inicial.passageiroUid !== uid && inicial.motoristaUid !== uid)) falhar(404, 'Pagamento não encontrado.');
    let consultaMp = 'nao_necessaria';
    const precisaConciliar = inicial.status !== 'APROVADO' || (inicial.split === true && inicial.reconciliacao === 'INDISPONIVEL');
    if (precisaConciliar && inicial.passageiroUid === uid) {
      try {
        let token = d.config().accessToken;
        if (inicial.split === true) token = await tokenDoSplit(inicial);
        consultaMp = token && (await reconciliarExistente(db, pagamentoId, inicial, token)) ? 'ok' : 'indisponivel';
        if (consultaMp === 'ok') void encerrarCheckoutComPagamentoRegistrado(db, pagamentoId).catch(() => {});
      } catch {
        consultaMp = 'indisponivel';
      }
      doc = await ref.get();
    }
    if (inicial.passageiroUid === uid && doc.data()?.reembolso) {
      try {
        if (await reembolsos.processar(pagamentoId, 'consulta')) doc = await ref.get();
      } catch { consultaMp = 'indisponivel'; }
    }
    const p = doc.data() || {};
    json(res, 200, {
      pagamentoId,
      modoCheckout: modoCheckout(p),
      status: statusPagamentoExibicao(p, d.agora().getTime()),
      valorBase: p.valorBase,
      taxa: p.taxa,
      total: p.total,
      mpStatus: p.mpStatus ?? null,
      reembolso: reembolsoPublico(p.reembolso),
      atualizadoEm: data(p.atualizadoEm)?.toISOString() ?? null,
      consultaMp
    });
  }

  async function receberWebhook(req, res, url) {
    const config = configuracao({ exigirSegredo: true });
    const corpo = await lerJson(req);
    const dataId = String(url.searchParams.get('data.id') ?? corpo?.data?.id ?? '');
    const tipo = url.searchParams.get('type') ?? url.searchParams.get('topic') ?? corpo?.type ?? corpo?.topic;
    const cabecalhoAssinatura = req.headers['x-signature'];
    // IPN legado (?topic=...&id=...) nunca traz x-signature e não pode ser autenticado: é confirmado sem processar nada.
    // A confirmação do pagamento continua dependendo de Webhook assinado e da consulta autenticada à API.
    if (!cabecalhoAssinatura && url.searchParams.has('topic') && !url.searchParams.has('type') && !url.searchParams.has('data.id') && !corpo?.type && !corpo?.data?.id) {
      json(res, 200, { ok: true, ignorado: 'ipn_legado_sem_assinatura' });
      return;
    }
    const segredos = [...new Set(String(config.webhookSecret || '').split(',').map(s => s.trim()).filter(Boolean))];
    const valida = segredos.some(segredo => assinaturaWebhookValida({
      segredo,
      xSignature: cabecalhoAssinatura,
      xRequestId: req.headers['x-request-id'],
      dataId
    }));
    if (!valida) {
      // Diagnóstico sem segredos nem identificadores: indica qual elemento da assinatura falta ou diverge.
      console.warn('Webhook de pagamento rejeitado: assinatura inválida.', {
        assinatura: typeof cabecalhoAssinatura === 'string',
        requestId: typeof req.headers['x-request-id'] === 'string',
        dataIdNaUrl: url.searchParams.has('data.id'),
        tipo: typeof tipo === 'string' ? tipo.slice(0, 30) : null,
        segredosConfigurados: segredos.length
      });
      falhar(401, 'Assinatura inválida.');
    }
    if (tipo !== 'payment' || !ID_MP.test(dataId)) {
      json(res, 200, { ok: true, ignorado: 'evento_nao_tratado' });
      return;
    }
    const db = banco();
    // Pagamentos em split pertencem à conta do motorista: a consulta usa o token dele (via pid).
    let token = config.accessToken;
    const pid = url.searchParams.get('pid');
    if (pid === null && (config.ambiente || 'TESTE').trim().toUpperCase() === 'PRODUCAO') {
      json(res, 200, { ok: true, ignorado: 'evento_sem_contexto_split' });
      return;
    }
    if (pid !== null) {
      if (!ID_SEGURO.test(pid)) {
        json(res, 200, { ok: true, ignorado: 'referencia_split_invalida' });
        return;
      }
      const alvo = await db.collection('pagamentos').doc(pid).get();
      if (alvo.data()?.split !== true) {
        json(res, 200, { ok: true, ignorado: 'referencia_split_invalida' });
        return;
      }
      try { token = await tokenDoSplit(alvo.data()); } catch { token = ''; }
    }
    if (!token) falhar(503, 'Pagamentos de teste não configurados.');
    let consulta;
    try { consulta = await mercadoPago(`/v1/payments/${dataId}`, { token }); } catch { consulta = null; }
    if (!consulta || consulta.status >= 500 || consulta.status === 429) falhar(502, 'Mercado Pago indisponível. Tente novamente.');
    if (!consulta.ok || idMp(consulta.dados?.id) !== dataId) {
      json(res, 200, { ok: true, ignorado: 'pagamento_nao_encontrado' });
      return;
    }
    const referencia = consulta.dados.external_reference;
    if ((pid !== null && referencia !== pid) || (pid === null && typeof referencia === 'string'
      && ID_SEGURO.test(referencia) && (await db.collection('pagamentos').doc(referencia).get()).data()?.split === true)) {
      json(res, 200, { ok: true, ignorado: 'referencia_split_invalida' });
      return;
    }
    if (pid && (consulta.dados.status === 'refunded' || consulta.dados.transaction_amount_refunded > 0)) {
      const p = (await db.collection('pagamentos').doc(pid).get()).data();
      if (p?.splitModoTeste === 'CONTAS_FICTICIAS' && p.status === 'APROVADO' && p.reembolso && p.mpPaymentId === dataId
          && validarPagamento(p, consulta.dados, pid, config, true)) {
        const reembolso = await reembolsos.processar(pid, 'consulta');
        if (consulta.dados.status === 'refunded') {
          json(res, 200, { ok: true, resultado: reembolso?.status || 'notificacao_de_devolucao_recebida' });
          return;
        }
      }
    }
    const resultado = await aplicarPagamentoMp(db, consulta.dados);
    if (resultado.status) void encerrarCheckoutComPagamentoRegistrado(db, consulta.dados.external_reference).catch(() => {});
    json(res, 200, { ok: true, resultado: resultado.ignorado || resultado.status });
  }

  const tratar = async function tratarPagamentos(req, res, url) {
    const caminho = url.pathname;
    try {
      let status;
      if (caminho.startsWith('/api/mercadopago/oauth/')) {
        if (!(await oauth.tratar(req, res, url, autenticar))) falhar(404, 'Rota não encontrada.');
        return true;
      }
      if (caminho === '/api/pagamentos/preferencia') {
        if (req.method !== 'POST') falhar(405, 'Método não permitido.');
        await criarPreferencia(req, res);
      } else if (caminho === '/api/pagamentos/webhook') {
        if (req.method !== 'POST') falhar(405, 'Método não permitido.');
        await receberWebhook(req, res, url);
      } else if (caminho === '/api/pagamentos/retorno') {
        if (req.method !== 'GET') falhar(405, 'Método não permitido.');
        // Página informativa: o resultado NUNCA é lido da URL de retorno.
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hitchhike</title><p>Pagamento enviado para confirmação. Volte ao aplicativo Hitchhike para ver o resultado.</p>');
      } else if ((status = /^\/api\/pagamentos\/([A-Za-z0-9_-]{1,128})\/status$/.exec(caminho))) {
        if (req.method !== 'GET') falhar(405, 'Método não permitido.');
        await consultarStatus(req, res, status[1]);
      } else {
        falhar(404, 'Rota não encontrada.');
      }
    } catch (erro) {
      if (erro.status) json(res, erro.status, { error: erro.message });
      else {
        console.error(`Falha inesperada no módulo de pagamentos (${erro.name}).`);
        json(res, 500, { error: 'Erro interno. Tente novamente.' });
      }
    }
    return true;
  };
  tratar.programarCheckout = programarCheckout;
  tratar.conferirCheckoutSemCobranca = async p => {
    if (!await programarCheckout(p, d.agora().getTime())) return false;
    return (await conferirPreferenciaAnterior(banco(), p, d.config()))?.expirada === true;
  };
  tratar.varrerCheckouts = varrerCheckouts;
  tratar.varrerReembolsos = reembolsos.varrer;
  tratar.tentarReembolso = (id, autor) => reembolsos.processar(id, 'manual', autor);
  tratar.conferirReembolso = (id, autor) => reembolsos.processar(id, 'conferir', autor);
  tratar.reembolsosHabilitados = () => d.config().reembolsosAtivos === true;
  return tratar;
}

export const tratarPagamentos = criarTratadorPagamentos();
