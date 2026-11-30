import test from 'node:test';
import assert from 'node:assert/strict';
import { criarProcessadorReembolsos } from '../reembolsos.js';
import { criarFirestoreFalso } from './helpers/firestoreFalso.js';

test('fila compartilhada: um ambiente não reserva, altera ou audita reembolsos do outro', async () => {
  for (const ambiente of ['TESTE', 'PRODUCAO']) {
    for (const jaAgendado of [false, true]) {
      const agora = new Date('2026-11-29T12:00:00Z');
      const outro = ambiente === 'TESTE' ? 'PRODUCAO' : 'TESTE';
      const p = { id: 'p1', ambiente: outro, status: 'APROVADO', caronaId: 'c1', mpPaymentId: '77',
        totalCentavos: 2500, ...(jaAgendado ? {
          reembolso: { status: 'REEMBOLSO_PENDENTE', tentativas: 0 }, reembolsoProximaEm: agora
        } : {}) };
      const db = criarFirestoreFalso([['pagamentos/p1', p], ['caronas/c1', { status: 'CANCELADA' }]]);
      const antes = structuredClone([...db.docs]);
      const proibido = () => { throw new Error('Não deve acessar o provedor ou a credencial de outro ambiente'); };
      const servico = criarProcessadorReembolsos({ banco: () => db, agora: () => agora,
        config: () => ({ ambiente, reembolsosAtivos: true, reembolsoPagamentoIds: jaAgendado ? [] : ['77'] }),
        mercadoPago: proibido, idMp: String, validarPagamento: proibido,
        reconciliarExistente: proibido, tokenDoSplit: proibido });
      for (const modo of ['automatico', 'manual', 'consulta']) assert.equal(await servico.processar('p1', modo), null);
      await servico.varrer(proibido);
      assert.deepEqual([...db.docs], antes);
    }
  }
});
