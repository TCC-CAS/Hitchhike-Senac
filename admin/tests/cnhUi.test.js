import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../public/cnhUi.js', import.meta.url), 'utf8');

test('painel diferencia nomes e mostra a conferência concluída sem alterar a pré-análise', () => {
  const preAnalise = {
    status: 'concluida', recomendacao: 'inconsistencias_encontradas', confianca: 94,
    checklist: [{ status: 'erro', titulo: 'Divergência de identidade detectada', detalhe: 'Leitura original' }]
  };
  const c = { uid: 'sintetico', identidadeStatus: 'abreviado', preAnalise };
  const estado = { cnh: { itens: [c] } };
  const ui = runInNewContext(`${script}\n({ indicadorCnh, renderChecklistPreAnalise, podeAprovarCnh })`, {
    state: estado, esc: value => String(value ?? '')
  });
  assert.match(ui.indicadorCnh(c.uid), /badge pendente">Possível nome abreviado/);
  assert.equal(ui.podeAprovarCnh(c), false);
  c.identidadeStatus = 'divergente';
  assert.match(ui.indicadorCnh(c.uid), /badge suspenso">Divergência de identidade/);
  Object.assign(c, { apta: true, situacao: 'conferida' });
  assert.equal(ui.podeAprovarCnh(c), true);
  c.aprovacaoVigente = true;
  assert.equal(ui.podeAprovarCnh(c), false);
  assert.match(ui.indicadorCnh(c.uid), /Conferência concluída.*Motorista aprovado/);
  assert.doesNotMatch(ui.indicadorCnh(c.uid), /inconsistência|divergência/i);
  assert.match(ui.renderChecklistPreAnalise(preAnalise), /Confiança OCR: 94%/);
  assert.match(ui.renderChecklistPreAnalise(preAnalise), /Divergência de identidade detectada/);
});
