
import assert from 'node:assert/strict';
import test, { before, after, beforeEach } from 'node:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { scryptSync } from 'node:crypto';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { criarServicoCaronas, criarTratadorCaronas } from '../caronasApi.js';
import { criarTratadorPagamentos } from '../pagamentos.js';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} from '@firebase/rules-unit-testing';

import {
  collection,
  doc,
  documentId,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  Timestamp
} from 'firebase/firestore';

let env;

const projectId = 'demo-hitchhike';
const emulatorPort = Number(process.env.FIRESTORE_EMULATOR_HOST?.split(':').at(-1) ?? 8080);

function usuario(uid, email, verificado = true) {
  return env.authenticatedContext(uid, {
    email,
    email_verified: verificado
  }).firestore();
}

function motorista() {
  return usuario('motorista', 'motorista@senacsp.edu.br');
}

function passageiro() {
  return usuario('passageiro', 'passageiro@senacsp.edu.br');
}

function terceiro() {
  return usuario('terceiro', 'terceiro@senacsp.edu.br');
}

function perfil(uid, extra = {}) {
  return {
    nome: 'Usuario Teste',
    email: `${uid}@senacsp.edu.br`,
    curso: 'Sistemas de Informacao',
    instituicao: 'Senac',
    papelAtivo: 'PASSAGEIRO',
    status: 'ATIVO',
    condutorValidado: false,
    ...extra
  };
}

function carona(id = 'carona1', uid = 'motorista') {
  return {
    id,
    motoristaUid: uid,
    origem: 'Senac',
    destino: 'Estacao',
    dataHoraSaida: Timestamp.fromMillis(Date.now() + 3600000),
    vagasTotais: 1,
    vagasDisponiveis: 1,
    valor: 10,
    status: 'ABERTA',
    paradas: []
  };
}

function solicitacao(uid = 'passageiro') {
  return {
    id: `carona1_${uid}`,
    caronaId: 'carona1',
    motoristaUid: 'motorista',
    passageiroUid: uid,
    status: 'PENDENTE',
    criadoEm: serverTimestamp()
  };
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: '127.0.0.1',
      port: emulatorPort,
      rules: readFileSync(
        new URL('../firestore.rules', import.meta.url),
        'utf8'
      )
    }
  });
});

after(async () => {
  if (env) await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();

  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();

    await Promise.all([
      setDoc(doc(db, 'usuarios', 'motorista'),
        perfil('motorista', {
          papelAtivo: 'MOTORISTA',
          condutorValidado: true,
          cnhTipoHabilitacao: 'DEFINITIVA',
          cnhCategoria: 'B',
          cnhRevisaoNecessaria: false,
          cnhValidadeFimMs: Date.now() + 86400000
        })),

      setDoc(doc(db, 'usuarios', 'passageiro'),
        perfil('passageiro')),

      setDoc(doc(db, 'usuarios', 'terceiro'),
        perfil('terceiro')),

      setDoc(doc(db, 'usuarios', 'vencido'),
        perfil('vencido', {
          papelAtivo: 'MOTORISTA',
          condutorValidado: true,
          cnhTipoHabilitacao: 'DEFINITIVA',
          cnhCategoria: 'B',
          cnhValidadeFimMs: Date.now() - 86400000
        })),

      setDoc(doc(db, 'caronas', 'carona1'),
        carona()),

      setDoc(doc(db, 'solicitacoes_motoristas', 'motorista'), {
        placa: 'AAA0A00',
        modelo: 'Veiculo ficticio'
      }),

      ...[
        'cnh_admin',
        'cnh_eventos',
        'pagamentos',
        'motoristas_mp',
        'nomes_abreviados',
        'avaliacoes'
      ].map(colecao =>
        setDoc(doc(db, colecao, 'teste'), {
          ficticio: true
        })
      )
    ]);
  });
});

test('Bloqueia visitante sem autenticacao', async () => {
  const db = env.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(db, 'caronas', 'carona1')));
});

test('Bloqueia email externo', async () => {
  const db = usuario('externo', 'teste@gmail.com');
  await assertFails(getDoc(doc(db, 'caronas', 'carona1')));
});

test('Bloqueia email institucional nao verificado', async () => {
  const db = usuario('teste', 'teste@senacsp.edu.br', false);
  await assertFails(getDoc(doc(db, 'caronas', 'carona1')));
});

test('Permite os tres dominios institucionais configurados', async () => {
  for (const dominio of [
    'senacsp.edu.br',
    'sp.senac.br',
    'senac.br'
  ]) {
    const db = usuario('passageiro', `passageiro@${dominio}`);
    await assertSucceeds(getDoc(doc(db, 'caronas', 'carona1')));
  }
});

test('Permite leitura do proprio perfil', async () => {
  await assertSucceeds(
    getDoc(doc(passageiro(), 'usuarios', 'passageiro'))
  );
});

test('Bloqueia leitura do perfil de terceiros', async () => {
  await assertFails(
    getDoc(doc(passageiro(), 'usuarios', 'motorista'))
  );
});

test('Permite cadastro legitimo de passageiro', async () => {
  const db = usuario('novo', 'novo@senacsp.edu.br');
  await assertSucceeds(
    setDoc(doc(db, 'usuarios', 'novo'), perfil('novo'))
  );
});

test('Exige todos os campos do perfil e cria apenas no papel passageiro', async () => {
  const db = usuario('novo', 'novo@senacsp.edu.br');
  const ref = doc(db, 'usuarios', 'novo');
  for (const campo of Object.keys(perfil('novo'))) {
    const dados = perfil('novo');
    delete dados[campo];
    await assertFails(setDoc(ref, dados));
  }
  await assertFails(setDoc(ref, perfil('novo', { papelAtivo: 'MOTORISTA' })));
});

test('Bloqueia cadastro com autoaprovacao', async () => {
  const db = usuario('novo', 'novo@senacsp.edu.br');
  await assertFails(
    setDoc(doc(db, 'usuarios', 'novo'), perfil('novo', {
      condutorValidado: true,
      papelAtivo: 'MOTORISTA'
    }))
  );
});

test('Bloqueia autoaprovacao posterior', async () => {
  await assertFails(
    updateDoc(doc(passageiro(), 'usuarios', 'passageiro'), {
      condutorValidado: true
    })
  );
});

test('Bloqueia alteracao da validade da CNH', async () => {
  await assertFails(
    updateDoc(doc(motorista(), 'usuarios', 'motorista'), {
      cnhValidadeFimMs: Date.now() + 999999999
    })
  );
});

test('Bloqueia passageiro tentando virar motorista', async () => {
  await assertFails(
    updateDoc(doc(passageiro(), 'usuarios', 'passageiro'), {
      papelAtivo: 'MOTORISTA'
    })
  );
});

test('Protege dados privados do veiculo', async () => {
  await assertFails(
    getDoc(doc(passageiro(), 'solicitacoes_motoristas', 'motorista'))
  );

  await assertSucceeds(
    getDoc(doc(motorista(), 'solicitacoes_motoristas', 'motorista'))
  );
});

test('Permite consultar o proprio pedido de motorista e reserva a criacao ao backend', async () => {
  const db = passageiro();
  const ref = doc(db, 'solicitacoes_motoristas', 'passageiro');
  const consulta = query(collection(motorista(), 'solicitacoes_motoristas'), where(documentId(), '==', 'motorista'));

  const pedido = await assertSucceeds(getDoc(ref));
  assert.equal(pedido.exists(), false);
  await assertFails(getDocs(consulta));
  await assertFails(setDoc(ref, {
    motoristaUid: 'passageiro', placa: 'AAA0A00', modelo: 'Veiculo ficticio', cor: 'Preto',
    status: 'PENDENTE', criadoEm: serverTimestamp()
  }));
});

test('Permite motorista apto publicar carona', async () => {
  await assertSucceeds(
    setDoc(doc(motorista(), 'caronas', 'nova'), carona('nova'))
  );
});

test('Aceita carona sem paradas e com ate tres paradas textuais', async () => {
  const db = motorista();
  const semParadas = carona('semParadas');
  delete semParadas.paradas;
  await assertSucceeds(setDoc(doc(db, 'caronas', semParadas.id), semParadas));
  await assertSucceeds(setDoc(doc(db, 'caronas', 'nulas'), { ...carona('nulas'), paradas: null }));
  await assertSucceeds(setDoc(doc(db, 'caronas', 'tres'), {
    ...carona('tres'), paradas: ['Estação Socorro', 'Senac Santo Amaro', 'X'.repeat(150)]
  }));
});

test('Bloqueia carona com campo obrigatorio ausente ou paradas invalidas', async () => {
  const ref = doc(motorista(), 'caronas', 'nova');
  const obrigatorios = carona('nova');
  delete obrigatorios.paradas;
  for (const campo of Object.keys(obrigatorios)) {
    const dados = { ...obrigatorios };
    delete dados[campo];
    await assertFails(setDoc(ref, dados));
  }
  for (const invalidas of ['Senac', { local: 'Senac' }, ['A', 'B', 'C', 'D'], ['A', 12], [''], ['X'.repeat(151)]]) {
    await assertFails(setDoc(ref, { ...obrigatorios, paradas: invalidas }));
  }
});

test('Exige categoria B confirmada para ativar motorista e publicar, preservando acesso de passageiro', async () => {
  const uid = 'motorista';
  const comoTitular = motorista();
  for (const cnhCategoria of [null, 'AB', 'A', 'ACC', 'C', 'D', 'E', 'AE']) {
    await env.withSecurityRulesDisabled(async context => {
      await updateDoc(doc(context.firestore(), 'usuarios', uid), { cnhCategoria, papelAtivo: 'MOTORISTA' });
    });
    await assertFails(setDoc(doc(comoTitular, 'caronas', 'nova'), carona('nova')));
    await assertSucceeds(updateDoc(doc(comoTitular, 'usuarios', uid), { papelAtivo: 'PASSAGEIRO' }));
    await assertSucceeds(getDoc(doc(comoTitular, 'caronas', 'carona1')));
    await assertFails(updateDoc(doc(comoTitular, 'usuarios', uid), { papelAtivo: 'MOTORISTA' }));
    await assertFails(updateDoc(doc(comoTitular, 'usuarios', uid), { cnhCategoria: 'B' }));
  }
});

test('Bloqueia publicacao com CNH vencida', async () => {
  const db = usuario('vencido', 'vencido@senacsp.edu.br');

  await assertFails(
    setDoc(doc(db, 'caronas', 'nova'), carona('nova', 'vencido'))
  );
});

test('Bloqueia publicacao e ativacao com CNH provisoria ou em revisao', async () => {
  const db = motorista();
  for (const dados of [
    { cnhTipoHabilitacao: 'PPD', cnhRevisaoNecessaria: false },
    { cnhTipoHabilitacao: 'DEFINITIVA', cnhRevisaoNecessaria: true }
  ]) {
    await env.withSecurityRulesDisabled(async context => {
      await updateDoc(doc(context.firestore(), 'usuarios', 'motorista'), { ...dados, papelAtivo: 'MOTORISTA' });
    });
    await assertFails(setDoc(doc(db, 'caronas', 'nova'), carona('nova')));
    await assertSucceeds(updateDoc(doc(db, 'usuarios', 'motorista'), { papelAtivo: 'PASSAGEIRO' }));
    await assertFails(updateDoc(doc(db, 'usuarios', 'motorista'), { papelAtivo: 'MOTORISTA' }));
  }
});

test('Bloqueia passageiro publicando carona', async () => {
  await assertFails(
    setDoc(doc(passageiro(), 'caronas', 'nova'),
      carona('nova', 'passageiro'))
  );
});

test('Bloqueia dados pessoais extras na carona', async () => {
  await assertFails(
    setDoc(doc(motorista(), 'caronas', 'nova'), {
      ...carona('nova'),
      nomeCompleto: 'Nome Ficticio',
      placa: 'AAA0A00'
    })
  );
});

test('Permite a transacao do Android com leitura de pedido ausente e horario do servidor', async () => {
  const db = passageiro();
  const caronaRef = doc(db, 'caronas', 'carona1');
  const pedidoRef = doc(db, 'solicitacoes_caronas', 'carona1_passageiro');
  await assertSucceeds(runTransaction(db, async tx => {
    const viagem = await tx.get(caronaRef);
    const pedido = await tx.get(pedidoRef);
    assert.equal(viagem.exists(), true);
    assert.equal(pedido.exists(), false);
    tx.set(pedidoRef, solicitacao());
  }));
  assert.ok((await getDoc(pedidoRef)).get('criadoEm') instanceof Timestamp);
});

test('Bloqueia novo pedido no Firestore quando o horário de partida já chegou', async () => {
  await env.withSecurityRulesDisabled(async context => {
    await updateDoc(doc(context.firestore(), 'caronas', 'carona1'), {
      dataHoraSaida: Timestamp.fromMillis(Date.now() - 1000)
    });
  });
  const db = passageiro();
  await assertFails(setDoc(doc(db, 'solicitacoes_caronas', 'carona1_passageiro'), solicitacao()));
});

test('Rejeita solicitacao com campo ausente, horario informado pelo cliente ou motorista incorreto', async () => {
  const ref = doc(passageiro(), 'solicitacoes_caronas', 'carona1_passageiro');
  for (const campo of Object.keys(solicitacao())) {
    const dados = solicitacao();
    delete dados[campo];
    await assertFails(setDoc(ref, dados));
  }
  for (const criadoEm of [Timestamp.fromMillis(1), Timestamp.fromMillis(Date.now() + 3600000)]) {
    await assertFails(setDoc(ref, { ...solicitacao(), criadoEm }));
  }
  await assertFails(setDoc(ref, { ...solicitacao(), motoristaUid: 'terceiro' }));
});

test('Preserva leitura por passageiro e motorista e bloqueia consulta ampla ou de terceiros', async () => {
  const db = passageiro();
  const caminho = 'solicitacoes_caronas';
  const id = 'carona1_passageiro';
  await assertFails(getDoc(doc(terceiro(), caminho, id)));
  await assertSucceeds(setDoc(doc(db, caminho, id), solicitacao()));
  await assertSucceeds(getDoc(doc(motorista(), caminho, id)));
  for (const [cliente, campo, uid] of [[db, 'passageiroUid', 'passageiro'], [motorista(), 'motoristaUid', 'motorista']]) {
    const resultado = await assertSucceeds(getDocs(query(collection(cliente, caminho), where(campo, '==', uid))));
    assert.equal(resultado.size, 1);
  }
  await assertFails(getDocs(collection(db, caminho)));
  await assertFails(getDocs(query(collection(terceiro(), caminho), where('passageiroUid', '==', 'passageiro'))));
});

test('Bloqueia solicitacao duplicada', async () => {
  const ref = doc(passageiro(), 'solicitacoes_caronas',
    'carona1_passageiro');

  await assertSucceeds(setDoc(ref, solicitacao()));
  await assertFails(setDoc(ref, solicitacao()));
});

test('Bloqueia autosolicitacao do motorista', async () => {
  await assertFails(
    setDoc(doc(motorista(), 'solicitacoes_caronas',
      'carona1_motorista'), solicitacao('motorista'))
  );
});

test('Bloqueia leitura da solicitacao por terceiro', async () => {
  await assertSucceeds(
    setDoc(doc(passageiro(), 'solicitacoes_caronas',
      'carona1_passageiro'), solicitacao())
  );

  await assertFails(
    getDoc(doc(terceiro(), 'solicitacoes_caronas',
      'carona1_passageiro'))
  );
});

test('Bloqueia decremento isolado de vaga', async () => {
  await assertFails(
    updateDoc(doc(motorista(), 'caronas', 'carona1'), {
      vagasDisponiveis: 0,
      status: 'LOTADA',
      ultimaSolicitacaoAceitaId: 'carona1_passageiro'
    })
  );
});

test('Bloqueia aceite sem decremento de vaga', async () => {
  await assertSucceeds(
    setDoc(doc(passageiro(), 'solicitacoes_caronas',
      'carona1_passageiro'), solicitacao())
  );

  await assertFails(
    updateDoc(doc(motorista(), 'solicitacoes_caronas',
      'carona1_passageiro'), {
      status: 'ACEITA'
    })
  );
});

test('Bloqueia aceite atomico direto pelo Firestore', async () => {
  await assertSucceeds(
    setDoc(doc(passageiro(), 'solicitacoes_caronas',
      'carona1_passageiro'), solicitacao())
  );

  const db = motorista();
  const batch = writeBatch(db);

  batch.update(doc(db, 'caronas', 'carona1'), {
    vagasDisponiveis: 0,
    ultimaSolicitacaoAceitaId: 'carona1_passageiro'
  });

  batch.update(doc(db, 'solicitacoes_caronas',
    'carona1_passageiro'), {
    status: 'ACEITA'
  });

  await assertFails(batch.commit());
});

for (const colecao of [
  'cnh_admin',
  'cnh_eventos',
  'pagamentos',
  'caronas_encerramentos',
  'motoristas_mp',
  'nomes_abreviados',
  'avaliacoes',
  'denuncias',
  'denuncia_limites'
]) {
  test(`Bloqueia leitura e escrita em ${colecao}`, async () => {
    const ref = doc(motorista(), colecao, 'teste');

    await assertFails(getDoc(ref));
    await assertFails(setDoc(ref, { adulterado: true }));
  });
}

test('Bloqueia gravação direta de reembolso e acesso ao histórico de tentativas', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'pagamentos', 'pagamento1'), { status: 'APROVADO' });
    await setDoc(doc(db, 'pagamentos', 'pagamento1', 'tentativas_reembolso', '1'), { resultado: 'INICIADA' });
  });
  const db = passageiro();
  await assertFails(updateDoc(doc(db, 'pagamentos', 'pagamento1'), { reembolso: { status: 'REEMBOLSADO' } }));
  await assertFails(getDoc(doc(db, 'pagamentos', 'pagamento1', 'tentativas_reembolso', '1')));
  await assertFails(setDoc(doc(db, 'pagamentos', 'pagamento1', 'tentativas_reembolso', '2'), { resultado: 'CONFIRMADO' }));
});

async function subirJornada(db, agora, provedor) {
  const verificarToken = async token => {
    const uid = /^token-ficticio-emulador-(motorista|passageiro|terceiro)$/.exec(token)?.[1];
    if (!uid) throw Error('token de teste inválido');
    return { uid, email: uid + '@senacsp.edu.br', email_verified: true };
  };
  const pagamentos = provedor && criarTratadorPagamentos({ firestore: () => db, verificarToken, agora: () => agora, ...provedor });
  const caronas = criarTratadorCaronas({
    firestore: () => db, verificarToken, agoraMs: () => agora.getTime(),
    ...(pagamentos && { programarCheckout: pagamentos.programarCheckout, conferirCheckoutSemCobranca: pagamentos.conferirCheckoutSemCobranca })
  });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (await caronas(req, res, url) || (pagamentos && await pagamentos(req, res, url))) return;
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    pagamentos,
    async api(uid, path, body, esperado = 200) {
      const r = await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', ...(uid && { Authorization: 'Bearer token-ficticio-emulador-' + uid }) },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const resposta = await r.json();
      assert.equal(r.status, esperado, JSON.stringify(resposta));
      return resposta;
    },
    fechar: () => new Promise(resolve => server.close(resolve))
  };
}

async function solicitarEmulador(db, id, valor, uids) {
  await assertSucceeds(setDoc(doc(motorista(), 'caronas', id), {
    ...carona(id), valor, vagasTotais: uids.length, vagasDisponiveis: uids.length
  }));
  for (const uid of uids) {
    await assertSucceeds(setDoc(doc(usuario(uid, `${uid}@senacsp.edu.br`), 'solicitacoes_caronas', `${id}_${uid}`), {
      ...solicitacao(uid), id: `${id}_${uid}`, caronaId: id
    }));
  }
  return db.collection('caronas').doc(id).get();
}

test('Jornada A/E: carona gratuita, avaliações e denúncia privada até o parecer administrativo', async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(?:127\.0\.0\.1|localhost):\d+$/);
  const app = initializeApp({ projectId }, 'hitchhike-denuncias-emulador');
  const db = getFirestore(app);
  const agora = new Date();
  const jornada = await subirJornada(db, agora);
  const { api } = jornada;
  let painel, sqlite, limparProvedor;
  const pastaSqlite = mkdtempSync(join(tmpdir(), 'hitchhike-emulador-'));
  const dbPathAnterior = process.env.DB_PATH;
  try {
    const c = await solicitarEmulador(db, 'gratuita', 0, ['passageiro']);
    agora.setTime(c.data().dataHoraSaida.toMillis() - 15 * 60_000);
    const relato = { denunciadoUid: 'motorista', categoria: 'OUTROS', descricao: 'Relato fictício do emulador.' };
    await api('motorista', 'caronas/gratuita/solicitacoes/passageiro/aceitar', {});
    assert.deepEqual((await api('passageiro', 'caronas/gratuita/situacao')).alvosDenuncia, []);
    await api('passageiro', 'caronas/gratuita/denuncias', relato, 409);
    await api('motorista', 'caronas/gratuita/iniciar', {});
    await api('passageiro', 'caronas/gratuita/denuncias', relato, 409);
    await api('passageiro', 'caronas/gratuita/participacao/confirmar', {});
    await api('motorista', 'caronas/gratuita/concluir', {});
    const avaliacao = { caronaId: 'gratuita', avaliadoUid: 'motorista', nota: 5, comentario: 'Boa viagem' };
    await api('passageiro', 'avaliacoes', avaliacao, 403);
    assert.equal((await api('passageiro', 'caronas/gratuita/situacao')).alvosDenuncia.length, 1);
    await api(null, 'caronas/gratuita/denuncias', relato, 401);
    await api('terceiro', 'caronas/gratuita/denuncias', relato, 403);
    const { id } = await api('passageiro', 'caronas/gratuita/denuncias', relato, 201);
    await api('passageiro', 'caronas/gratuita/denuncias', relato, 409);
    await api('passageiro', 'caronas/gratuita/conclusao/confirmar', {});
    assert.equal((await api('passageiro', 'avaliacoes', avaliacao, 201)).revelada, false);
    assert.deepEqual((await api('terceiro', 'reputacao/motorista/avaliacoes')).avaliacoes, []);
    await api('motorista', 'avaliacoes', { caronaId: 'gratuita', avaliadoUid: 'passageiro', nota: 4 }, 201);
    assert.deepEqual((await api('terceiro', 'reputacao/motorista/avaliacoes')).avaliacoes, [{ nota: 5, comentario: 'Boa viagem' }]);
    const rep = (await api('motorista', 'reputacao/minha'));
    assert.deepEqual([rep.media, rep.quantidade, rep.viagens], [5, 1, 1]);

    // db.js normaliza caminhos; use um arquivo temporário válido também no Windows.
    process.env.DB_PATH = join(pastaSqlite, 'painel.sqlite');
    ({ server: painel } = await import('../server.js'));
    ({ db: sqlite } = await import('../db.js'));
    const { definirProvedorParaTeste } = await import('../firebaseMotoristas.js');
    definirProvedorParaTeste(async () => db);
    limparProvedor = () => definirProvedorParaTeste(null);
    sqlite.prepare('INSERT INTO admins VALUES(1,?,?,?)').run('admin@example.test', 'sal-ficticio',
      scryptSync('senha-ficticia-integracao', 'sal-ficticio', 64).toString('hex'));
    await new Promise(resolve => painel.listen(0, '127.0.0.1', resolve));
    const painelUrl = `http://127.0.0.1:${painel.address().port}/api/`;
    assert.equal((await fetch(painelUrl + 'denuncias-admin/' + id)).status, 401);
    const login = await fetch(painelUrl + 'login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.test', password: 'senha-ficticia-integracao' })
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const relatados = await (await fetch(painelUrl + 'denuncias-admin?status=PENDENTE&categoria=OUTROS&busca=fict', { headers: { cookie } })).json();
    assert.deepEqual(relatados.denuncias.map(d => d.id), [id]);
    const post = await fetch(painelUrl + 'denuncias-admin/' + id, {
      method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'EM_ANALISE', parecer: 'Análise de integração' })
    });
    assert.equal(post.status, 200);
    const detalhe = await (await fetch(painelUrl + 'denuncias-admin/' + id, { headers: { cookie } })).json();
    assert.equal(detalhe.historico[0].responsavel, 'admin@example.test');
    assert.equal(detalhe.historico[0].parecer, 'Análise de integração');
    assert.ok(detalhe.historico[0].analisadaEm);
    assert.equal(detalhe.carona.origem, 'Senac');
    assert.equal(detalhe.status, 'EM_ANALISE');
    const auditoria = await db.collection(`denuncias/${id}/auditoria`).get();
    for (const cliente of [passageiro(), motorista(), env.unauthenticatedContext().firestore()]) {
      await assertFails(getDoc(doc(cliente, 'denuncias', id)));
      await assertFails(getDocs(collection(cliente, 'denuncias')));
      await assertFails(getDoc(doc(cliente, 'denuncias', id, 'auditoria', auditoria.docs[0].id)));
      await assertFails(setDoc(doc(cliente, 'denuncias', id, 'auditoria', 'falso'), { status: 'ARQUIVADA' }));
    }
  } finally {
    if (painel?.listening) await new Promise(resolve => painel.close(resolve));
    limparProvedor?.();
    sqlite?.close();
    if (dbPathAnterior === undefined) delete process.env.DB_PATH;
    else process.env.DB_PATH = dbPathAnterior;
    rmSync(pastaSqlite, { recursive: true, force: true });
    await jornada.fechar();
    await deleteApp(app);
  }
});

test('Bloqueia solicitações em caronas canceladas ou expiradas, mesmo com saída futura', async () => {
  for (const status of ['CANCELADA', 'EXPIRADA']) {
    await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), 'caronas', 'carona1'), { status }));
    await assertFails(setDoc(doc(passageiro(), 'solicitacoes_caronas', 'carona1_passageiro'), solicitacao()));
  }
});

test('Jornadas B/C/D: retomada da demonstração, remoção individual e reembolso idempotente', async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(?:127\.0\.0\.1|localhost):\d+$/);
  const app = initializeApp({ projectId }, 'hitchhike-financeiro-emulador');
  const db = getFirestore(app);
  const agora = new Date();
  const preferencias = new Map();
  const pagamentos = new Map();
  const devolucoes = new Map();
  const chavesReembolso = [];
  const jornada = await subirJornada(db, agora, {
    config: () => ({
      accessToken: 'APP_USR-FICTICIO', urlCheckout: 'init_point', meioDemonstracao: 'SALDO',
      testeVendedores: ['801'], testeCompradores: ['901', '902'], reembolsosAtivos: true,
      compradoresSplit: new Map([['passageiro', '901'], ['terceiro', '902']])
    }),
    fetch: async (endereco, opcoes) => {
      assert.equal(opcoes.headers.Authorization, 'Bearer APP_USR-FICTICIO');
      const url = new URL(endereco);
      const caminho = url.pathname;
      const metodo = opcoes.method;
      const resposta = (dados, status = 200) => ({ ok: status < 400, status, json: async () => dados });
      if (caminho === '/users/me') return resposta({ id: 801, site_id: 'MLB', tags: ['test_user'] });
      if (caminho === '/checkout/preferences' && metodo === 'POST') {
        const corpo = JSON.parse(opcoes.body);
        assert.equal(corpo.marketplace_fee, undefined);
        assert.ok(corpo.payment_methods.excluded_payment_types.some(x => x.id === 'bank_transfer'));
        assert.equal(corpo.items[0].unit_price, 25);
        const id = 'pref-' + preferencias.size;
        const pref = { ...corpo, id, collector_id: 801, marketplace_fee: 0,
          init_point: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=' + id };
        preferencias.set(id, pref);
        return resposta(pref, 201);
      }
      if (caminho.startsWith('/checkout/preferences/')) {
        const pref = preferencias.get(caminho.split('/').at(-1));
        if (metodo === 'PUT') Object.assign(pref, JSON.parse(opcoes.body));
        return resposta(pref);
      }
      if (caminho === '/v1/payments/search') {
        const results = [...pagamentos.values()].filter(p => p.external_reference === url.searchParams.get('external_reference'));
        return resposta({ paging: { total: results.length }, results });
      }
      if (caminho === '/merchant_orders/search') return resposta({ elements: [], total: 0 });
      const [, id, refunds] = /^\/v1\/payments\/(\d+)(\/refunds)?$/.exec(caminho) ?? [];
      if (refunds && metodo === 'POST') {
        chavesReembolso.push(opcoes.headers['X-Idempotency-Key']);
        const r = { id: 500, payment_id: Number(id), amount: 25, status: 'approved' };
        devolucoes.set(id, [r]);
        return resposta(r, 201);
      }
      if (refunds) return resposta(devolucoes.get(id) || []);
      if (id) return resposta(pagamentos.get(id), pagamentos.has(id) ? 200 : 404);
      return resposta(null, 500);
    }
  });
  const { api } = jornada;
  const confirmar = (pref, id) => pagamentos.set(id, { id, external_reference: pref.pagamentoId,
    status: 'approved', live_mode: true, collector_id: 801, payer: { id: 901 },
    payment_method_id: 'account_money', currency_id: 'BRL', transaction_amount: 25 });
  try {
    const c = await solicitarEmulador(db, 'paga', 20, ['passageiro', 'terceiro']);
    agora.setTime(c.data().dataHoraSaida.toMillis() - 15 * 60_000);
    for (const uid of ['passageiro', 'terceiro']) await api('motorista', `caronas/paga/solicitacoes/${uid}/aceitar`, {});
    const pref = await api('passageiro', 'pagamentos/preferencia', { caronaId: 'paga' }, 201);
    assert.equal(pref.modoCheckout, 'TESTE_SEM_SPLIT');
    assert.equal((await api('passageiro', `pagamentos/${pref.pagamentoId}/status`)).status, 'PREFERENCIA_CRIADA');
    assert.deepEqual(await api('passageiro', 'pagamentos/preferencia', { caronaId: 'paga' }), pref);
    assert.equal(preferencias.size, 1);
    await api('terceiro', `pagamentos/${pref.pagamentoId}/status`, undefined, 404);
    await api('motorista', 'caronas/paga/iniciar', {}, 409);
    confirmar(pref, '401');
    assert.equal((await api('passageiro', `pagamentos/${pref.pagamentoId}/status`)).status, 'APROVADO');
    assert.deepEqual((await api('motorista', 'caronas/paga/situacao')).reservasFinanceiras.map(r => r.status), ['APROVADO', 'AGUARDANDO']);
    await api('motorista', 'caronas/paga/iniciar', {}, 409);
    await api('motorista', 'caronas/paga/solicitacoes/passageiro/remover-nao-paga', {}, 409);
    const naoPaga = await api('terceiro', 'pagamentos/preferencia', { caronaId: 'paga' }, 201);
    await api('motorista', 'caronas/paga/solicitacoes/terceiro/remover-nao-paga', {}, 409);
    assert.equal((await db.collection('solicitacoes_caronas').doc('paga_terceiro').get()).data().status, 'ACEITA');
    agora.setTime(agora.getTime() + 61_000);
    assert.equal((await api('motorista', 'caronas/paga/solicitacoes/terceiro/remover-nao-paga', {})).vagasDisponiveis, 1);
    assert.equal((await api('terceiro', `pagamentos/${naoPaga.pagamentoId}/status`)).status, 'PREFERENCIA_EXPIRADA');
    assert.equal((await api('motorista', 'caronas/paga/iniciar', {})).status, 'EM_ANDAMENTO');
    await api('motorista', 'caronas/paga/concluir', {});
    assert.equal((await api('motorista', 'caronas/paga/situacao')).alvosDenuncia[0].uid, 'passageiro');
    await api('terceiro', 'caronas/paga/denuncias', { denunciadoUid: 'motorista', categoria: 'OUTROS', descricao: 'Reserva removida' }, 403);

    const cancelada = await solicitarEmulador(db, 'cancelada', 20, ['passageiro']);
    agora.setTime(cancelada.data().dataHoraSaida.toMillis() - 15 * 60_000);
    await api('motorista', 'caronas/cancelada/solicitacoes/passageiro/aceitar', {});
    const prefCancelada = await api('passageiro', 'pagamentos/preferencia', { caronaId: 'cancelada' }, 201);
    confirmar(prefCancelada, '402');
    await api('passageiro', `pagamentos/${prefCancelada.pagamentoId}/status`);
    await api('motorista', 'caronas/cancelada/cancelar', { motivo: 'Cancelamento fictício para conferência' });
    await Promise.all([jornada.pagamentos.varrerReembolsos(), jornada.pagamentos.varrerReembolsos()]);
    const devolvido = await api('passageiro', `pagamentos/${prefCancelada.pagamentoId}/status`);
    assert.equal(devolvido.status, 'APROVADO');
    assert.equal(devolvido.reembolso.status, 'REEMBOLSADO');
    assert.equal(devolvido.reembolso.valorDevolvidoCentavos, 2500);
    assert.equal(chavesReembolso.length, 1);
    assert.ok(chavesReembolso[0]);
    await api('passageiro', 'pagamentos/preferencia', { caronaId: 'cancelada' }, 409);
  } finally {
    await jornada.fechar();
    await deleteApp(app);
  }
});

test('Backend expira carona e confirma reembolso usando a fila transacional do emulador', async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(?:127\.0\.0\.1|localhost):\d+$/);
  const app = initializeApp({ projectId }, 'hitchhike-reembolso-emulador');
  const db = getFirestore(app);
  const agora = new Date();
  const p = db.collection('pagamentos').doc('pagamentoTeste');
  try {
    await db.collection('caronas').doc('carona1').update({ dataHoraSaida: new Date(agora.getTime() - 16 * 60_000) });
    await p.set({
      caronaId: 'carona1', status: 'APROVADO', ambiente: 'TESTE', split: false,
      mpPaymentId: '304', totalCentavos: 3750, passageiroUid: 'passageiro'
    });
    const servico = criarServicoCaronas({ firestore: () => db, agoraMs: () => agora.getTime() });
    assert.deepEqual(await servico.varrerExpiradas(), { expiradas: 1 });
    const mp = { id: 304, external_reference: p.id, status: 'approved', live_mode: true,
      payer: { id: 901 }, collector_id: 801, currency_id: 'BRL', transaction_amount: 37.5 };
    const refund = { id: 305, payment_id: 304, amount: 37.5, status: 'approved' };
    const respostas = [mp, { id: 801 }, [], refund, [refund]];
    const metodos = [];
    const tratador = criarTratadorPagamentos({
      firestore: () => db, agora: () => agora,
      config: () => ({ reembolsosAtivos: true, accessToken: 'TEST-FICTICIO', testeCompradores: ['901'], testeVendedores: ['801'] }),
      fetch: async (_url, opcoes) => {
        metodos.push(opcoes.method);
        const dados = respostas.shift();
        return { ok: true, status: 200, json: async () => dados };
      }
    });
    await tratador.varrerReembolsos();
    const registro = (await p.get()).data();
    assert.deepEqual(metodos, ['GET', 'GET', 'GET', 'POST', 'GET']);
    assert.equal(registro.status, 'APROVADO');
    assert.equal(registro.reembolso.status, 'REEMBOLSADO');
    assert.equal(registro.reembolso.valorDevolvidoCentavos, 3750);
    assert.equal((await p.collection('tentativas_reembolso').doc('1').get()).data().resultado, 'CONFIRMADO_NA_API');
    await assertFails(getDoc(doc(passageiro(), 'pagamentos', p.id)));
  } finally { await deleteApp(app); }
});


test('Bloqueia campos extras no cadastro', async () => {
  const db = usuario('novo', 'novo@senacsp.edu.br');
  await assertFails(
    setDoc(doc(db, 'usuarios', 'novo'), perfil('novo', {
      administrador: true
    }))
  );
});

test('Bloqueia alteracao direta do nome', async () => {
  await assertFails(
    updateDoc(doc(passageiro(), 'usuarios', 'passageiro'), {
      nome: 'Outra Identidade'
    })
  );
});

test('Bloqueia inclusao de campo administrativo', async () => {
  await assertFails(
    updateDoc(doc(passageiro(), 'usuarios', 'passageiro'), {
      administrador: true
    })
  );
});

test('Permite motorista apto mudar para passageiro', async () => {
  await assertSucceeds(
    updateDoc(doc(motorista(), 'usuarios', 'motorista'), {
      papelAtivo: 'PASSAGEIRO'
    })
  );
  await assertSucceeds(
    updateDoc(doc(motorista(), 'usuarios', 'motorista'), { papelAtivo: 'MOTORISTA' })
  );
});

test('Bloqueia usuario sem perfil consultando caronas', async () => {
  const db = usuario('semperfil', 'semperfil@senacsp.edu.br');
  await assertFails(getDoc(doc(db, 'caronas', 'carona1')));
});

test('Bloqueia operacoes de usuario inativo', async () => {
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(
      doc(context.firestore(), 'usuarios', 'inativo'),
      perfil('inativo', { status: 'INATIVO' })
    );
  });

  const db = usuario('inativo', 'inativo@senacsp.edu.br');

  await assertFails(getDoc(doc(db, 'caronas', 'carona1')));

  await assertFails(
    setDoc(doc(db, 'solicitacoes_caronas',
      'carona1_inativo'), solicitacao('inativo'))
  );

  await assertFails(
    updateDoc(doc(db, 'usuarios', 'inativo'), {
      papelAtivo: 'PASSAGEIRO'
    })
  );
});

test('Bloqueia recusa direta pelo Firestore', async () => {
  await assertSucceeds(
    setDoc(doc(passageiro(), 'solicitacoes_caronas',
      'carona1_passageiro'), solicitacao())
  );

  await assertFails(
    updateDoc(doc(motorista(), 'solicitacoes_caronas',
      'carona1_passageiro'), {
      status: 'RECUSADA'
    })
  );
});
