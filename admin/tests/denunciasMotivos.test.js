import test from 'node:test';
import assert from 'node:assert/strict';
import { criarServicoDenuncias } from '../denuncias.js';
import { criarFirestoreFalso } from './helpers/firestoreFalso.js';

test('motivos dos dois papéis são enviados e exibidos no painel, preservando categorias legadas', async () => {
  const porPapel = [
    ['pass', 'mot', ['DIRECAO', 'VEICULO_DIFERENTE', 'MOTORISTA_DIFERENTE', 'COBRANCA_INDEVIDA', 'ASSEDIO_DESRESPEITO', 'ATRASO', 'OUTROS']],
    ['mot', 'pass', ['COMPORTAMENTO', 'AUSENCIA', 'DANOS_SUJEIRA', 'REGRAS_CARONA', 'ASSEDIO_DESRESPEITO', 'ATRASO', 'OUTROS']]
  ];
  for (const [autor, alvo, categorias] of porPapel) {
    for (const categoria of categorias) {
      const db = criarFirestoreFalso([
        ['caronas/c1', { motoristaUid: 'mot', status: 'CONCLUIDA' }],
        ['solicitacoes_caronas/c1_pass', { caronaId: 'c1', motoristaUid: 'mot', passageiroUid: 'pass', status: 'ACEITA' }]
      ]);
      const servico = criarServicoDenuncias({ banco: () => db });
      const { id } = await servico.registrar(autor, 'c1', {
        denunciadoUid: alvo, categoria, descricao: 'Relato sintético para conferência.'
      });
      assert.equal(db.docs.get(`denuncias/${id}`).categoria, categoria);
      const painel = await servico.listar({});
      assert.ok(painel.categorias[categoria]);
      assert.equal(painel.categorias.VEICULO, 'Divergência nos dados do veículo');
      assert.equal(painel.categorias.ASSEDIO, 'Assédio ou discriminação');
      assert.equal(painel.categorias.FRAUDE, 'Suspeita de fraude');
    }
  }
});
