import { randomUUID } from 'node:crypto';
import { iso, millis } from './caronasCiclo.js';

const PENDENTE = 'REEMBOLSO_PENDENTE';
const PROCESSANDO = 'REEMBOLSO_EM_PROCESSAMENTO';
const CONCLUIDO = 'REEMBOLSADO';
const FALHOU = 'REEMBOLSO_FALHOU';
const MINUTO = 60_000;
const AUTORIZACAO_RECUSADA = 'REEMBOLSO_NAO_AUTORIZADO';
const INTERVALO_CONFERENCIA = 30 * MINUTO;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const CODIGO_PROVEDOR = /^[A-Za-z0-9._:-]{1,64}$/;

function codigoProvedorSeguro(valor) {
  if (typeof valor === 'number' && Number.isSafeInteger(valor)) return String(valor);
  if (typeof valor !== 'string') return null;
  const limpo = valor.trim();
  return CODIGO_PROVEDOR.test(limpo) ? limpo : null;
}

/** Extrai apenas status HTTP, código de erro e códigos de causa sanitizados da recusa do provedor. */
export function resumirRecusaProvedor(resposta) {
  const provedorHttpStatus = Number.isSafeInteger(resposta?.status) ? resposta.status : null;
  const provedorErroCodigo = codigoProvedorSeguro(resposta?.dados?.error)
    ?? codigoProvedorSeguro(resposta?.dados?.code);
  const provedorCausasCodigos = Array.isArray(resposta?.dados?.cause)
    ? [...new Set(resposta.dados.cause.map(c => codigoProvedorSeguro(c?.code)).filter(Boolean))].slice(0, 5)
    : [];
  const detalhe = { provedorHttpStatus, provedorErroCodigo, provedorCausasCodigos };
  if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(resposta?.requestId)) {
    detalhe.provedorRequestId = resposta.requestId;
  }
  return detalhe;
}

export function reservaRemovida(pagamento, carona, pedido) {
  return Boolean(carona && pedido?.status === 'CANCELADA' && pedido.statusAnterior === 'ACEITA'
    && pedido.motivoEncerramento === 'RESERVA_NAO_PAGA'
    && pagamento.solicitacaoId === `${pagamento.caronaId}_${pagamento.passageiroUid}`
    && pedido.caronaId === pagamento.caronaId && pedido.passageiroUid === pagamento.passageiroUid
    && pedido.motoristaUid === pagamento.motoristaUid && carona.motoristaUid === pagamento.motoristaUid);
}

export function motivoEncerramento(carona, reservaCancelada = false) {
  if (reservaCancelada) return 'Cobrança confirmada após a remoção da reserva não paga.';
  if (carona?.status === 'EXPIRADA') return 'Carona não iniciada dentro da tolerância de 15 minutos.';
  if (carona?.status === 'CANCELADA') return carona.motivoCancelamento || 'Carona cancelada pelo motorista.';
  return null;
}

export function agendarReembolso(p, carona, agora, reservaCancelada = false) {
  const motivo = motivoEncerramento(carona, reservaCancelada);
  if (!motivo || p.reembolso || !['APROVADO', 'DIVERGENTE', 'EM_PROCESSAMENTO', 'PENDENTE', 'PREFERENCIA_CRIADA'].includes(p.status)) return {};
  if (p.checkoutSemPagamentoEm && !p.mpPaymentId) return {};
  return {
    reembolso: {
      status: PENDENTE, motivo, agendadoEm: agora, tentativas: 0,
      valorPrevistoCentavos: Number.isSafeInteger(p.totalCentavos) ? p.totalCentavos : null,
      valorDevolvidoCentavos: 0
    },
    reembolsoProximaEm: agora
  };
}

export function reembolsoPublico(r, administrativo = false) {
  if (!r || (!administrativo && r.ultimoResultado === 'SEM_PAGAMENTO_APROVADO')) return null;
  const dados = {
    status: r.status, motivo: r.motivo,
    valorPrevistoCentavos: r.valorPrevistoCentavos ?? null,
    valorDevolvidoCentavos: r.valorDevolvidoCentavos ?? 0
  };
  if (!administrativo) return dados;
  return {
    ...dados, operacaoId: r.operacaoId ?? null, operacoesConfirmadas: r.operacoesConfirmadas ?? [],
    agendadoEm: iso(r.agendadoEm), ultimaTentativaEm: iso(r.ultimaTentativaEm), concluidoEm: iso(r.concluidoEm),
    ultimoResultado: r.ultimoResultado ?? null, intervencao: r.intervencao === true,
    podeTentar: r.status === FALHOU && r.podeTentar === true && !r.somenteConsulta,
    somenteConsulta: r.somenteConsulta === true && r.status !== CONCLUIDO
  };
}

function verificarDevolucoes(dados, mpId, idMp) {
  if (!Array.isArray(dados)) return null;
  const operacoes = new Map();
  for (const r of dados) {
    const id = idMp(r?.id);
    const centavos = typeof r?.amount === 'number' ? Math.round(r.amount * 100) : NaN;
    if (!id || idMp(r.payment_id) !== mpId || !Number.isSafeInteger(centavos) || centavos <= 0) return null;
    if (!['approved', 'pending', 'in_process', 'processing', 'rejected', 'failed', 'cancelled'].includes(r.status)) return null;
    const anterior = operacoes.get(id);
    if (anterior && (anterior.centavos !== centavos || anterior.status !== r.status)) return null;
    operacoes.set(id, { id, centavos, status: r.status });
  }
  const confirmadas = [...operacoes.values()].filter(r => r.status === 'approved');
  return {
    operacoes,
    confirmadas,
    total: confirmadas.reduce((total, r) => total + r.centavos, 0),
    pendentes: [...operacoes.values()].filter(r => ['pending', 'in_process', 'processing'].includes(r.status))
  };
}

export function criarProcessadorReembolsos({ banco, agora, config, mercadoPago, idMp, validarPagamento, reconciliarExistente, tokenDoSplit }) {
  const pertenceAoAmbiente = (p, c) => p?.ambiente === (c.ambiente || 'TESTE').trim().toUpperCase();
  const operacao = (status, ultimoResultado, espera = null, dados = {}) => ({ status, ultimoResultado, espera, dados });
  const esperaApi = () => operacao(PROCESSANDO, 'API_INDISPONIVEL', 2 * MINUTO);
  const falha = (resultado, podeTentar = false, dados = {}) =>
    operacao(FALHOU, resultado, null, { intervencao: true, podeTentar, ...dados });

  async function executar(db, id, p, token, modo, preparar) {
    const c = config();
    const ambienteAtivo = (c.ambiente || 'TESTE').trim().toUpperCase();
    const producao = p.ambiente === 'PRODUCAO';
    if (!['TESTE', 'PRODUCAO'].includes(p.ambiente) || p.ambiente !== ambienteAtivo
      || (p.split === true && p.splitPreferenciaConfirmada !== true)
      || (producao && (p.split !== true || p.splitModoTeste !== 'PRODUCAO' || p.splitMetodo !== 'PIX'))) {
      return falha('AMBIENTE_OU_SPLIT_NAO_AUTORIZADO');
    }
    const mpId = idMp(p.mpPaymentId);
    if (!token) return falha(producao ? 'CREDENCIAL_MOTORISTA_INDISPONIVEL' : 'CONFIGURE_CONTAS_DE_TESTE', true);
    if (!producao && (!c.testeCompradores?.length || (p.split !== true && !c.testeVendedores?.length))) {
      return falha('CONFIGURE_CONTAS_DE_TESTE', true);
    }
    if (producao && (c.testeCompradores?.length || c.testeVendedores?.length || c.testeMarketplaces?.length || c.compradoresSplit?.size)) {
      return falha('AMBIENTE_OU_SPLIT_NAO_AUTORIZADO');
    }
    if (c.reembolsoPagamentoIds?.length && mpId && !c.reembolsoPagamentoIds.includes(mpId)) {
      return operacao(PENDENTE, 'FORA_DA_LISTA_DE_OPERACOES', 10 * MINUTO);
    }
    if (p.divergenciaFinanceira || p.mpPagamentoDuplicadoId) return falha('DIVERGENCIA_FINANCEIRA');
    if (p.status !== 'APROVADO') {
      if (['RECUSADO', 'CANCELADO'].includes(p.status) || (p.checkoutSemPagamentoEm && !mpId)) {
        return operacao(PENDENTE, 'SEM_PAGAMENTO_APROVADO');
      }
      if (!await reconciliarExistente(db, id, p, token)) return esperaApi();
      const atualizado = (await db.collection('pagamentos').doc(id).get()).data();
      if (atualizado.status === 'DIVERGENTE') return falha('DIVERGENCIA_FINANCEIRA', true);
      if (atualizado.status !== 'APROVADO') return operacao(PENDENTE, 'AGUARDANDO_PAGAMENTO', 5 * MINUTO);
      return executar(db, id, atualizado, token, modo, preparar);
    }
    if (!mpId) return falha('PAGAMENTO_ORIGINAL_SEM_ID', true);
    const rota = `/v1/payments/${mpId}`;
    const original = await mercadoPago(rota, { token });
    if (!original.ok) return original.status === 404 ? falha('PAGAMENTO_NAO_ENCONTRADO', true) : esperaApi();
    const mp = original.dados;
    if (idMp(mp?.id) !== mpId || !validarPagamento(p, mp, id, c, true)) return falha('PAGAMENTO_NAO_VALIDADO');
    if (!['approved', 'refunded'].includes(mp.status)) return falha('PAGAMENTO_SEM_CONFIRMACAO', true);
    const titular = await mercadoPago('/users/me', { token });
    if (!titular.ok) return esperaApi();
    if (idMp(titular.dados?.id) !== idMp(mp.collector_id)) return falha('RECEBEDOR_NAO_VALIDADO');
    if (producao && (titular.dados?.site_id !== 'MLB'
      || (Array.isArray(titular.dados?.tags) && titular.dados.tags.includes('test_user')))) {
      return falha('RECEBEDOR_NAO_VALIDADO');
    }
    if (p.splitModoTeste === 'CONTAS_FICTICIAS' && (titular.dados?.site_id !== 'MLB'
      || !Array.isArray(titular.dados?.tags) || !titular.dados.tags.includes('test_user'))) {
      return falha('RECEBEDOR_NAO_VALIDADO');
    }

    const rotaReembolso = `${rota}/refunds`;
    const cabecalhosPix = p.splitMetodo === 'PIX' ? { 'X-Render-In-Process-Refunds': 'true' } : {};
    const ler = async () => {
      const lista = await mercadoPago(rotaReembolso, { token, headers: cabecalhosPix });
      return lista.ok ? verificarDevolucoes(lista.dados, mpId, idMp) : null;
    };
    const total = p.totalCentavos;
    function conferir(lista, refundId = null) {
      if (!lista) return esperaApi();
      if (lista.total > total) return falha('VALOR_DEVOLVIDO_INCONSISTENTE');
      if (lista.total < p.reembolso.valorDevolvidoCentavos
          || (p.reembolso.operacaoId && !lista.operacoes.has(p.reembolso.operacaoId) && lista.total !== total)) {
        return operacao(PROCESSANDO, 'AGUARDANDO_CONSULTA_CONSISTENTE', 2 * MINUTO);
      }
      const operacaoId = refundId || p.reembolso.operacaoId || lista.pendentes.at(-1)?.id || lista.confirmadas.at(-1)?.id || null;
      const dados = {
        operacaoId, valorDevolvidoCentavos: lista.total, operacoesConfirmadas: lista.confirmadas.map(r => r.id)
      };
      if (lista.total === total) return operacao(CONCLUIDO, 'CONFIRMADO_NA_API', null, { ...dados, concluidoEm: agora() });
      if (lista.pendentes.length) return operacao(PROCESSANDO, 'AGUARDANDO_MERCADO_PAGO', 2 * MINUTO, dados);
      const registrada = lista.operacoes.get(operacaoId);
      if (registrada && ['rejected', 'failed', 'cancelled'].includes(registrada.status)) {
        return falha('DEVOLUCAO_RECUSADA', false, dados);
      }
      if (mp.status === 'refunded') return operacao(PROCESSANDO, 'AGUARDANDO_CONFIRMACAO_DO_VALOR', 2 * MINUTO, dados);
      return null;
    }

    const antes = await ler();
    if (antes && typeof mp.transaction_amount_refunded === 'number'
        && Math.round(mp.transaction_amount_refunded * 100) > antes.total) {
      return operacao(PROCESSANDO, 'AGUARDANDO_CONFIRMACAO_DO_VALOR', 2 * MINUTO);
    }
    const conhecido = conferir(antes);
    if (conhecido) return conhecido;
    if (modo === 'consulta') return operacao(p.reembolso.status, 'VALOR_CONFERIDO', null, {
      valorDevolvidoCentavos: antes.total, operacoesConfirmadas: antes.confirmadas.map(r => r.id)
    });

    const saldo = total - antes.total;
    if (p.reembolso.chave && p.reembolso.saldoSolicitadoCentavos !== saldo) {
      return falha('VALOR_ALTERADO_APOS_TENTATIVA', false, { valorDevolvidoCentavos: antes.total });
    }
    const chave = await preparar(saldo, mpId);
    if (!chave) return esperaApi();
    const resposta = await mercadoPago(rotaReembolso, {
      method: 'POST', token, chaveIdempotencia: chave, headers: cabecalhosPix, body: antes.total ? { amount: saldo / 100 } : {}
    });
    if (p.split === true && p.splitModoTeste === 'CONTAS_FICTICIAS' && [401, 403].includes(resposta.status)) {
      // Preserve a recusa mesmo quando a próxima leitura do provedor falhar.
      return falha(AUTORIZACAO_RECUSADA, false, {
        somenteConsulta: true, valorDevolvidoCentavos: antes.total, operacoesConfirmadas: antes.confirmadas.map(r => r.id),
        detalheProvedor: resumirRecusaProvedor(resposta)
      });
    }
    const refundId = idMp(resposta.dados?.id);
    const idConfere = refundId && idMp(resposta.dados?.payment_id) === mpId;
    const depois = await ler();
    const resultado = conferir(depois, idConfere ? refundId : null);
    if (resultado) return resultado;
    if (resposta.status >= 400 && resposta.status < 500 && ![408, 409, 429].includes(resposta.status)) {
      const detalheProvedor = resumirRecusaProvedor(resposta);
      console.warn('[Reembolso] Recusa do provedor:', { pagamentoId: id, ...detalheProvedor });
      return falha('RECUSA_DO_PROVEDOR_VERIFIQUE_SALDO_E_PRAZO', true, {
        valorDevolvidoCentavos: depois?.total ?? antes.total,
        detalheProvedor
      });
    }
    return operacao(PROCESSANDO, 'AGUARDANDO_CONFIRMACAO_DO_PROVEDOR', 2 * MINUTO, {
      operacaoId: idConfere ? refundId : null, valorDevolvidoCentavos: depois?.total ?? antes.total
    });
  }

  async function processar(id, modo = 'automatico', autor = null) {
    if (!ID.test(id)) return null;
    const cfg = config();
    if (!cfg.reembolsosAtivos) return null;
    const db = banco();
    const ref = db.collection('pagamentos').doc(id);
    const lease = randomUUID();
    const reserva = await db.runTransaction(async tx => {
      const p = (await tx.get(ref)).data();
      // Antes de reservar a fila ou gravar auditoria, preserve registros de outro ambiente.
      if (!pertenceAoAmbiente(p, cfg)) return null;
      if (!p?.reembolso || p.reembolso.status === CONCLUIDO || !ID.test(p.caronaId || '')) return null;
      const carona = (await tx.get(db.collection('caronas').doc(p.caronaId))).data();
      const r = p.reembolso;
      const momento = agora();
      const encerradaSemIniciar = motivoEncerramento(carona) && millis(carona?.iniciadaEm) === null;
      if (!encerradaSemIniciar) {
        if (!ID.test(p.solicitacaoId || '')) return null;
        const pedido = (await tx.get(db.collection('solicitacoes_caronas').doc(p.solicitacaoId))).data();
        if (!reservaRemovida(p, carona, pedido)) return null;
      }
      if (millis(r.reservadoAte) > momento.getTime()) return null;
      if (modo === 'automatico' && (millis(p.reembolsoProximaEm) === null || millis(p.reembolsoProximaEm) > momento.getTime())) return null;
      if (modo === 'manual' && (r.status !== FALHOU || r.podeTentar !== true || r.somenteConsulta)) return null;
      let somenteConsulta = r.somenteConsulta === true;
      // Na versão anterior a recusa HTTP ficava somente nas tentativas, inclusive após uma consulta do passageiro.
      if (!somenteConsulta && p.splitModoTeste === 'CONTAS_FICTICIAS' && r.status === FALHOU
          && r.ultimoResultado === 'RECUSA_DO_PROVEDOR_VERIFIQUE_SALDO_E_PRAZO') {
        const recusas = await tx.get(db.collection(`pagamentos/${id}/tentativas_reembolso`)
          .where('provedorHttpStatus', 'in', [401, 403]).limit(1));
        somenteConsulta = recusas.docs.length > 0;
      }
      const tentativas = r.tentativas + 1;
      const nova = { ...r, ...(somenteConsulta ? { somenteConsulta: true, podeTentar: false } : {}),
        lease, reservadoAte: new Date(momento.getTime() + 3 * MINUTO), tentativas, ultimaTentativaEm: momento };
      const consultar = somenteConsulta || modo === 'consulta' || modo === 'conferir';
      const historico = db.collection(`pagamentos/${id}/tentativas_reembolso`).doc(String(tentativas));
      tx.update(ref, { reembolso: nova });
      tx.set(historico, { iniciadaEm: momento, modo, autor, somenteConsulta: consultar, resultado: 'INICIADA' });
      return { p: { ...p, reembolso: nova }, historico, consultar };
    });
    if (!reserva) return null;
    const preparar = (saldo, mpId) => db.runTransaction(async tx => {
      const p = (await tx.get(ref)).data();
      const r = p.reembolso;
      if (r.lease !== lease || p.status !== 'APROVADO' || p.divergenciaFinanceira || p.mpPagamentoDuplicadoId
          || idMp(p.mpPaymentId) !== mpId || (r.chave && r.saldoSolicitadoCentavos !== saldo)) return null;
      const chave = r.chave || randomUUID();
      tx.update(ref, { reembolso: { ...r, chave, saldoSolicitadoCentavos: saldo } });
      tx.update(reserva.historico, { resultado: 'ENVIO_RESERVADO', valorSolicitadoCentavos: saldo });
      return chave;
    });
    let resultado;
    try {
      const p = reserva.p;
      const token = p.split === true
        ? (p.splitPreferenciaConfirmada === true ? await tokenDoSplit(p) : null)
        : cfg.accessToken;
      resultado = await executar(db, id, p, token, reserva.consultar ? 'consulta' : modo, preparar);
    } catch {
      resultado = esperaApi();
    }
    return db.runTransaction(async tx => {
      const p = (await tx.get(ref)).data();
      if (p.reembolso.lease !== lease) return null;
      if (reserva.consultar && reserva.p.reembolso.status === FALHOU && !p.reembolso.somenteConsulta && resultado.status !== CONCLUIDO) {
        resultado = operacao(FALHOU, reserva.p.reembolso.ultimoResultado, null, { ...resultado.dados,
          intervencao: true, podeTentar: reserva.p.reembolso.podeTentar === true
        });
      }
      if ((p.reembolso.somenteConsulta || resultado.dados.somenteConsulta) && resultado.status !== CONCLUIDO) {
        const emConferencia = resultado.status === PROCESSANDO && resultado.ultimoResultado !== 'VALOR_CONFERIDO';
        const motivo = resultado.ultimoResultado === 'VALOR_CONFERIDO' ? AUTORIZACAO_RECUSADA : resultado.ultimoResultado;
        resultado = operacao(emConferencia ? PROCESSANDO : FALHOU, motivo, INTERVALO_CONFERENCIA,
          { ...resultado.dados, somenteConsulta: true, intervencao: !emConferencia, podeTentar: false });
      }
      const { status, ultimoResultado, espera, dados } = resultado;
      const { detalheProvedor, ...dadosReembolso } = dados;
      const atual = agora();
      const alertaTecnico = status === PROCESSANDO && p.reembolso.tentativas >= 10;
      const reembolso = {
        ...p.reembolso, ...dadosReembolso, status, ultimoResultado, reservadoAte: null, lease: null,
        intervencao: dadosReembolso.intervencao === true || alertaTecnico, podeTentar: dadosReembolso.podeTentar === true
      };
      const intervalo = espera && alertaTecnico ? Math.max(espera, 15 * MINUTO) : espera;
      const proxima = reserva.consultar && !espera && status !== CONCLUIDO && status !== FALHOU
        ? p.reembolsoProximaEm : intervalo ? new Date(atual.getTime() + intervalo) : null;
      tx.update(ref, { reembolso, reembolsoProximaEm: proxima ?? null });
      tx.update(reserva.historico, {
        resultado: ultimoResultado, status, concluidaEm: atual, operacaoId: reembolso.operacaoId ?? null,
        ...(detalheProvedor || {})
      });
      const publico = reembolsoPublico(reembolso, modo === 'manual' || modo === 'conferir');
      return modo === 'manual' && detalheProvedor ? { ...publico, detalheProvedor } : publico;
    });
  }

  async function varrer(registrar) {
    const c = config();
    if (!c.reembolsosAtivos) return;
    const db = banco();
    const pagamentos = db.collection('pagamentos');
    let fila;
    if (c.reembolsoPagamentoIds?.length) {
      const grupos = await Promise.all(c.reembolsoPagamentoIds.map(mpId =>
        db.collection('pagamentos').where('mpPaymentId', '==', mpId).get()));
      fila = { docs: grupos.flatMap(grupo => grupo.docs) };
      // Também identifica um pagamento indicado cujo encerramento ocorreu antes da publicação deste fluxo.
      for (const doc of fila.docs) {
        if (!pertenceAoAmbiente(doc.data(), c)) continue;
        if (doc.data().reembolso) continue;
        await db.runTransaction(async tx => {
          const ref = pagamentos.doc(doc.id);
          const p = (await tx.get(ref)).data();
          if (!pertenceAoAmbiente(p, c)) return;
          if (!p || p.status !== 'APROVADO' || !ID.test(p.caronaId || '')) return;
          const carona = (await tx.get(db.collection('caronas').doc(p.caronaId))).data();
          if (!carona || millis(carona.iniciadaEm) !== null) return;
          const encerramento = carona.status === 'CANCELADA'
            ? (await tx.get(db.collection('caronas_encerramentos').doc(p.caronaId))).data() : null;
          const campos = agendarReembolso(p, { ...encerramento, ...carona }, agora());
          if (campos.reembolso) tx.update(ref, campos);
        });
      }
    } else {
      fila = await pagamentos.where('reembolsoProximaEm', '>', new Date(0))
        .where('reembolsoProximaEm', '<=', agora()).orderBy('reembolsoProximaEm').limit(25).get();
    }
    for (let i = 0; i < fila.docs.length; i += 4) {
      await Promise.allSettled(fila.docs.slice(i, i + 4).map(async doc => {
        const resultado = await processar(doc.id);
        if (resultado && resultado.status !== doc.data().reembolso?.status) registrar?.(doc.id, resultado.status);
      }));
    }
  }

  return { processar, varrer };
}
