import { createHash } from 'node:crypto';
import { FieldPath } from 'firebase-admin/firestore';
import { iso, millis } from './caronasCiclo.js';

export const CATEGORIAS_DENUNCIA = {
  COMPORTAMENTO: 'Comportamento inadequado',
  ASSEDIO: 'Assédio ou discriminação',
  DIRECAO: 'Direção perigosa',
  AUSENCIA: 'Não comparecimento',
  VEICULO: 'Divergência nos dados do veículo',
  PAGAMENTO: 'Problemas com pagamento',
  FRAUDE: 'Suspeita de fraude',
  OUTROS: 'Outros',
  VEICULO_DIFERENTE: 'Veículo diferente do cadastrado',
  MOTORISTA_DIFERENTE: 'Motorista diferente do cadastrado',
  COBRANCA_INDEVIDA: 'Cobrança indevida',
  ASSEDIO_DESRESPEITO: 'Assédio ou desrespeito',
  ATRASO: 'Atraso excessivo',
  DANOS_SUJEIRA: 'Danos ou sujeira no veículo',
  REGRAS_CARONA: 'Desrespeito às regras da carona'
};
const ESTADOS = ['PENDENTE', 'EM_ANALISE', 'RESOLVIDA', 'ARQUIVADA'];
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const DIA_MS = 86_400_000;
const LIMITE_DIARIO = 5;

function erro(status, codigo, message) {
  throw Object.assign(new Error(message), { status, codigo });
}

export function textoPrivado(valor, limite, { obrigatorio = false, codigo = 'TEXTO_INVALIDO' } = {}) {
  if (valor == null && !obrigatorio) return '';
  if (typeof valor !== 'string') erro(400, codigo, 'Informe um texto válido.');
  const texto = valor.normalize('NFC').replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, '').trim();
  if ((obrigatorio && !texto) || [...texto].length > limite) {
    erro(400, codigo, `Informe um texto válido de até ${limite} caracteres.`);
  }
  return texto;
}

export function reservaElegivelParaDenuncia(p, caronaId, carona) {
  return carona?.status === 'CONCLUIDA' && p?.caronaId === caronaId &&
    p.motoristaUid === carona.motoristaUid && p.status === 'ACEITA';
}

export function criarServicoDenuncias({ banco, agoraMs = Date.now }) {
  const col = () => banco().collection('denuncias');
  const validarId = id => {
    if (typeof id !== 'string' || !ID.test(id)) erro(400, 'ID_INVALIDO', 'Identificador inválido.');
  };

  async function registrar(uid, caronaId, corpo) {
    const alvo = corpo?.denunciadoUid;
    const categoria = corpo?.categoria;
    validarId(caronaId);
    validarId(alvo);
    if (uid === alvo) erro(400, 'AUTODENUNCIA', 'Você não pode denunciar a si mesmo.');
    if (typeof categoria !== 'string' || !Object.hasOwn(CATEGORIAS_DENUNCIA, categoria)) {
      erro(400, 'CATEGORIA_INVALIDA', 'Selecione uma categoria.');
    }
    const descricao = textoPrivado(corpo?.descricao, 2000, { obrigatorio: true });
    const db = banco();
    const id = createHash('sha256').update(JSON.stringify([caronaId, uid, alvo])).digest('hex');
    const ref = col().doc(id);
    const limite = db.collection('denuncia_limites').doc(uid);
    await db.runTransaction(async tx => {
      const carona = (await tx.get(db.collection('caronas').doc(caronaId))).data();
      if (!carona) erro(404, 'CARONA_INEXISTENTE', 'Carona não encontrada.');
      if (carona.status !== 'CONCLUIDA') erro(409, 'CARONA_NAO_CONCLUIDA', 'A denúncia fica disponível após a conclusão da carona.');
      const motorista = carona.motoristaUid;
      const passageiro = uid === motorista ? alvo : uid;
      const pedido = (await tx.get(db.collection('solicitacoes_caronas').doc(`${caronaId}_${passageiro}`))).data();
      if ((uid !== motorista && alvo !== motorista) || pedido?.passageiroUid !== passageiro
        || !reservaElegivelParaDenuncia(pedido, caronaId, carona)) {
        erro(403, 'SEM_VINCULO', 'Somente motorista e passageiro com reserva aceita podem enviar esta denúncia.');
      }
      if ((await tx.get(ref)).exists) erro(409, 'DENUNCIA_DUPLICADA', 'Você já denunciou esta pessoa nesta carona.');
      const agora = agoraMs();
      const recentes = ((await tx.get(limite)).data()?.recentes ?? []).filter(time => time > agora - DIA_MS);
      if (recentes.length >= LIMITE_DIARIO) erro(429, 'LIMITE_DENUNCIAS', 'Limite diário de denúncias atingido.');
      tx.set(limite, { recentes: [...recentes, agora] });
      tx.set(ref, { id, caronaId, denuncianteUid: uid, denunciadoUid: alvo, categoria, descricao,
        status: 'PENDENTE', criadoEm: new Date(agora) });
    });
    return { id, status: 'PENDENTE' };
  }

  async function listar({ status, categoria, busca, cursor }) {
    if (status && !ESTADOS.includes(status)) erro(400, 'STATUS_INVALIDO', 'Status inválido.');
    if (categoria && !Object.hasOwn(CATEGORIAS_DENUNCIA, categoria)) erro(400, 'CATEGORIA_INVALIDA', 'Categoria inválida.');
    if (cursor) validarId(cursor);
    const termo = textoPrivado(busca, 150).toLocaleLowerCase('pt-BR');
    const denuncias = [];
    let proximo = cursor || null;
    // Limita leituras de uma busca e conserva o cursor até mesmo quando a página não contém ocorrências.
    for (let pagina = 0; pagina < 5; pagina++) {
      let consulta = col().orderBy(FieldPath.documentId()).limit(100);
      if (proximo) consulta = consulta.startAfter(proximo);
      const { docs } = await consulta.get();
      proximo = null;
      for (const doc of docs) {
        const p = doc.data();
        if (status && p.status !== status || categoria && p.categoria !== categoria) continue;
        if (termo && ![p.id, p.caronaId, p.descricao, p.denuncianteUid, p.denunciadoUid]
          .some(v => String(v).toLocaleLowerCase('pt-BR').includes(termo))) continue;
        denuncias.push({ id: p.id, caronaId: p.caronaId, categoria: p.categoria, status: p.status, criadoEm: iso(p.criadoEm) });
        if (denuncias.length === 100) {
          if (docs.length === 100 || doc !== docs.at(-1)) proximo = doc.id;
          break;
        }
      }
      if (denuncias.length === 100 || docs.length < 100) break;
      proximo = docs.at(-1).id;
    }
    denuncias.sort((a, b) => (b.criadoEm ?? '').localeCompare(a.criadoEm ?? ''));
    return { denuncias, categorias: CATEGORIAS_DENUNCIA, estados: ESTADOS, cursor: proximo };
  }

  async function detalhe(id) {
    validarId(id);
    const p = (await col().doc(id).get()).data();
    if (!p) erro(404, 'DENUNCIA_INEXISTENTE', 'Denúncia não encontrada.');
    const [carona, historico, denunciante, denunciado] = await Promise.all([
      banco().collection('caronas').doc(p.caronaId).get(),
      banco().collection(`denuncias/${id}/auditoria`).orderBy('analisadaEm', 'desc').limit(100).get(),
      banco().collection('usuarios').doc(p.denuncianteUid).get(),
      banco().collection('usuarios').doc(p.denunciadoUid).get()
    ]);
    const c = carona.data();
    return {
      ...p, criadoEm: iso(p.criadoEm), analisadaEm: iso(p.analisadaEm),
      denuncianteNome: denunciante.data()?.nome ?? null, denunciadoNome: denunciado.data()?.nome ?? null,
      carona: c ? { origem: c.origem ?? null, destino: c.destino ?? null, saida: iso(c.dataHoraSaida), status: c.status } : null,
      historico: historico.docs.map(doc => ({ ...doc.data(), analisadaEm: iso(doc.data().analisadaEm) }))
    };
  }

  async function analisar(id, corpo, autor) {
    validarId(id);
    const status = corpo?.status;
    if (!ESTADOS.includes(status)) erro(400, 'STATUS_INVALIDO', 'Status inválido.');
    const parecer = textoPrivado(corpo?.parecer, 2000, { obrigatorio: true });
    const db = banco();
    const ref = col().doc(id);
    const evento = db.collection(`denuncias/${id}/auditoria`).doc();
    return db.runTransaction(async tx => {
      const anterior = (await tx.get(ref)).data();
      if (!anterior) erro(404, 'DENUNCIA_INEXISTENTE', 'Denúncia não encontrada.');
      const campos = { status, parecer, responsavel: autor, analisadaEm: new Date(agoraMs()) };
      tx.update(ref, campos);
      tx.set(evento, { ...campos, anterior: anterior.status });
      return { status };
    });
  }

  return { registrar, listar, detalhe, analisar };
}
