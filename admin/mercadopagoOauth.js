// Vínculo OAuth do motorista com o Mercado Pago (Split 1:1) — somente ambiente de TESTE.
// Tokens ficam apenas no SQLite do backend, cifrados com AES-256-GCM. Nunca vão ao app,
// ao Firestore, aos logs ou ao repositório. Credenciais só via variáveis de ambiente.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const MP_API = 'https://api.mercadopago.com';
const MP_AUTH = 'https://auth.mercadopago.com.br/authorization';
const VALIDADE_STATE_MS = 10 * 60 * 1000;
const MARGEM_RENOVACAO_MS = 5 * 60 * 1000;
const ID_MP = /^[1-9]\d{0,19}$/;
const AMBIENTES = ['TESTE', 'PRODUCAO'];
const MODOS_TESTE = ['SANDBOX', 'CONTAS_FICTICIAS'];
const ERROS = {
  metodo_invalido: [405, 'Método não permitido.'],
  oauth_nao_configurado: [503, 'O vínculo com o Mercado Pago ainda não está configurado no servidor.'],
  codigo_invalido: [400, 'O Mercado Pago não enviou um código válido. Inicie novamente pelo aplicativo.'],
  state_invalido: [400, 'O retorno da autorização é inválido. Inicie novamente pelo aplicativo.'],
  state_expirado: [400, 'A autorização expirou. Inicie novamente pelo aplicativo.'],
  state_utilizado: [400, 'Este retorno não corresponde à autorização já processada. Inicie novamente pelo aplicativo.'],
  autorizacao_cancelada: [400, 'A autorização foi cancelada ou recusada no Mercado Pago. Volte ao aplicativo para tentar novamente.'],
  autorizacao_recusada: [400, 'O Mercado Pago recusou a autorização. Inicie novamente pelo aplicativo.'],
  concessao_invalida: [400, 'O Mercado Pago recusou o código ou a configuração de retorno. Inicie novamente pelo aplicativo.'],
  cliente_recusado: [502, 'O Mercado Pago recusou a configuração OAuth do servidor. Procure o suporte.'],
  producao_bloqueada: [403, 'O Mercado Pago não confirmou credenciais de teste autorizadas. Use uma conta de motorista de teste autorizada.'],
  conta_ficticia_bloqueada: [403, 'Contas de teste não são permitidas em produção. Vincule uma conta real brasileira do Mercado Pago.'],
  marketplace_nao_confirmado: [403, 'O Mercado Pago não confirmou a conta Marketplace autorizada para esta aplicação.'],
  conta_nao_autorizada: [403, 'Esta conta do Mercado Pago não está autorizada para o vínculo.'],
  identidade_nao_confirmada: [502, 'Não foi possível confirmar a identidade da conta no Mercado Pago.'],
  resposta_invalida: [502, 'O Mercado Pago retornou credenciais incompletas. Tente novamente pelo aplicativo.'],
  mp_indisponivel: [502, 'O Mercado Pago está temporariamente indisponível. Volte ao aplicativo e tente novamente.'],
  erro_interno: [500, 'Não foi possível salvar o vínculo. Tente novamente pelo aplicativo.']
};

function falhar(codigo) {
  const [status, mensagem] = ERROS[codigo];
  throw Object.assign(new Error(mensagem), { status, codigo });
}

const codigoSeguro = erro => Object.hasOwn(ERROS, erro?.codigo) ? erro.codigo : 'erro_interno';
const idMp = id => (typeof id === 'string' || Number.isSafeInteger(id)) && ID_MP.test(String(id)) ? String(id) : null;

function idsMotoristas(valor) {
  const ids = (valor || '').split(',').map(id => id.trim());
  return ids.every(id => ID_MP.test(id)) ? ids : [];
}

function json(res, status, dados) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(dados));
}

function pagina(res, status, titulo, texto) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hitchhike</title><h3>${titulo}</h3><p>${texto}</p>`);
}

const sha256 = texto => createHash('sha256').update(texto).digest('hex');

/** Chave de 32 bytes em hex (64 caracteres) ou base64. Retorna null se inválida. */
export function lerChaveCifra(valor) {
  if (typeof valor !== 'string') return null;
  const texto = valor.trim();
  if (/^[a-fA-F0-9]{64}$/.test(texto)) return Buffer.from(texto, 'hex');
  if (/^[A-Za-z0-9+/]{43}=$/.test(texto)) {
    const bytes = Buffer.from(texto, 'base64');
    return bytes.length === 32 ? bytes : null;
  }
  return null;
}

export function cifrar(texto, chave) {
  const iv = randomBytes(12);
  const cifra = createCipheriv('aes-256-gcm', chave, iv);
  const dados = Buffer.concat([cifra.update(texto, 'utf8'), cifra.final()]);
  return ['v1', iv.toString('base64'), cifra.getAuthTag().toString('base64'), dados.toString('base64')].join(':');
}

export function decifrar(registro, chave) {
  const [versao, iv, tag, dados] = String(registro).split(':');
  if (versao !== 'v1' || !iv || !tag || !dados) throw new Error('Registro cifrado inválido.');
  const decifra = createDecipheriv('aes-256-gcm', chave, Buffer.from(iv, 'base64'));
  decifra.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decifra.update(Buffer.from(dados, 'base64')), decifra.final()]).toString('utf8');
}

/** Credencial interna emitida somente após verificar o grant, a lista autorizada e o titular. */
export function contaOAuthTesteVerificada(conta) {
  return conta?.sandboxVerificado === true && Boolean(idMp(conta.collectorId))
    && typeof conta.accessToken === 'string' && conta.accessToken.trim().length > 0;
}

/** Credencial interna emitida somente no modo CONTAS_FICTICIAS com Marketplace e aplicação confirmados. */
export function contaOAuthFicticiaVerificada(conta) {
  return contaOAuthTesteVerificada(conta)
    && conta.modoTeste === 'CONTAS_FICTICIAS'
    && Boolean(idMp(conta.marketplaceId))
    && conta.marketplaceId !== conta.collectorId
    && typeof conta.clientId === 'string' && conta.clientId.trim().length > 0;
}

/** Credencial interna emitida somente em PRODUCAO com conta real brasileira e Marketplace real confirmados. */
export function contaOAuthRealVerificada(conta) {
  return conta?.sandboxVerificado === true
    && conta.modoTeste === 'PRODUCAO'
    && Boolean(idMp(conta.collectorId))
    && Boolean(idMp(conta.marketplaceId))
    && conta.marketplaceId !== conta.collectorId
    && typeof conta.clientId === 'string' && conta.clientId.trim().length > 0
    && typeof conta.accessToken === 'string' && conta.accessToken.startsWith('APP_USR-');
}

export function criarOauthMercadoPago(deps = {}) {
  const d = {
    config: () => ({
      ambiente: (process.env.MERCADOPAGO_AMBIENTE || 'TESTE').trim().toUpperCase(),
      clientId: process.env.MERCADOPAGO_CLIENT_ID || '',
      clientSecret: process.env.MERCADOPAGO_CLIENT_SECRET || '',
      redirectUri: process.env.MERCADOPAGO_REDIRECT_URI || '',
      chave: lerChaveCifra(process.env.MERCADOPAGO_TOKEN_KEY || ''),
      motoristasTeste: idsMotoristas(process.env.MERCADOPAGO_OAUTH_TEST_DRIVER_IDS),
      modoTeste: process.env.MERCADOPAGO_OAUTH_TEST_MODE || 'SANDBOX',
      marketplacesTeste: idsMotoristas(process.env.MERCADOPAGO_TEST_MARKETPLACE_IDS),
      marketplaceProducaoId: idMp(process.env.MERCADOPAGO_MARKETPLACE_ID || '')
    }),
    fetch: (...args) => globalThis.fetch(...args),
    agora: () => new Date(),
    registrar: (etapa, codigo) => console.warn(`[Mercado Pago OAuth] ${etapa}: ${codigo}`),
    banco: null, // DatabaseSync; por padrão usa o SQLite do servidor (carregado sob demanda)
    ...deps
  };

  let pronto = null;
  const renovacoes = new Map();

  function transacao(conexao, executar) {
    conexao.exec('BEGIN IMMEDIATE');
    try {
      const resultado = executar();
      conexao.exec('COMMIT');
      return resultado;
    } catch (erro) {
      conexao.exec('ROLLBACK');
      throw erro;
    }
  }

  async function sqlite() {
    if (!pronto) {
      pronto = (async () => {
        const conexao = d.banco || (await import('./db.js')).db;
        transacao(conexao, () => {
          conexao.exec(`CREATE TABLE IF NOT EXISTS mp_contas(uid TEXT PRIMARY KEY, collector_id TEXT NOT NULL, access_cifrado TEXT NOT NULL, refresh_cifrado TEXT NOT NULL, expira_em INTEGER NOT NULL, atualizado_em TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mp_oauth_states(hash TEXT PRIMARY KEY, uid TEXT NOT NULL, expira INTEGER NOT NULL);`);
          const camposConta = conexao.prepare('PRAGMA table_info(mp_contas)').all();
          if (!camposConta.some(c => c.name === 'sandbox_verificado')) {
            conexao.exec('ALTER TABLE mp_contas ADD COLUMN sandbox_verificado INTEGER NOT NULL DEFAULT 0');
          }
          if (!camposConta.some(c => c.name === 'client_id')) {
            conexao.exec('ALTER TABLE mp_contas ADD COLUMN client_id TEXT');
          }
          if (!camposConta.some(c => c.name === 'modo_teste')) {
            conexao.exec('ALTER TABLE mp_contas ADD COLUMN modo_teste TEXT');
          }
          if (!camposConta.some(c => c.name === 'marketplace_id')) {
            conexao.exec('ALTER TABLE mp_contas ADD COLUMN marketplace_id TEXT');
          }
          const camposState = conexao.prepare('PRAGMA table_info(mp_oauth_states)').all();
          if (!camposState.some(c => c.name === 'codigo_hash')) conexao.exec('ALTER TABLE mp_oauth_states ADD COLUMN codigo_hash TEXT');
          if (!camposState.some(c => c.name === 'resultado')) conexao.exec('ALTER TABLE mp_oauth_states ADD COLUMN resultado TEXT');
        });
        return conexao;
      })();
    }
    return pronto;
  }

  function configuracao() {
    const c = d.config();
    const ambiente = (c.ambiente || 'TESTE').trim().toUpperCase();
    if (!AMBIENTES.includes(ambiente)) falhar('oauth_nao_configurado');
    const marketplacesTeste = Array.isArray(c.marketplacesTeste) ? c.marketplacesTeste : [];
    const motoristasTeste = Array.isArray(c.motoristasTeste) ? c.motoristasTeste : [];
    const marketplaceProducaoId = c.marketplaceProducaoId ? idMp(c.marketplaceProducaoId) : null;
    if (c.marketplaceProducaoId && !marketplaceProducaoId) falhar('oauth_nao_configurado');
    if (!c.clientId || !c.clientSecret || !/^https:\/\/[^\s]+$/.test(c.redirectUri) || !c.chave) {
      falhar('oauth_nao_configurado');
    }
    if (ambiente === 'PRODUCAO') {
      // Em produção, rejeita configuração se houver listas de contas fictícias presentes.
      if (motoristasTeste.length || marketplacesTeste.length) falhar('oauth_nao_configurado');
      return { ...c, ambiente, modoTeste: 'PRODUCAO', motoristasTeste: [], marketplacesTeste: [], marketplaceProducaoId };
    }
    const modoTeste = c.modoTeste === undefined || c.modoTeste === '' ? 'SANDBOX' : c.modoTeste;
    if (!motoristasTeste.length || !MODOS_TESTE.includes(modoTeste)
      || (modoTeste === 'CONTAS_FICTICIAS' && !marketplacesTeste.length)) {
      falhar('oauth_nao_configurado');
    }
    return { ...c, ambiente, modoTeste, motoristasTeste, marketplacesTeste, marketplaceProducaoId: null };
  }

  async function consultarMp(caminho, opcoes) {
    let resposta;
    try {
      resposta = await d.fetch(`${MP_API}${caminho}`, { ...opcoes, signal: AbortSignal.timeout(15000), redirect: 'error' });
    } catch {
      falhar('mp_indisponivel');
    }
    if (resposta.status >= 500 || resposta.status === 429) falhar('mp_indisponivel');
    let dados = null;
    try { dados = await resposta.json(); } catch { /* corpo inválido */ }
    return { ok: resposta.ok, dados };
  }

  function perfilTesteBrasileiro(perfil) {
    return perfil?.site_id === 'MLB' && Array.isArray(perfil?.tags) && perfil.tags.includes('test_user');
  }

  function perfilRealBrasileiro(perfil) {
    const statusOk = !perfil?.status?.site_status || perfil.status.site_status === 'active';
    return perfil?.site_id === 'MLB'
      && statusOk
      && (!Array.isArray(perfil?.tags) || !perfil.tags.includes('test_user'));
  }

  async function obterMarketplaceAplicacao(c) {
    const token = await consultarMp('/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: c.clientId,
        client_secret: c.clientSecret
      })
    });
    if (!token.ok) {
      if (['invalid_client', 'unauthorized_client'].includes(token.dados?.error)) falhar('cliente_recusado');
      falhar('marketplace_nao_confirmado');
    }
    if (typeof token.dados?.access_token !== 'string' || !token.dados.access_token.startsWith('APP_USR-')) {
      falhar('marketplace_nao_confirmado');
    }
    const tokenUserId = token.dados.user_id !== undefined && token.dados.user_id !== null
      ? idMp(token.dados.user_id) : null;
    if (token.dados.user_id !== undefined && token.dados.user_id !== null && !tokenUserId) {
      falhar('marketplace_nao_confirmado');
    }
    const perfil = await consultarMp('/users/me', {
      method: 'GET',
      headers: { Authorization: `Bearer ${token.dados.access_token}`, Accept: 'application/json' }
    });
    const marketplaceId = idMp(perfil.dados?.id);
    if (!perfil.ok || !marketplaceId || (tokenUserId && tokenUserId !== marketplaceId)) {
      falhar('marketplace_nao_confirmado');
    }
    return { marketplaceId, perfil: perfil.dados };
  }

  /** Confirma via Client Credentials + /users/me que a aplicação pertence a uma conta Marketplace fictícia autorizada. */
  async function confirmarMarketplaceFicticio(c = configuracao()) {
    if (c.ambiente !== 'TESTE' || c.modoTeste !== 'CONTAS_FICTICIAS' || !c.marketplacesTeste.length) {
      falhar('oauth_nao_configurado');
    }
    const { marketplaceId, perfil } = await obterMarketplaceAplicacao(c);
    if (!perfilTesteBrasileiro(perfil) || !c.marketplacesTeste.includes(marketplaceId)) {
      falhar('marketplace_nao_confirmado');
    }
    return { marketplaceId, clientId: c.clientId };
  }

  /** Confirma via Client Credentials + /users/me que a aplicação pertence a uma conta Marketplace REAL brasileira (nunca test_user). */
  async function confirmarMarketplaceReal(c = configuracao()) {
    if (c.ambiente !== 'PRODUCAO') falhar('oauth_nao_configurado');
    const { marketplaceId, perfil } = await obterMarketplaceAplicacao(c);
    if (!perfilRealBrasileiro(perfil)) falhar('conta_ficticia_bloqueada');
    if (c.marketplaceProducaoId && marketplaceId !== c.marketplaceProducaoId) {
      falhar('marketplace_nao_confirmado');
    }
    return { marketplaceId, clientId: c.clientId };
  }

  async function chamarToken(corpo, c, contaEsperada = null, marketplaceEsperado = null) {
    const modoProducao = c.ambiente === 'PRODUCAO';
    const modoFicticio = !modoProducao && c.modoTeste === 'CONTAS_FICTICIAS';
    const marketplace = modoProducao ? await confirmarMarketplaceReal(c)
      : modoFicticio ? await confirmarMarketplaceFicticio(c) : null;
    if (marketplaceEsperado && marketplace?.marketplaceId !== marketplaceEsperado) {
      falhar('marketplace_nao_confirmado');
    }
    const { ok, dados } = await consultarMp('/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(corpo)
    });
    if (!ok) {
      if (dados?.error === 'invalid_grant') falhar('concessao_invalida');
      if (['invalid_client', 'unauthorized_client'].includes(dados?.error)) falhar('cliente_recusado');
      falhar('autorizacao_recusada');
    }
    if (modoProducao) {
      const tokenAppUsr = typeof dados?.access_token === 'string' && dados.access_token.startsWith('APP_USR-');
      if (!tokenAppUsr || dados?.live_mode === false) falhar('conta_ficticia_bloqueada');
    } else if (modoFicticio) {
      const tokenAppUsr = typeof dados?.access_token === 'string' && dados.access_token.startsWith('APP_USR-');
      const liveModeValido = dados?.live_mode === undefined || typeof dados?.live_mode === 'boolean';
      if (!tokenAppUsr || !liveModeValido) falhar('producao_bloqueada');
    } else {
      const tokenSandbox = typeof dados?.access_token === 'string' && dados.access_token.startsWith('TEST-');
      const sandboxConfirmado = dados?.live_mode === false || (dados?.live_mode === undefined && tokenSandbox);
      if (!sandboxConfirmado) falhar('producao_bloqueada');
    }
    if (typeof dados.access_token !== 'string' || !dados.access_token.trim() ||
        typeof dados.refresh_token !== 'string' || !dados.refresh_token.trim() ||
        !Number.isSafeInteger(dados.expires_in) || dados.expires_in <= 0 ||
        !Number.isSafeInteger(d.agora().getTime() + dados.expires_in * 1000)) {
      falhar('resposta_invalida');
    }
    const collectorId = idMp(dados.user_id);
    if (!collectorId) falhar('conta_nao_autorizada');
    if (!modoProducao && !c.motoristasTeste.includes(collectorId)) falhar('conta_nao_autorizada');
    if (marketplace && collectorId === marketplace.marketplaceId) falhar('conta_nao_autorizada');
    if (contaEsperada && contaEsperada !== collectorId) falhar('identidade_nao_confirmada');
    const perfil = await consultarMp('/users/me', {
      method: 'GET', headers: { Authorization: `Bearer ${dados.access_token}`, Accept: 'application/json' }
    });
    if (!perfil.ok || idMp(perfil.dados?.id) !== collectorId) falhar('identidade_nao_confirmada');
    if (modoProducao && !perfilRealBrasileiro(perfil.dados)) falhar('conta_ficticia_bloqueada');
    if (modoFicticio && !perfilTesteBrasileiro(perfil.dados)) falhar('producao_bloqueada');
    return {
      ...dados,
      collectorId,
      modoTeste: modoProducao ? 'PRODUCAO' : c.modoTeste,
      marketplaceId: marketplace?.marketplaceId ?? null,
      clientId: c.clientId
    };
  }

  async function iniciar(uid) {
    const c = configuracao();
    if (c.ambiente === 'PRODUCAO') await confirmarMarketplaceReal(c);
    else if (c.modoTeste === 'CONTAS_FICTICIAS') await confirmarMarketplaceFicticio(c);
    const conexao = await sqlite();
    const agora = d.agora().getTime();
    conexao.prepare('DELETE FROM mp_oauth_states WHERE expira <= ?').run(agora);
    const state = randomBytes(32).toString('hex');
    conexao.prepare('INSERT INTO mp_oauth_states(hash,uid,expira) VALUES(?,?,?)').run(sha256(state), uid, agora + VALIDADE_STATE_MS);
    const url = new URL(MP_AUTH);
    url.searchParams.set('client_id', c.clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('platform_id', 'mp');
    url.searchParams.set('state', state);
    url.searchParams.set('redirect_uri', c.redirectUri);
    return url.toString();
  }

  /** Conclui a autorização. Falhas lançam erro com `codigo`; nunca incluem tokens. */
  async function concluir(code, state, cancelada = false) {
    if (!cancelada && (typeof code !== 'string' || !/^[A-Za-z0-9._-]{4,512}$/.test(code))) falhar('codigo_invalido');
    if (typeof state !== 'string' || !/^[a-f0-9]{64}$/.test(state)) falhar('state_invalido');
    const conexao = await sqlite();
    const agora = d.agora().getTime();
    const hash = sha256(state);
    const codigoHash = cancelada ? null : sha256(code);
    const registro = conexao.prepare(`UPDATE mp_oauth_states SET codigo_hash = ?, resultado = 'processando'
      WHERE hash = ? AND expira > ? AND resultado IS NULL RETURNING uid`).get(codigoHash, hash, agora);
    if (!registro) {
      const anterior = conexao.prepare('SELECT uid, expira, codigo_hash, resultado FROM mp_oauth_states WHERE hash = ?').get(hash);
      if (!anterior || anterior.expira <= agora) falhar('state_expirado');
      if (anterior.codigo_hash !== codigoHash) falhar('state_utilizado');
      if (anterior.resultado === 'concluido') return { uid: anterior.uid };
      if (anterior.resultado === 'processando') return { pendente: true };
      falhar(codigoSeguro({ codigo: anterior.resultado }));
    }
    try {
      if (cancelada) falhar('autorizacao_cancelada');
      const c = configuracao();
      const dados = await chamarToken({
        grant_type: 'authorization_code',
        client_id: c.clientId,
        client_secret: c.clientSecret,
        code,
        redirect_uri: c.redirectUri,
        ...(c.modoTeste === 'SANDBOX' ? { test_token: 'true' } : {})
      }, c);
      const expiraEm = agora + dados.expires_in * 1000;
      if (expiraEm <= d.agora().getTime()) falhar('resposta_invalida');
      transacao(conexao, () => {
        const alterado = conexao.prepare(`UPDATE mp_oauth_states SET resultado = 'concluido'
          WHERE hash = ? AND resultado = 'processando'`).run(hash);
        if (!alterado.changes) falhar('state_expirado');
        conexao.prepare(`INSERT INTO mp_contas(uid,collector_id,access_cifrado,refresh_cifrado,expira_em,atualizado_em,sandbox_verificado,client_id,modo_teste,marketplace_id) VALUES(?,?,?,?,?,?,1,?,?,?)
          ON CONFLICT(uid) DO UPDATE SET collector_id=excluded.collector_id, access_cifrado=excluded.access_cifrado,
          refresh_cifrado=excluded.refresh_cifrado, expira_em=excluded.expira_em, atualizado_em=excluded.atualizado_em,
          sandbox_verificado=1, client_id=excluded.client_id, modo_teste=excluded.modo_teste, marketplace_id=excluded.marketplace_id`)
          .run(registro.uid, dados.collectorId, cifrar(dados.access_token, c.chave), cifrar(dados.refresh_token, c.chave),
            expiraEm, d.agora().toISOString(), dados.clientId, dados.modoTeste, dados.marketplaceId);
      });
      return { uid: registro.uid };
    } catch (erro) {
      conexao.prepare(`UPDATE mp_oauth_states SET resultado = ? WHERE hash = ? AND resultado = 'processando'`)
        .run(codigoSeguro(erro), hash);
      throw erro;
    }
  }

  function contaVerificada(conexao, uid, c) {
    const linha = conexao.prepare('SELECT * FROM mp_contas WHERE uid = ? AND sandbox_verificado = 1').get(uid);
    if (!linha) return null;
    if (c.ambiente === 'PRODUCAO') {
      if (linha.modo_teste !== 'PRODUCAO' || linha.client_id !== c.clientId) return null;
      if (!idMp(linha.marketplace_id) || linha.marketplace_id === linha.collector_id) return null;
      if (c.marketplaceProducaoId && linha.marketplace_id !== c.marketplaceProducaoId) return null;
      return linha;
    }
    if (!c.motoristasTeste.includes(linha.collector_id)) return null;
    if (c.modoTeste === 'CONTAS_FICTICIAS') {
      if (linha.modo_teste !== 'CONTAS_FICTICIAS' || linha.client_id !== c.clientId) return null;
      if (!idMp(linha.marketplace_id) || !c.marketplacesTeste.includes(linha.marketplace_id)) return null;
      if (linha.marketplace_id === linha.collector_id) return null;
      return linha;
    }
    if (linha.modo_teste && linha.modo_teste !== 'SANDBOX') return null;
    if (linha.client_id && linha.client_id !== c.clientId) return null;
    return linha;
  }

  function credencialInterna(linha, accessToken) {
    return {
      accessToken,
      collectorId: linha.collector_id,
      sandboxVerificado: true,
      modoTeste: linha.modo_teste || 'SANDBOX',
      clientId: linha.client_id || null,
      marketplaceId: linha.marketplace_id || null
    };
  }

  async function estadoVinculo(uid) {
    const c = configuracao();
    const conexao = await sqlite();
    const agora = d.agora().getTime();
    const conta = contaVerificada(conexao, uid, c);
    const vinculado = Boolean(conta && conta.expira_em > agora);
    const state = vinculado ? null : conexao.prepare(`SELECT resultado FROM mp_oauth_states
      WHERE uid = ? AND expira > ? ORDER BY expira DESC, rowid DESC LIMIT 1`).get(uid, agora);
    return { vinculado, autorizacaoEmAndamento: Boolean(state && (state.resultado === null || state.resultado === 'processando')) };
  }

  async function vinculado(uid) {
    return (await estadoVinculo(uid)).vinculado;
  }

  async function renovar(conexao, uid, linha, c) {
    try {
      const agora = d.agora().getTime();
      // A renovação documentada usa o refresh token rotativo e herda o ambiente do grant original.
      const dados = await chamarToken({
        grant_type: 'refresh_token',
        client_id: c.clientId,
        client_secret: c.clientSecret,
        refresh_token: decifrar(linha.refresh_cifrado, c.chave)
      }, c, linha.collector_id, (c.ambiente === 'PRODUCAO' || c.modoTeste === 'CONTAS_FICTICIAS') ? linha.marketplace_id : null);
      const expiraEm = agora + dados.expires_in * 1000;
      if (expiraEm <= d.agora().getTime()) falhar('resposta_invalida');
      const atualizada = conexao.prepare(`UPDATE mp_contas SET access_cifrado=?, refresh_cifrado=?, expira_em=?, atualizado_em=?, client_id=?, modo_teste=?, marketplace_id=?
        WHERE uid=? AND refresh_cifrado=?`)
        .run(cifrar(dados.access_token, c.chave), cifrar(dados.refresh_token, c.chave), expiraEm,
          d.agora().toISOString(), dados.clientId, dados.modoTeste, dados.marketplaceId, uid, linha.refresh_cifrado);
      if (atualizada.changes) {
        return credencialInterna({
          collector_id: linha.collector_id, modo_teste: dados.modoTeste,
          client_id: dados.clientId, marketplace_id: dados.marketplaceId
        }, dados.access_token);
      }
      const atual = contaVerificada(conexao, uid, configuracao());
      return atual && atual.expira_em > d.agora().getTime()
        ? credencialInterna(atual, decifrar(atual.access_cifrado, c.chave)) : null;
    } catch (erro) {
      d.registrar('renovacao', codigoSeguro(erro));
      throw erro;
    }
  }

  /** Token do motorista (renova se estiver perto de expirar). Retorna null se não houver vínculo validado. */
  async function obterContaMotorista(uid) {
    const c = configuracao();
    const conexao = await sqlite();
    const linha = contaVerificada(conexao, uid, c);
    if (!linha) return null;
    if (linha.expira_em - d.agora().getTime() >= MARGEM_RENOVACAO_MS) {
      return credencialInterna(linha, decifrar(linha.access_cifrado, c.chave));
    }
    if (!renovacoes.has(uid)) renovacoes.set(uid, renovar(conexao, uid, linha, c).finally(() => renovacoes.delete(uid)));
    return renovacoes.get(uid);
  }

  async function desvincular(uid) {
    const conexao = await sqlite();
    transacao(conexao, () => {
      conexao.prepare('DELETE FROM mp_contas WHERE uid = ?').run(uid);
      conexao.prepare('DELETE FROM mp_oauth_states WHERE uid = ?').run(uid);
    });
  }

  /** Rotas /api/mercadopago/oauth/*. `autenticar(req)` devolve o uid do Firebase. */
  async function tratar(req, res, url, autenticar) {
    const caminho = url.pathname;
    if (caminho === '/api/mercadopago/oauth/iniciar') {
      if (req.method !== 'POST') falhar('metodo_invalido');
      const uid = await autenticar(req);
      json(res, 200, { authUrl: await iniciar(uid) });
    } else if (caminho === '/api/mercadopago/oauth/status') {
      if (req.method !== 'GET') falhar('metodo_invalido');
      const uid = await autenticar(req);
      json(res, 200, {
        ...(await estadoVinculo(uid)),
        splitAtivo: d.splitAtivo ? d.splitAtivo() : process.env.MERCADOPAGO_SPLIT_ENABLED === 'true'
      });
    } else if (caminho === '/api/mercadopago/oauth/desvincular') {
      if (req.method !== 'POST') falhar('metodo_invalido');
      const uid = await autenticar(req);
      await desvincular(uid);
      json(res, 200, { vinculado: false });
    } else if (caminho === '/api/mercadopago/oauth/callback') {
      if (req.method !== 'GET') falhar('metodo_invalido');
      try {
        const resultado = await concluir(url.searchParams.get('code'), url.searchParams.get('state'), url.searchParams.has('error'));
        if (resultado.pendente) {
          pagina(res, 202, 'Vínculo em verificação', 'A autorização está em processamento. Volte ao Hitchhike para acompanhar o vínculo.');
        } else {
          pagina(res, 200, 'Mercado Pago vinculado', 'Conta vinculada com sucesso. Volte ao aplicativo Hitchhike.');
        }
      } catch (erro) {
        const codigo = codigoSeguro(erro);
        const [status, mensagem] = ERROS[codigo];
        d.registrar('callback', codigo);
        pagina(res, status, 'Vínculo não concluído', mensagem);
      }
    } else {
      return false;
    }
    return true;
  }

  return { iniciar, concluir, vinculado, obterContaMotorista, confirmarMarketplaceFicticio, confirmarMarketplaceReal, desvincular, tratar };
}
