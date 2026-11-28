// Regras puras do ciclo de vida das caronas, reputação e privacidade (sem acesso a banco ou rede).
// Tudo que decide estado, elegibilidade, liberação de avaliações e nomes exibidos fica aqui para ser testado isoladamente.
import { CATEGORIA_CARONA, fimDoDiaSP } from './cnh.js';

export const MINUTO = 60_000;
export const HORA = 60 * MINUTO;
export const DIA = 24 * HORA;

export const JANELA_INICIO_ANTES_MS = 30 * MINUTO; // início permitido a partir de 30 min antes da saída
export const EXPIRA_APOS_SAIDA_MS = 15 * MINUTO;
export const JANELA_CONFIRMACAO_MS = 14 * DIA; // prazo do passageiro para confirmar participação/conclusão
export const LIBERACAO_AVALIACAO_MS = 48 * HORA; // revelação automática 48 h após a conclusão confirmada
export const PRAZO_AVALIAR_MS = 14 * DIA; // prazo para avaliar após a conclusão confirmada

export const STATUS_CARONA = Object.freeze(['ABERTA', 'LOTADA', 'EM_ANDAMENTO', 'CONCLUIDA', 'CANCELADA', 'EXPIRADA']);
export const STATUS_FINAIS = Object.freeze(['CONCLUIDA', 'CANCELADA', 'EXPIRADA']);

/** Transições permitidas no armazenamento (nunca retroativas). */
const TRANSICOES = {
  ABERTA: ['LOTADA', 'EM_ANDAMENTO', 'CANCELADA', 'EXPIRADA'],
  LOTADA: ['EM_ANDAMENTO', 'CANCELADA', 'EXPIRADA'],
  EM_ANDAMENTO: ['CONCLUIDA'],
  CONCLUIDA: [],
  CANCELADA: [],
  EXPIRADA: []
};

export function transicaoPermitida(de, para) {
  return Array.isArray(TRANSICOES[de]) && TRANSICOES[de].includes(para);
}

export function millis(valor) {
  if (valor === null || valor === undefined) return null;
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : null;
  if (valor instanceof Date) return Number.isNaN(valor.getTime()) ? null : valor.getTime();
  try {
    if (typeof valor.toMillis === 'function') {
      const n = valor.toMillis();
      return Number.isFinite(n) ? n : null;
    }
    if (typeof valor.toDate === 'function') {
      const d = valor.toDate();
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d.getTime() : null;
    }
  } catch { /* valor inválido não vira data */ }
  return null;
}

export function iso(valor) {
  const ms = millis(valor);
  return ms === null ? null : new Date(ms).toISOString();
}

/**
 * Estado exibido/efetivo. O armazenado manda; o tempo só expira estados abertos.
 * Registros antigos (ABERTA/LOTADA no passado) nunca viram CONCLUIDA: no máximo AGUARDANDO_INICIO ou EXPIRADA.
 */
export function statusExibicao({ status, saidaMs, vagasDisponiveis, iniciadaEmMs = null }, agoraMs) {
  if (status === 'CANCELADA' || status === 'CONCLUIDA' || status === 'EXPIRADA') return status;
  if (status === 'EM_ANDAMENTO' || iniciadaEmMs !== null) return 'EM_ANDAMENTO';
  if (status === 'ABERTA' || status === 'LOTADA') {
    if (typeof saidaMs !== 'number') return 'EXPIRADA';
    if (agoraMs >= saidaMs) return 'AGUARDANDO_INICIO';
    const vagas = typeof vagasDisponiveis === 'number' ? vagasDisponiveis : 0;
    return status === 'LOTADA' || vagas <= 0 ? 'LOTADA' : 'ABERTA';
  }
  return 'EXPIRADA';
}

export function exibicaoDeCarona(carona, agoraMs) {
  return statusExibicao({
    status: carona?.status,
    saidaMs: millis(carona?.dataHoraSaida),
    vagasDisponiveis: carona?.vagasDisponiveis,
    iniciadaEmMs: millis(carona?.iniciadaEm)
  }, agoraMs);
}

/** CNH vigente e motorista aprovado, avaliados no servidor com o relógio do servidor. */
export function motoristaApto(usuario, agoraMs) {
  if (!usuario || usuario.status !== 'ATIVO') return false;
  if (usuario.condutorValidado !== true) return false;
  if (usuario.cnhRevisaoNecessaria === true) return false;
  if (usuario.cnhTipoHabilitacao !== 'DEFINITIVA' || usuario.cnhCategoria !== CATEGORIA_CARONA) return false;
  let fim = typeof usuario.cnhValidadeFimMs === 'number' && Number.isFinite(usuario.cnhValidadeFimMs) ? usuario.cnhValidadeFimMs : null;
  if (fim === null && typeof usuario.cnhValidade === 'string' && usuario.cnhValidade) {
    try { fim = fimDoDiaSP(usuario.cnhValidade); } catch { fim = null; }
  }
  return typeof fim === 'number' && Number.isFinite(fim) && fim >= agoraMs;
}

/** Passageiro elegível para histórico compartilhado e avaliações: aceite + participação + conclusão confirmadas. */
export function passageiroElegivel(solicitacao, carona) {
  return carona?.status === 'CONCLUIDA'
    && solicitacao?.status === 'ACEITA'
    && millis(solicitacao.participacaoConfirmadaEm) !== null
    && millis(solicitacao.conclusaoConfirmadaEm) !== null;
}

export function dentroDoPrazoDeAvaliar(solicitacao, agoraMs) {
  const confirmada = millis(solicitacao?.conclusaoConfirmadaEm);
  return confirmada !== null && agoraMs <= confirmada + PRAZO_AVALIAR_MS;
}

export function liberaEmMs(solicitacao) {
  const confirmada = millis(solicitacao?.conclusaoConfirmadaEm);
  return confirmada === null ? null : confirmada + LIBERACAO_AVALIACAO_MS;
}

/** Uma nota só é pública com o par completo ou após 48 h da conclusão confirmada. */
export function avaliacaoRevelada(avaliacao, agoraMs) {
  if (avaliacao?.parCompleto === true) return true;
  const libera = millis(avaliacao?.liberaEm);
  return libera !== null && agoraMs >= libera;
}

export function notaValida(nota) {
  return Number.isInteger(nota) && nota >= 1 && nota <= 5;
}

/** Reputação a partir das avaliações recebidas; usuários sem avaliações reveladas têm media null (nunca zero). */
export function calcularReputacao(avaliacoes, agoraMs) {
  const notas = (avaliacoes || [])
    .filter(a => notaValida(a?.nota) && avaliacaoRevelada(a, agoraMs))
    .map(a => a.nota);
  if (!notas.length) return { media: null, quantidade: 0 };
  const media = notas.reduce((soma, n) => soma + n, 0) / notas.length;
  return { media: Math.round(media * 10) / 10, quantidade: notas.length };
}

/** Primeiro nome + inicial do último sobrenome. Nome único → só ele. Nunca devolve e-mail ou número. */
export function abreviarNome(nomeCompleto) {
  const nome = typeof nomeCompleto === 'string' ? nomeCompleto.trim().replace(/\s+/g, ' ') : '';
  if (!nome || nome.includes('@') || (nome.match(/\d/g) || []).length >= 8) return null;
  const partes = nome.split(' ');
  const primeiro = partes[0];
  if (partes.length === 1) return primeiro;
  const inicial = [...partes[partes.length - 1]][0];
  if (!inicial || !/\p{L}/u.test(inicial)) return null;
  return `${primeiro} ${inicial.toLocaleUpperCase('pt-BR')}.`;
}

/** Uma carona aceita pagamento apenas enquanto o estado efetivo permite. */
export function caronaAceitaPagamento(carona, agoraMs) {
  const saida = millis(carona?.dataHoraSaida);
  return (carona?.status === 'ABERTA' || carona?.status === 'LOTADA')
    && !carona.encerrandoCheckouts && millis(carona.iniciadaEm) === null && saida !== null && agoraMs < saida;
}

export function caronaPrazoDeInicioEncerrado(carona, agoraMs) {
  const saida = millis(carona?.dataHoraSaida);
  return saida === null || agoraMs > saida + EXPIRA_APOS_SAIDA_MS;
}

export function preferenciaSemCobranca(p) {
  return Boolean(p?.mpPreferenceId && !p.mpPaymentId && !p.checkoutEmCriacao && !p.checkoutIncerto
    && ['PREFERENCIA_CRIADA', 'PREFERENCIA_EXPIRADA', 'PENDENTE'].includes(p.status));
}

export function statusPagamentoExibicao(p, agoraMs) {
  if (!preferenciaSemCobranca(p)) {
    return p.status === 'EM_PROCESSAMENTO' && p.mpStatus === 'pending' ? 'PENDENTE' : p.status;
  }
  const fim = millis(p.checkoutVenceEm);
  return p.checkoutEncerradoEm || p.status === 'PREFERENCIA_EXPIRADA' || (fim !== null && fim <= agoraMs)
    ? 'PREFERENCIA_EXPIRADA' : 'PREFERENCIA_CRIADA';
}

/** Um resultado final permite nova cobrança somente após o encerramento da preferência anterior. */
export function bloqueiaNovoCheckout(p) {
  if (preferenciaSemCobranca(p) && p.checkoutEncerradoEm && p.checkoutReemissaoConfirmadaEm) return false;
  return !['RECUSADO', 'CANCELADO'].includes(p?.status)
    || Boolean(p.mpPreferenceId && !p.checkoutEncerradoEm);
}

export function pagamentoQueBloqueiaCheckout(pagamentos) {
  const bloqueios = pagamentos.filter(bloqueiaNovoCheckout);
  return bloqueios.find(p => p.status === 'APROVADO') || bloqueios.find(p => p.status === 'DIVERGENTE')
    || bloqueios.find(p => !preferenciaSemCobranca(p)) || bloqueios[0];
}
