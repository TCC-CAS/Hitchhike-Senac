// Cálculo financeiro do Split 1:1 (Mercado Pago), em centavos inteiros.
// A tarifa do Mercado Pago é apenas ESTIMADA (percentual configurável): o valor real só é
// conhecido após a aprovação e é conferido na reconciliação (fee_details / net_received_amount).

const LIMITE_TARIFA_PERCENT = 20;
const TIPOS = ['credit_card', 'debit_card', 'ticket', 'atm', 'prepaid_card', 'bank_transfer'];

export function meiosDoSplit(metodo) {
  if (!['PIX', 'CARTAO', 'SALDO'].includes(metodo)) return null;
  const permitido = { PIX: 'bank_transfer', CARTAO: 'credit_card', SALDO: 'account_money' }[metodo];
  return {
    excluded_payment_types: TIPOS.filter(id => id !== permitido).map(id => ({ id })),
    ...(metodo === 'CARTAO' ? { installments: 1, default_installments: 1 } : {}),
    ...(metodo === 'PIX' ? { default_payment_method_id: 'pix' } : {})
  };
}

export function meioSplitConfere(metodo, mp) {
  if (metodo === 'PIX') return mp.payment_method_id === 'pix';
  if (metodo === 'SALDO') return mp.payment_method_id === 'account_money';
  return metodo === 'CARTAO' && mp.payment_type_id === 'credit_card' && mp.installments === 1
    && typeof mp.payment_method_id === 'string' && mp.payment_method_id.length > 0
    && mp.payment_method_id !== 'account_money' && mp.payment_method_id !== 'pix';
}

/** Lê o percentual de tarifa estimada (ex.: "0.99" ou "0,99") e devolve pontos-base (99). */
export function lerTarifaEstimadaBp(valor) {
  if (typeof valor !== 'string') return null;
  const texto = valor.trim().replace(',', '.');
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(texto)) return null;
  const percentual = Number(texto);
  if (!Number.isFinite(percentual) || percentual < 0 || percentual > LIMITE_TARIFA_PERCENT) return null;
  return Math.round(percentual * 100);
}

/**
 * Divide o total entre motorista, Hitchhike e Mercado Pago (estimativa).
 *  marketplaceFee = comissão bruta (25%) − tarifa MP estimada (arredondada para CIMA, a favor do motorista).
 * Nada aqui garante o repasse: só a reconciliação com a API prova o valor real.
 */
export function calcularSplit({ baseCentavos, taxaCentavos, tarifaBp }) {
  const inteiros = [baseCentavos, taxaCentavos, tarifaBp].every(n => Number.isSafeInteger(n) && n >= 0);
  if (!inteiros) return { viavel: false, motivo: 'parametros_invalidos' };
  const totalCentavos = baseCentavos + taxaCentavos;
  const tarifaEstimadaCentavos = Math.floor((totalCentavos * tarifaBp + 9999) / 10000);
  const marketplaceFeeCentavos = taxaCentavos - tarifaEstimadaCentavos;
  if (marketplaceFeeCentavos < 1) return { viavel: false, motivo: 'comissao_insuficiente_para_tarifa' };
  return {
    viavel: true,
    baseCentavos,
    taxaCentavos,
    totalCentavos,
    tarifaEstimadaCentavos,
    marketplaceFeeCentavos,
    motoristaPrevistoCentavos: totalCentavos - tarifaEstimadaCentavos - marketplaceFeeCentavos,
    hitchhikeLiquidoPrevistoCentavos: marketplaceFeeCentavos,
    estimado: true
  };
}

const centavos = valor => (typeof valor === 'number' && Number.isFinite(valor)
  ? Math.round(Number((valor * 100).toFixed(4))) : null);

/**
 * Extrai a conferência financeira de um pagamento consultado na API do Mercado Pago.
 * Só usa campos presentes; se faltarem, a reconciliação fica INDISPONIVEL (nunca presume).
 */
export function conferirRepasse(mp, baseCentavos, comissaoEsperadaCentavos) {
  const liquido = centavos(mp?.transaction_details?.net_received_amount);
  const total = centavos(mp?.transaction_amount);
  const detalhes = Array.isArray(mp?.fee_details) ? mp.fee_details : [];
  const soma = tipos => {
    const valores = detalhes.filter(f => tipos.includes(f?.type)).map(f => centavos(f.amount));
    return valores.length && valores.every(Number.isSafeInteger) ? valores.reduce((t, n) => t + n, 0) : null;
  };
  const tarifaRealCentavos = soma(['mercadopago_fee']);
  const comissaoRealCentavos = soma(['application_fee', 'marketplace_fee']);
  if ([liquido, total, tarifaRealCentavos, comissaoRealCentavos, baseCentavos].some(v => !Number.isSafeInteger(v))) {
    return { situacao: 'INDISPONIVEL', tarifaRealCentavos, comissaoRealCentavos, liquidoMotoristaCentavos: liquido };
  }
  const diferenca = liquido - baseCentavos;
  const comissaoConfere = comissaoEsperadaCentavos === undefined || comissaoRealCentavos === comissaoEsperadaCentavos;
  const valoresFecham = tarifaRealCentavos >= 0 && comissaoRealCentavos >= 0 && liquido >= 0
    && total === liquido + tarifaRealCentavos + comissaoRealCentavos;
  return {
    situacao: diferenca === 0 && comissaoConfere && valoresFecham ? 'CONFERIDA' : 'DIVERGENTE',
    tarifaRealCentavos,
    comissaoRealCentavos,
    liquidoMotoristaCentavos: liquido,
    diferencaMotoristaCentavos: diferenca
  };
}
