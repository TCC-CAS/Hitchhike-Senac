import test from 'node:test';
import assert from 'node:assert/strict';
import { criarFirestoreFalso } from './helpers/firestoreFalso.js';
import {
  HORA, MINUTO, DIA, abreviarNome, avaliacaoRevelada, calcularReputacao,
  caronaAceitaPagamento, exibicaoDeCarona, motoristaApto, passageiroElegivel, statusExibicao,
  transicaoPermitida
} from '../caronasCiclo.js';
import { criarServicoCaronas, criarTratadorCaronas, definirTratadorCaronasParaTeste } from '../caronasApi.js';
import { criarServicoDenuncias } from '../denuncias.js';

const AGORA_BASE = Date.parse('2026-11-26T14:00:00.000Z');
const SAIDA_FUTURA = AGORA_BASE + 2 * HORA;
const CNH_VIGENTE_MS = AGORA_BASE + 30 * DIA;

function criarAmbiente(docsIniciais = [], agoraInicial = AGORA_BASE, dependencias = {}) {
  let relogio = agoraInicial;
  const fs = criarFirestoreFalso([
    ['usuarios/mot1', {
      nome: 'Mariana Souza',
      email: 'mariana@senacsp.edu.br',
      status: 'ATIVO',
      papelAtivo: 'MOTORISTA',
      condutorValidado: true,
      cnhTipoHabilitacao: 'DEFINITIVA',
      cnhCategoria: 'B',
      cnhValidade: '2030-11-18',
      cnhValidadeFimMs: CNH_VIGENTE_MS,
      cnhRevisaoNecessaria: false
    }],
    ['usuarios/motVencido', {
      nome: 'Carlos Vencido',
      email: 'carlos@senacsp.edu.br',
      status: 'ATIVO',
      papelAtivo: 'MOTORISTA',
      condutorValidado: true,
      cnhTipoHabilitacao: 'DEFINITIVA',
      cnhCategoria: 'B',
      cnhValidade: '2024-01-01',
      cnhValidadeFimMs: AGORA_BASE - DIA,
      cnhRevisaoNecessaria: false
    }],
    ['usuarios/pass1', {
      nome: 'Pedro Almeida',
      email: 'pedro@senacsp.edu.br',
      status: 'ATIVO',
      papelAtivo: 'PASSAGEIRO',
      condutorValidado: false
    }],
    ['usuarios/pass2', {
      nome: 'Cher',
      email: 'cher@sp.senac.br',
      status: 'ATIVO',
      papelAtivo: 'PASSAGEIRO',
      condutorValidado: false
    }],
    ['usuarios/intruso', {
      nome: 'Intruso Silva',
      email: 'intruso@senac.br',
      status: 'ATIVO',
      papelAtivo: 'PASSAGEIRO',
      condutorValidado: false
    }],
    ['solicitacoes_motoristas/mot1', {
      motoristaUid: 'mot1',
      status: 'APROVADA',
      modelo: 'Honda Fit',
      cor: 'Prata',
      placa: 'ABC1D23'
    }],
    ...docsIniciais
  ]);

  const servico = criarServicoCaronas({
    firestore: () => fs,
    agoraMs: () => relogio,
    serverTimestamp: () => new Date(relogio),
    ...dependencias
  });

  return {
    fs,
    servico,
    avancar(ms) { relogio += ms; },
    definirAgora(ms) { relogio = ms; },
    agora: () => relogio
  };
}

test('funções puras: statusExibicao, transições, abreviação de nomes e registros antigos', () => {
  assert.equal(abreviarNome('Pedro Augusto Almeida'), 'Pedro A.');
  assert.equal(abreviarNome('Mariana Souza'), 'Mariana S.');
  assert.equal(abreviarNome('Cher'), 'Cher');
  assert.equal(abreviarNome('pedro@senacsp.edu.br'), null);
  assert.equal(abreviarNome('11999998888'), null);
  assert.equal(abreviarNome('   '), null);

  assert.equal(transicaoPermitida('ABERTA', 'EM_ANDAMENTO'), true);
  assert.equal(transicaoPermitida('EM_ANDAMENTO', 'CONCLUIDA'), true);
  assert.equal(transicaoPermitida('CONCLUIDA', 'ABERTA'), false);
  assert.equal(transicaoPermitida('CANCELADA', 'ABERTA'), false);

  const baseMot = { status: 'ATIVO', condutorValidado: true, cnhRevisaoNecessaria: false, cnhCategoria: 'B', cnhValidadeFimMs: CNH_VIGENTE_MS };
  assert.equal(motoristaApto({ ...baseMot, cnhTipoHabilitacao: 'DEFINITIVA' }, AGORA_BASE), true);
  assert.equal(motoristaApto({ ...baseMot }, AGORA_BASE), false, 'sem classificação nunca é apto');
  assert.equal(motoristaApto({ ...baseMot, cnhTipoHabilitacao: 'NAO_IDENTIFICADA' }, AGORA_BASE), false);
  assert.equal(motoristaApto({ ...baseMot, cnhTipoHabilitacao: 'PPD' }, AGORA_BASE), false);
  for (const cnhCategoria of [undefined, 'AB', 'A', 'ACC', 'C', 'D', 'E', 'AE']) {
    assert.equal(motoristaApto({ ...baseMot, cnhTipoHabilitacao: 'DEFINITIVA', cnhCategoria }, AGORA_BASE), false);
  }

  // Registro antigo cujo horário passou sem início nunca vira CONCLUIDA automaticamente
  const saidaPassada2h = AGORA_BASE - 2 * HORA;
  assert.equal(
    statusExibicao({ status: 'ABERTA', saidaMs: saidaPassada2h, vagasDisponiveis: 2 }, AGORA_BASE),
    'AGUARDANDO_INICIO'
  );
  const saidaPassada8h = AGORA_BASE - 8 * HORA;
  assert.equal(
    statusExibicao({ status: 'ABERTA', saidaMs: saidaPassada8h, vagasDisponiveis: 2 }, AGORA_BASE),
    'AGUARDANDO_INICIO'
  );
  assert.equal(
    statusExibicao({ status: 'ENCERRADA', saidaMs: saidaPassada8h, vagasDisponiveis: 0 }, AGORA_BASE),
    'EXPIRADA'
  );
});

test('servidor bloqueia pedidos na partida e permite iniciar até o limite de 15 minutos', async () => {
  for (const ms of [-1, 0, 1, 15 * MINUTO, 15 * MINUTO + 1]) {
    const amb = criarAmbiente([
      ['caronas/prazo', { motoristaUid: 'mot1', dataHoraSaida: new Date(AGORA_BASE), status: 'ABERTA', vagasDisponiveis: 1 }],
      ['solicitacoes_caronas/prazo_pass1', { caronaId: 'prazo', motoristaUid: 'mot1', passageiroUid: 'pass1', status: 'ACEITA' }]
    ], AGORA_BASE + ms);
    assert.equal((await amb.servico.situacao('pass2', 'prazo')).podeSolicitar, ms < 0);
    assert.equal((await amb.servico.situacao('pass1', 'prazo')).podePagar, ms < 0);
    if (ms <= 15 * MINUTO) {
      assert.equal((await amb.servico.iniciar('mot1', 'prazo')).status, 'EM_ANDAMENTO');
      assert.equal((await amb.servico.situacao('pass1', 'prazo')).podePagar, false);
    } else {
      await assert.rejects(() => amb.servico.iniciar('mot1', 'prazo'), e => e.codigo === 'CARONA_VENCIDA');
    }
  }
});

test('varredura expira as não iniciadas, agenda devoluções e preserva companheiros e histórico', async () => {
  const carona = status => ({ motoristaUid: 'mot1', dataHoraSaida: new Date(AGORA_BASE), status, vagasDisponiveis: 1 });
  const amb = criarAmbiente([
    ['caronas/semPagamento', carona('ABERTA')], ['caronas/emAndamento', carona('EM_ANDAMENTO')],
    ['caronas/concluida', carona('CONCLUIDA')],
    ['caronas/checkoutFechado', carona('ABERTA')],
    ['pagamentos/checkoutFechado', { caronaId: 'checkoutFechado', status: 'PENDENTE',
      checkoutEncerradoEm: new Date(AGORA_BASE), checkoutSemPagamentoEm: new Date(AGORA_BASE + 15 * MINUTO + 1) }],
    ['solicitacoes_caronas/semPagamento_pass1', { caronaId: 'semPagamento', motoristaUid: 'mot1', passageiroUid: 'pass1', status: 'PENDENTE' }],
    ...['PENDENTE', 'EM_PROCESSAMENTO', 'APROVADO', 'DIVERGENTE'].flatMap(status => [
      [`caronas/${status}`, carona('LOTADA')],
      [`pagamentos/${status}`, { caronaId: status, solicitacaoId: `${status}_pass1`, passageiroUid: 'pass1', status }],
      [`solicitacoes_caronas/${status}_pass1`, { caronaId: status, motoristaUid: 'mot1', passageiroUid: 'pass1', status: 'ACEITA' }]
    ])
  ], AGORA_BASE + 15 * MINUTO);
  assert.deepEqual(await amb.servico.varrerExpiradas(2), { expiradas: 0 });
  amb.avancar(1);
  assert.deepEqual(await amb.servico.varrerExpiradas(2), { expiradas: 6 });
  assert.equal(amb.fs.docs.get('solicitacoes_caronas/semPagamento_pass1').status, 'CANCELADA');
  assert.equal(amb.fs.docs.get('caronas/semPagamento').status, 'EXPIRADA');
  assert.equal(amb.fs.docs.get('caronas/checkoutFechado').status, 'EXPIRADA');
  assert.equal(amb.fs.docs.get('pagamentos/checkoutFechado').status, 'PENDENTE');
  for (const status of ['PENDENTE', 'EM_PROCESSAMENTO', 'APROVADO', 'DIVERGENTE']) {
    assert.equal(amb.fs.docs.get(`caronas/${status}`).status, 'EXPIRADA');
    assert.equal(amb.fs.docs.get(`pagamentos/${status}`).status, status);
    const s = await amb.servico.situacao('pass1', status);
    assert.equal(s.pagamento.id, status);
    assert.equal(s.pagamento.status, status);
    assert.equal(s.pagamento.reembolso.status, 'REEMBOLSO_PENDENTE');
    assert.equal(s.podePagar, false);
    assert.equal((await amb.servico.situacao('pass2', status)).pagamento, null);
  }
  amb.avancar(2 * DIA);
  await amb.servico.varrerExpiradas();
  assert.equal(amb.fs.docs.get('caronas/emAndamento').status, 'EM_ANDAMENTO');
  assert.equal(amb.fs.docs.get('caronas/concluida').status, 'CONCLUIDA');
});

test('início antecipado encerra o checkout antes de transicionar e mantém o pagamento pendente', async () => {
  const saida = AGORA_BASE + 10 * MINUTO;
  const amb = criarAmbiente([
    ['caronas/cedo', { motoristaUid: 'mot1', status: 'ABERTA', dataHoraSaida: new Date(saida), vagasDisponiveis: 1 }],
    ['solicitacoes_caronas/cedo_pass1', { motoristaUid: 'mot1', caronaId: 'cedo', passageiroUid: 'pass1', status: 'ACEITA' }],
    ['pagamentos/pedido', { caronaId: 'cedo', status: 'PENDENTE', mpPreferenceId: 'pref', checkoutVenceEm: new Date(saida) }]
  ], AGORA_BASE, {
    programarCheckout: async (p, fim) => {
      assert.equal(p.id, 'pedido');
      assert.equal(amb.fs.docs.get('caronas/cedo').status, 'ABERTA');
      assert.equal(caronaAceitaPagamento(amb.fs.docs.get('caronas/cedo'), AGORA_BASE), false);
      assert.equal(fim, AGORA_BASE);
      amb.fs.docs.get('pagamentos/pedido').checkoutVenceEm = new Date(fim);
      return true;
    }
  });
  assert.equal((await amb.servico.iniciar('mot1', 'cedo')).status, 'EM_ANDAMENTO');
  assert.equal(amb.fs.docs.get('pagamentos/pedido').status, 'PENDENTE');
});

test('início e cancelamento concorrentes produzem apenas um encerramento ou início', async () => {
  const motivo = 'Motorista indisponível';
  for (const cancelarPrimeiro of [true, false]) {
    const amb = criarAmbiente([
      ['caronas/disputa', { motoristaUid: 'mot1', dataHoraSaida: new Date(AGORA_BASE), status: 'ABERTA' }],
      ['solicitacoes_caronas/disputa_pass1', { caronaId: 'disputa', motoristaUid: 'mot1', passageiroUid: 'pass1', status: 'ACEITA' }],
      ['pagamentos/pag', { caronaId: 'disputa', status: 'APROVADO', totalCentavos: 3750 }]
    ]);
    const cancelar = () => amb.servico.cancelar('mot1', 'disputa', motivo);
    const iniciar = () => amb.servico.iniciar('mot1', 'disputa');
    const ordem = cancelarPrimeiro ? [cancelar, iniciar] : [iniciar, cancelar];
    const resultados = await Promise.allSettled(ordem.map(acao => acao()));
    assert.deepEqual(resultados.map(r => r.status), ['fulfilled', 'rejected']);
    amb.avancar(16 * MINUTO);
    assert.equal((await amb.servico.varrerExpiradas()).expiradas, 0);
    assert.equal(Boolean(amb.fs.docs.get('pagamentos/pag').reembolso), cancelarPrimeiro);
  }
});

test('aceite e decremento atômico de vagas, concorrência pela última vaga e bloqueio de motorista não apto', async () => {
  const amb = criarAmbiente([
    ['caronas/c1', {
      id: 'c1',
      motoristaUid: 'mot1',
      origem: 'Jabaquara',
      destino: 'Senac Santo Amaro',
      dataHoraSaida: new Date(SAIDA_FUTURA),
      vagasTotais: 1,
      vagasDisponiveis: 1,
      valor: 12,
      status: 'ABERTA'
    }],
    ['solicitacoes_caronas/c1_pass1', {
      id: 'c1_pass1',
      caronaId: 'c1',
      motoristaUid: 'mot1',
      passageiroUid: 'pass1',
      status: 'PENDENTE'
    }],
    ['solicitacoes_caronas/c1_pass2', {
      id: 'c1_pass2',
      caronaId: 'c1',
      motoristaUid: 'mot1',
      passageiroUid: 'pass2',
      status: 'PENDENTE'
    }]
  ]);

  // Terceiro não pode aceitar
  await assert.rejects(
    () => amb.servico.aceitar('intruso', 'c1', 'pass1'),
    err => err.codigo === 'NAO_EH_MOTORISTA' && err.status === 403
  );

  // Concorrência pela última vaga: duas chamadas simultâneas na mesma fila transacional
  const [r1, r2] = await Promise.allSettled([
    amb.servico.aceitar('mot1', 'c1', 'pass1'),
    amb.servico.aceitar('mot1', 'c1', 'pass2')
  ]);
  const sucessos = [r1, r2].filter(r => r.status === 'fulfilled');
  const falhas = [r1, r2].filter(r => r.status === 'rejected');
  assert.equal(sucessos.length, 1);
  assert.equal(falhas.length, 1);
  assert.equal(sucessos[0].value.vagasDisponiveis, 0);
  assert.equal(sucessos[0].value.caronaStatus, 'LOTADA');
  assert.equal(falhas[0].reason.codigo, 'SEM_VAGAS');

  const caronaDepois = amb.fs.docs.get('caronas/c1');
  assert.equal(caronaDepois.vagasDisponiveis, 0);
  assert.equal(caronaDepois.status, 'LOTADA');

  // Motorista com CNH vencida não consegue aceitar
  amb.fs.docs.set('caronas/cVenc', {
    id: 'cVenc',
    motoristaUid: 'motVencido',
    dataHoraSaida: new Date(SAIDA_FUTURA),
    vagasTotais: 2,
    vagasDisponiveis: 2,
    valor: 10,
    status: 'ABERTA'
  });
  amb.fs.docs.set('solicitacoes_caronas/cVenc_pass1', {
    id: 'cVenc_pass1',
    caronaId: 'cVenc',
    motoristaUid: 'motVencido',
    passageiroUid: 'pass1',
    status: 'PENDENTE'
  });
  await assert.rejects(
    () => amb.servico.aceitar('motVencido', 'cVenc', 'pass1'),
    err => err.codigo === 'MOTORISTA_NAO_APTO'
  );
});

test('cancelamento com motivo: autorização, pagamentos independentes e viagens iniciadas protegidas', async () => {
  const amb = criarAmbiente([
    ['caronas/cCancel', {
      id: 'cCancel',
      motoristaUid: 'mot1',
      origem: 'Interlagos',
      destino: 'Senac Santo Amaro',
      dataHoraSaida: new Date(SAIDA_FUTURA),
      vagasTotais: 2,
      vagasDisponiveis: 1,
      valor: 15,
      status: 'ABERTA'
    }],
    ['solicitacoes_caronas/cCancel_pass1', {
      id: 'cCancel_pass1',
      caronaId: 'cCancel',
      motoristaUid: 'mot1',
      passageiroUid: 'pass1',
      status: 'ACEITA'
    }],
    ['solicitacoes_caronas/cCancel_pass2', {
      id: 'cCancel_pass2',
      caronaId: 'cCancel',
      motoristaUid: 'mot1',
      passageiroUid: 'pass2',
      status: 'PENDENTE'
    }]
  ]);

  const motivo = 'Motorista indisponível';
  await assert.rejects(() => amb.servico.cancelar('pass1', 'cCancel', motivo), err => err.codigo === 'NAO_EH_MOTORISTA');
  await assert.rejects(() => amb.servico.cancelar('mot1', 'cCancel', 'x'), err => err.codigo === 'MOTIVO_INVALIDO');
  const semPagamento = amb.fs.docs.get('caronas/cCancel');
  amb.fs.docs.set('caronas/semCobranca', { ...semPagamento });
  assert.equal((await amb.servico.cancelar('mot1', 'semCobranca', motivo)).status, 'CANCELADA');
  for (const [i, status] of ['PENDENTE', 'EM_PROCESSAMENTO', 'APROVADO', 'RECUSADO'].entries()) {
    amb.fs.docs.set('pagamentos/pag' + i, { caronaId: 'cCancel', status, totalCentavos: 3750 });
  }
  const res = await amb.servico.cancelar('mot1', 'cCancel', motivo);
  assert.deepEqual(res, { status: 'CANCELADA', solicitacoesCanceladas: 2 });
  assert.equal(amb.fs.docs.get('caronas/cCancel').status, 'CANCELADA');
  assert.equal(amb.fs.docs.get('caronas/cCancel').motivoCancelamento, undefined);
  assert.equal((await amb.servico.situacao('pass1', 'cCancel')).motivoEncerramento, motivo);
  assert.equal((await amb.servico.situacao('mot2', 'cCancel')).motivoEncerramento, undefined);
  assert.equal(amb.fs.docs.get('solicitacoes_caronas/cCancel_pass1').statusAnterior, 'ACEITA');
  for (const i of [0, 1, 2]) assert.equal(amb.fs.docs.get('pagamentos/pag' + i).reembolso.status, 'REEMBOLSO_PENDENTE');
  assert.equal(amb.fs.docs.get('pagamentos/pag3').reembolso, undefined);
  assert.equal(caronaAceitaPagamento(amb.fs.docs.get('caronas/cCancel'), amb.agora()), false);
  await assert.rejects(() => amb.servico.iniciar('mot1', 'cCancel'), err => err.codigo === 'TRANSICAO_INVALIDA');
  amb.fs.docs.set('caronas/andamento', { ...semPagamento, status: 'EM_ANDAMENTO' });
  amb.fs.docs.set('caronas/finalizada', { ...semPagamento, status: 'CONCLUIDA' });
  for (const id of ['andamento', 'finalizada']) {
    await assert.rejects(() => amb.servico.cancelar('mot1', id, motivo), err => err.codigo === 'TRANSICAO_INVALIDA');
  }
});

test('ciclo completo da viagem, privacidade por etapa, avaliações às cegas e cálculo de reputação', async () => {
  const amb = criarAmbiente([
    ['caronas/cViagem', {
      id: 'cViagem',
      motoristaUid: 'mot1',
      origem: 'Santo Amaro',
      destino: 'Senac Santo Amaro',
      dataHoraSaida: new Date(SAIDA_FUTURA),
      vagasTotais: 2,
      vagasDisponiveis: 2,
      valor: 0,
      status: 'ABERTA'
    }],
    ['solicitacoes_caronas/cViagem_pass1', {
      id: 'cViagem_pass1',
      caronaId: 'cViagem',
      motoristaUid: 'mot1',
      passageiroUid: 'pass1',
      status: 'PENDENTE'
    }],
    ['solicitacoes_caronas/cViagem_pass2', {
      id: 'cViagem_pass2',
      caronaId: 'cViagem',
      motoristaUid: 'mot1',
      passageiroUid: 'pass2',
      status: 'PENDENTE'
    }]
  ]);

  // 1. Antes do aceite: passageiro solicitante NÃO vê veículo nem participantes
  const sitAntes = await amb.servico.situacao('pass1', 'cViagem');
  assert.equal(sitAntes.veiculo, null);
  assert.equal(sitAntes.motorista.cnhValidada, true);
  assert.equal(sitAntes.motorista.media, null);
  assert.equal(sitAntes.motorista.quantidade, 0);
  await assert.rejects(
    () => amb.servico.participantes('pass1', 'cViagem'),
    err => err.codigo === 'NAO_ELEGIVEL'
  );

  // 2. Aceite de pass1; pass2 continua PENDENTE
  await amb.servico.aceitar('mot1', 'cViagem', 'pass1');
  const sitAceito = await amb.servico.situacao('pass1', 'cViagem');
  assert.deepEqual(sitAceito.veiculo, { modelo: 'Honda Fit', cor: 'Prata', placa: 'ABC1D23' });
  const sitPendente = await amb.servico.situacao('pass2', 'cViagem');
  assert.equal(sitPendente.veiculo, null, 'passageiro pendente não vê placa/veículo');
  const sitIntruso = await amb.servico.situacao('intruso', 'cViagem');
  assert.equal(sitIntruso.veiculo, null, 'terceiro não vê placa/veículo');

  // 3. Não pode iniciar mais de 30 min antes da saída nem concluir antes de iniciar
  await assert.rejects(
    () => amb.servico.iniciar('mot1', 'cViagem'),
    err => err.codigo === 'FORA_DA_JANELA'
  );
  await assert.rejects(
    () => amb.servico.concluir('mot1', 'cViagem'),
    err => err.codigo === 'TRANSICAO_INVALIDA'
  );

  // Avança para 15 min antes da saída e inicia
  amb.definirAgora(SAIDA_FUTURA - 15 * MINUTO);
  const inicio = await amb.servico.iniciar('mot1', 'cViagem');
  assert.equal(inicio.status, 'EM_ANDAMENTO');
  assert.equal(amb.fs.docs.get('solicitacoes_caronas/cViagem_pass2').status, 'CANCELADA');

  // Durante a viagem: veículo continua visível para pass1, mas nomes abreviados e avaliação ainda estão bloqueados
  await assert.rejects(
    () => amb.servico.avaliar('pass1', { caronaId: 'cViagem', avaliadoUid: 'mot1', nota: 5 }),
    err => err.codigo === 'NAO_ELEGIVEL'
  );

  // Passageiro confirma participação durante a viagem
  await amb.servico.confirmarParticipacao('pass1', 'cViagem');

  // Motorista conclui a viagem
  amb.avancar(30 * MINUTO);
  const conc = await amb.servico.concluir('mot1', 'cViagem');
  assert.equal(conc.status, 'CONCLUIDA');

  // Antes de o passageiro confirmar a conclusão, nem histórico de participantes nem avaliação são liberados (impede ação unilateral do motorista)
  await assert.rejects(
    () => amb.servico.participantes('mot1', 'cViagem'),
    err => err.codigo === 'NAO_ELEGIVEL'
  );
  await assert.rejects(
    () => amb.servico.avaliar('mot1', { caronaId: 'cViagem', avaliadoUid: 'pass1', nota: 5 }),
    err => err.codigo === 'NAO_ELEGIVEL'
  );

  // Passageiro confirma conclusão
  await amb.servico.confirmarConclusao('pass1', 'cViagem');

  // Após conclusão confirmada: veículo deixa de ser exibido em situacao e nomes abreviados são liberados somente para os participantes elegíveis
  const sitConcluida = await amb.servico.situacao('pass1', 'cViagem');
  assert.equal(sitConcluida.veiculo, null);
  assert.equal(sitConcluida.acoes.avaliar, true);

  const partPass = await amb.servico.participantes('pass1', 'cViagem');
  assert.equal(partPass.participantes.length, 1);
  assert.equal(partPass.participantes[0].nomeExibicao, 'Mariana S.');
  assert.equal(partPass.participantes[0].papel, 'MOTORISTA');

  const partMot = await amb.servico.participantes('mot1', 'cViagem');
  assert.equal(partMot.participantes.length, 1);
  assert.equal(partMot.participantes[0].nomeExibicao, 'Pedro A.');
  assert.equal(partMot.participantes[0].papel, 'PASSAGEIRO');

  // Terceiro e passageiro não confirmado são bloqueados de ver participantes
  await assert.rejects(() => amb.servico.participantes('intruso', 'cViagem'), err => err.codigo === 'NAO_ELEGIVEL');
  await assert.rejects(() => amb.servico.participantes('pass2', 'cViagem'), err => err.codigo === 'NAO_ELEGIVEL');

  // 4. Avaliações às cegas e bloqueios de autoavaliação / duplicidade / terceiros
  await assert.rejects(
    () => amb.servico.avaliar('pass1', { caronaId: 'cViagem', avaliadoUid: 'pass1', nota: 5 }),
    err => err.codigo === 'AUTOAVALIACAO'
  );
  await assert.rejects(
    () => amb.servico.avaliar('intruso', { caronaId: 'cViagem', avaliadoUid: 'mot1', nota: 5 }),
    err => err.codigo === 'NAO_ELEGIVEL'
  );

  // Passageiro avalia motorista com nota 5: como o motorista ainda não avaliou e não passaram 48h, fica oculta!
  const avaliacao = { caronaId: 'cViagem', avaliadoUid: 'mot1', nota: 5 };
  await assert.rejects(() => amb.servico.avaliar('pass1', { ...avaliacao, comentario: 'á'.repeat(501) }), { status: 400 });
  const av1 = await amb.servico.avaliar('pass1', { ...avaliacao, comentario: '  Ótima\u202E viagem  ' });
  assert.equal(av1.revelada, false);
  assert.deepEqual(await amb.servico.avaliacoesPublicadas('mot1'), { avaliacoes: [] });

  // Avaliação duplicada bloqueada
  await assert.rejects(
    () => amb.servico.avaliar('pass1', { caronaId: 'cViagem', avaliadoUid: 'mot1', nota: 4 }),
    err => err.codigo === 'AVALIACAO_DUPLICADA'
  );

  // Antes da contraparte avaliar (< 48h), a reputação pública do motorista continua sem avaliações reveladas, mas viagens realizadas já conta 1!
  const repAntesPar = await amb.servico.minhaReputacao('mot1');
  assert.equal(repAntesPar.media, null);
  assert.equal(repAntesPar.quantidade, 0);
  assert.equal(repAntesPar.viagens, 1);
  assert.equal(repAntesPar.viagensComoMotorista, 1);

  // Quando o motorista também avalia o passageiro (nota 4), ambas as avaliações do par são reveladas imediatamente
  const av2 = await amb.servico.avaliar('mot1', { caronaId: 'cViagem', avaliadoUid: 'pass1', nota: 4 });
  assert.equal(av2.revelada, true);
  assert.deepEqual(await amb.servico.avaliacoesPublicadas('mot1'), { avaliacoes: [{ nota: 5, comentario: 'Ótima viagem' }] });

  const repMot = await amb.servico.minhaReputacao('mot1');
  assert.equal(repMot.media, 5);
  assert.equal(repMot.quantidade, 1);
  assert.equal(repMot.viagens, 1);

  const repPass = await amb.servico.minhaReputacao('pass1');
  assert.equal(repPass.media, 4);
  assert.equal(repPass.quantidade, 1);
  assert.equal(repPass.viagens, 1);
  assert.equal(repPass.viagensComoPassageiro, 1);
});

test('carona paga exige confirmação por reserva e permite remover só o passageiro sem cobrança', async () => {
  const reserva = passageiroUid => ({ caronaId: 'paga', motoristaUid: 'mot1', passageiroUid, status: 'ACEITA' });
  const ledger = (passageiroUid, status) => ({
    ...reserva(passageiroUid), solicitacaoId: 'paga_' + passageiroUid, status, mpPaymentId: passageiroUid === 'pass1' ? '51' : '52'
  });
  const amb = criarAmbiente([
    ['caronas/paga', { motoristaUid: 'mot1', status: 'LOTADA', valor: 22, vagasTotais: 2,
      vagasDisponiveis: 0, dataHoraSaida: new Date(AGORA_BASE + MINUTO) }],
    ['solicitacoes_caronas/paga_pass1', reserva('pass1')],
    ['solicitacoes_caronas/paga_pass2', reserva('pass2')],
    ['pagamentos/confirmado', ledger('pass1', 'APROVADO')],
    ['pagamentos/pendente', ledger('pass2', 'EM_PROCESSAMENTO')]
  ]);
  const { servico, fs } = amb;
  const motorista = await servico.situacao('mot1', 'paga');
  assert.deepEqual(motorista.reservasFinanceiras.map(r => [r.uid, r.nome, r.status, r.podeRemover]), [
    ['pass1', 'Passageiro 1', 'APROVADO', false],
    ['pass2', 'Passageiro 2', 'EM_PROCESSAMENTO', false]
  ]);
  assert.equal(motorista.acoes.iniciar, false);
  assert.deepEqual((await servico.situacao('pass1', 'paga')).reservasFinanceiras, []);
  await assert.rejects(() => servico.iniciar('mot1', 'paga'), { codigo: 'PAGAMENTO_PENDENTE' });
  await assert.rejects(() => servico.removerReservaNaoPaga('pass2', 'paga', 'pass1'), { status: 403 });
  for (const uid of ['pass1', 'pass2']) {
    await assert.rejects(() => servico.removerReservaNaoPaga('mot1', 'paga', uid), { codigo: 'RESERVA_FINANCEIRA' });
  }
  fs.docs.set('pagamentos/pendente', ledger('pass2', 'RECUSADO'));
  assert.deepEqual(await servico.removerReservaNaoPaga('mot1', 'paga', 'pass2'), { status: 'CANCELADA', vagasDisponiveis: 1 });
  assert.equal(fs.docs.get('solicitacoes_caronas/paga_pass1').status, 'ACEITA');
  assert.equal(fs.docs.get('pagamentos/confirmado').status, 'APROVADO');
  assert.equal((await servico.iniciar('mot1', 'paga')).status, 'EM_ANDAMENTO');
});

test('denúncias privadas exigem vínculo, rejeitam abuso e mantêm histórico de moderação', async () => {
  const doc = i => [
    [`caronas/relato${i}`, { motoristaUid: 'mot1', origem: 'Origem de teste', status: 'ABERTA' }],
    [`solicitacoes_caronas/relato${i}_pass1`, {
      caronaId: 'relato' + i, motoristaUid: 'mot1', passageiroUid: 'pass1',
      status: i === 2 ? 'CANCELADA' : 'ACEITA', statusAnterior: 'ACEITA'
    }],
    [`solicitacoes_caronas/relato${i}_pass2`, {
      caronaId: 'relato' + i, motoristaUid: 'mot1', passageiroUid: 'pass2', status: 'PENDENTE'
    }]
  ];
  const amb = criarAmbiente(Array.from({ length: 7 }, (_, i) => doc(i)).flat());
  const { servico, fs } = amb;
  const moderacao = criarServicoDenuncias({ banco: () => fs, agoraMs: amb.agora });
  const relato = { denunciadoUid: 'mot1', categoria: 'DIRECAO', descricao: '  Condução\u202E relatada  ' };
  for (const status of ['ABERTA', 'LOTADA', 'EM_ANDAMENTO', 'EXPIRADA', 'CANCELADA']) {
    fs.docs.get('caronas/relato0').status = status;
    assert.deepEqual((await servico.situacao('pass1', 'relato0')).alvosDenuncia, []);
    await assert.rejects(() => servico.denunciar('pass1', 'relato0', relato), { codigo: 'CARONA_NAO_CONCLUIDA' });
  }
  fs.docs.get('caronas/relato0').status = 'CONCLUIDA';
  assert.equal((await servico.situacao('pass1', 'relato0')).acoes.avaliar, false);
  for (const uid of ['intruso', 'pass2']) {
    await assert.rejects(() => servico.denunciar(uid, 'relato0', relato), { codigo: 'SEM_VINCULO' });
  }
  await assert.rejects(() => servico.denunciar('mot1', 'relato0', relato), { codigo: 'AUTODENUNCIA' });
  await assert.rejects(() => servico.denunciar('pass1', 'relato0', { ...relato, denunciadoUid: 'pass2' }), { codigo: 'SEM_VINCULO' });
  await assert.rejects(() => servico.denunciar('pass1', 'relato0', { ...relato, categoria: ['DIRECAO'] }), { codigo: 'CATEGORIA_INVALIDA' });
  await assert.rejects(() => servico.denunciar('pass1', 'relato0', { ...relato, descricao: ' ' }), { status: 400 });
  const criada = await servico.denunciar('pass1', 'relato0', relato);
  await assert.rejects(() => servico.denunciar('pass1', 'relato0', relato), { codigo: 'DENUNCIA_DUPLICADA' });
  await servico.denunciar('mot1', 'relato0', { ...relato, denunciadoUid: 'pass1' });
  for (let i = 1; i <= 6; i++) fs.docs.get('caronas/relato' + i).status = 'CONCLUIDA';
  await assert.rejects(() => servico.denunciar('pass1', 'relato2', relato), { codigo: 'SEM_VINCULO' });
  for (const i of [1, 3, 4, 5]) await servico.denunciar('pass1', 'relato' + i, relato);
  await assert.rejects(() => servico.denunciar('pass1', 'relato6', relato), { codigo: 'LIMITE_DENUNCIAS' });
  amb.avancar(DIA);
  await servico.denunciar('pass1', 'relato6', relato);
  await assert.rejects(() => moderacao.analisar(criada.id, { status: 'RESOLVIDA', parecer: '' }, 'admin1'), { status: 400 });
  await moderacao.analisar(criada.id, { status: 'EM_ANALISE', parecer: 'Em revisão' }, 'admin1');
  await moderacao.analisar(criada.id, { status: 'RESOLVIDA', parecer: 'Análise registrada' }, 'admin2');
  const lista = await moderacao.listar({ status: 'RESOLVIDA', categoria: 'DIRECAO', busca: 'condução' });
  assert.deepEqual(lista.denuncias.map(p => p.id), [criada.id]);
  const detalhe = await moderacao.detalhe(criada.id);
  assert.equal(detalhe.descricao, 'Condução relatada');
  assert.equal(detalhe.carona.origem, 'Origem de teste');
  assert.equal(detalhe.responsavel, 'admin2');
  assert.deepEqual(detalhe.historico.map(h => h.status).sort(), ['EM_ANALISE', 'RESOLVIDA']);
  assert.equal(fs.docs.get('usuarios/mot1').status, 'ATIVO');
});

test('avaliação às cegas unilateral é revelada automaticamente após 48 horas da conclusão confirmada', async () => {
  const concluidaMs = AGORA_BASE;
  const amb = criarAmbiente([
    ['caronas/c48', {
      id: 'c48',
      motoristaUid: 'mot1',
      dataHoraSaida: new Date(concluidaMs - HORA),
      iniciadaEm: new Date(concluidaMs - HORA),
      concluidaEm: new Date(concluidaMs),
      vagasTotais: 2,
      vagasDisponiveis: 1,
      valor: 10,
      status: 'CONCLUIDA'
    }],
    ['solicitacoes_caronas/c48_pass2', {
      id: 'c48_pass2',
      caronaId: 'c48',
      motoristaUid: 'mot1',
      passageiroUid: 'pass2',
      status: 'ACEITA',
      participacaoConfirmadaEm: new Date(concluidaMs - 30 * MINUTO),
      conclusaoConfirmadaEm: new Date(concluidaMs)
    }]
  ]);

  const envio = await amb.servico.avaliar('pass2', { caronaId: 'c48', avaliadoUid: 'mot1', nota: 3 });
  assert.equal(envio.revelada, false);
  assert.equal((await amb.servico.minhaReputacao('mot1')).quantidade, 0);

  // Após 47 horas ainda oculta
  amb.avancar(47 * HORA);
  assert.equal((await amb.servico.minhaReputacao('mot1')).quantidade, 0);

  // Após 48 horas revelada sem precisar de timer em memória
  amb.avancar(2 * HORA);
  const rep = await amb.servico.minhaReputacao('mot1');
  assert.equal(rep.quantidade, 1);
  assert.equal(rep.media, 3);
});


for (const cenario of ['INATIVO', 'SEM_PERFIL']) {
  test(`Bloqueia aceite de passageiro ${cenario} sem consumir vaga`, async () => {
    const amb = criarAmbiente([
      ['caronas/cBloqueio', {
        id: 'cBloqueio',
        motoristaUid: 'mot1',
        dataHoraSaida: new Date(SAIDA_FUTURA),
        vagasTotais: 1,
        vagasDisponiveis: 1,
        valor: 10,
        status: 'ABERTA'
      }],
      ['solicitacoes_caronas/cBloqueio_pass1', {
        id: 'cBloqueio_pass1',
        caronaId: 'cBloqueio',
        motoristaUid: 'mot1',
        passageiroUid: 'pass1',
        status: 'PENDENTE'
      }]
    ]);

    if (cenario === 'INATIVO') {
      amb.fs.docs.set('usuarios/pass1', {
        ...amb.fs.docs.get('usuarios/pass1'),
        status: 'INATIVO'
      });
    } else {
      amb.fs.docs.delete('usuarios/pass1');
    }

    await assert.rejects(
      () => amb.servico.aceitar('mot1', 'cBloqueio', 'pass1'),
      err => err.codigo === 'PASSAGEIRO_INATIVO'
        && err.status === 409
    );

    assert.equal(
      amb.fs.docs.get('caronas/cBloqueio').vagasDisponiveis,
      1
    );

    assert.equal(
      amb.fs.docs.get('caronas/cBloqueio').status,
      'ABERTA'
    );

    assert.equal(
      amb.fs.docs.get('solicitacoes_caronas/cBloqueio_pass1').status,
      'PENDENTE'
    );
  });
}


test('HTTP server.js: motorista dono aceita e recusa sem sessão administrativa; intruso é bloqueado e /api/caronas continua admin', async () => {
  const { server } = await import('../server.js');
  const amb = criarAmbiente([
    ['caronas/cHttp', {
      id: 'cHttp',
      motoristaUid: 'mot1',
      dataHoraSaida: new Date(SAIDA_FUTURA),
      vagasTotais: 2,
      vagasDisponiveis: 2,
      valor: 20,
      status: 'ABERTA'
    }],
    ['solicitacoes_caronas/cHttp_pass1', {
      id: 'cHttp_pass1',
      caronaId: 'cHttp',
      motoristaUid: 'mot1',
      passageiroUid: 'pass1',
      status: 'PENDENTE'
    }],
    ['solicitacoes_caronas/cHttp_pass2', {
      id: 'cHttp_pass2',
      caronaId: 'cHttp',
      motoristaUid: 'mot1',
      passageiroUid: 'pass2',
      status: 'PENDENTE'
    }]
  ]);
  const tokens = {
    'token-motorista-valido-1234567890': { uid: 'mot1', email: 'mariana@senacsp.edu.br', email_verified: true },
    'token-passageiro-valido-123456789': { uid: 'pass1', email: 'pedro@senacsp.edu.br', email_verified: true },
    'token-intruso-valido-123456789012': { uid: 'intruso', email: 'intruso@senac.br', email_verified: true }
  };
  definirTratadorCaronasParaTeste(criarTratadorCaronas({
    servico: amb.servico,
    firestore: () => amb.fs,
    agoraMs: () => amb.agora(),
    verificarToken: async t => {
      if (!tokens[t]) throw new Error('inválido');
      return tokens[t];
    }
  }));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const semToken = await fetch(`${base}/api/caronas/cHttp/solicitacoes/pass1/aceitar`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    });
    assert.equal(semToken.status, 401);
    assert.equal((await semToken.json()).codigo, 'NAO_AUTENTICADO');

    const malformada = await fetch(`${base}/api/caronas/cHttp/solicitacoes//aceitar`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    });
    assert.equal(malformada.status, 404);

    for (const tk of ['token-passageiro-valido-123456789', 'token-intruso-valido-123456789012']) {
      const rAceitar = await fetch(`${base}/api/caronas/cHttp/solicitacoes/pass1/aceitar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` },
        body: '{}'
      });
      assert.equal(rAceitar.status, 403);
      assert.equal((await rAceitar.json()).codigo, 'NAO_EH_MOTORISTA');

      const rRecusar = await fetch(`${base}/api/caronas/cHttp/solicitacoes/pass2/recusar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk}` },
        body: '{}'
      });
      assert.equal(rRecusar.status, 403);
      assert.equal((await rRecusar.json()).codigo, 'NAO_EH_MOTORISTA');
    }

    const aceita = await fetch(`${base}/api/caronas/cHttp/solicitacoes/pass1/aceitar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-motorista-valido-1234567890' },
      body: '{}'
    });
    assert.equal(aceita.status, 200);
    assert.equal((await aceita.json()).status, 'ACEITA');
    assert.equal(amb.fs.docs.get('solicitacoes_caronas/cHttp_pass1').status, 'ACEITA');
    assert.equal(amb.fs.docs.get('caronas/cHttp').vagasDisponiveis, 1);

    const recusa = await fetch(`${base}/api/caronas/cHttp/solicitacoes/pass2/recusar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-motorista-valido-1234567890' },
      body: '{}'
    });
    assert.equal(recusa.status, 200);
    assert.equal((await recusa.json()).status, 'RECUSADA');
    assert.equal(amb.fs.docs.get('solicitacoes_caronas/cHttp_pass2').status, 'RECUSADA');

    const adminRota = await fetch(`${base}/api/caronas`);
    assert.equal(adminRota.status, 401);
    assert.match((await adminRota.json()).error, /administrador/i);
  } finally {
    definirTratadorCaronasParaTeste(null);
    await new Promise(r => server.close(r));
  }
});
