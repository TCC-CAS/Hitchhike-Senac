import { FieldPath } from 'firebase-admin/firestore';
import { banco } from './firebaseMotoristas.js';
import { avaliarCnh, avaliarRegistroCnh, CATEGORIA_CARONA, conferenciaVinculada, fimDoDiaSP, normalizarTipoHabilitacao, preAnaliseVinculada, situacaoIdentidadeCnh, validarConferencia } from './cnh.js';
import { normalizarStatusSolicitacao, servicoDocumentos } from './cnhDocumentos.js';
const erro=(msg,status=400)=>Object.assign(Error(msg),{status});
export async function salvarConferencia(uid,b,admin){
 const dados=validarConferencia(b),db=await banco();if(!db)throw erro('Firebase indisponível.',503);
 return db.runTransaction(async tx=>{
  const pedido=db.collection('solicitacoes_motoristas').doc(uid),usuario=db.collection('usuarios').doc(uid),ref=db.collection('cnh_admin').doc(uid);
  const [p,u,c]=await Promise.all([tx.get(pedido),tx.get(usuario),tx.get(ref)]);
  if(!p.exists||!u.exists)throw erro('Cadastro ou solicitação não encontrado.',404);
  if(p.data().motoristaUid&&p.data().motoristaUid!==uid)throw erro('UID divergente.',409);
  if(!['PENDENTE','APROVADA'].includes(normalizarStatusSolicitacao(p.data().status)))throw erro('Solicitação encerrada.',409);
  // Toda nova conferência exige decisão explícita posterior. Nunca concede acesso.
  const usuarioDados=u.data()||{};
  const registroAtual=c.exists?c.data()||{}:{};
  // Se o motorista enviou PDF pelo app, a conferência vale somente para a versão exata analisada (hash + versão).
  const documento=registroAtual.documento;let vinculo={};
  if(documento){
   if(b.pdfSha256!==documento.sha256||b.pdfVersao!==documento.versao)throw erro('O motorista enviou o PDF novamente. Reabra a conferência e analise o documento atual.',409);
   if(documento.arquivoPresente!==true)throw erro('O PDF foi excluído. Peça ao motorista que reenvie o documento antes de conferir.',409);
   vinculo={pdfSha256:documento.sha256,pdfVersao:documento.versao,documento};
   if(preAnaliseVinculada(registroAtual))vinculo.preAnalise=registroAtual.preAnalise;
  }
  const nomeCadastrado=typeof usuarioDados.nome==='string'?usuarioDados.nome.trim():'';
  const novoRegistro={...dados,...vinculo,nomeCadastrado,conferidoPor:admin,conferidoEm:new Date().toISOString(),bloqueioAplicado:false};
  const identidade=situacaoIdentidadeCnh(novoRegistro,nomeCadastrado);
  if(identidade&&dados.documentoConferido&&!dados.divergenciaIdentidadeConfirmada){
   const alerta=identidade==='abreviado'?'Possível nome abreviado.':'Divergência de identidade entre o documento e o nome cadastrado.';
   throw erro(`${alerta} Confirme manualmente a identidade do titular ou salve sem confirmar o documento para manter a revisão pendente.`,409);
  }
  const avaliacao=avaliarRegistroCnh(novoRegistro,undefined,nomeCadastrado);
  tx.set(ref,novoRegistro);
  tx.update(usuario,{condutorValidado:false,...(usuarioDados.papelAtivo==='MOTORISTA'?{papelAtivo:'PASSAGEIRO'}:{}),cnhValidade:dados.validade,cnhValidadeFimMs:fimDoDiaSP(dados.validade),cnhTipoHabilitacao:dados.tipoHabilitacao,cnhCategoria:dados.documentoConferido?dados.categoria:null,cnhRevisaoNecessaria:!avaliacao.apta});
  const anterior=registroAtual.observacao;
  tx.set(db.collection('cnh_eventos').doc(),{
   uid,acao:'conferencia registrada',administrador:admin,criadoEm:novoRegistro.conferidoEm,
   parecer:dados.observacao,pdfVersao:novoRegistro.pdfVersao??null,identidadeConfirmada:dados.divergenciaIdentidadeConfirmada,
   ...(anterior&&anterior!==dados.observacao?{parecerAnterior:{texto:anterior,administrador:registroAtual.conferidoPor??null,criadoEm:registroAtual.conferidoEm??null,pdfVersao:registroAtual.pdfVersao??null}}:{})
  });
  return {ok:true,...avaliacao};
 });
}
export async function listarCnh(){
 const db=await banco();if(!db)return {disponivel:false,itens:[],limitado:false};
 const docs=(await db.collection('cnh_admin').orderBy(FieldPath.documentId()).limit(101).get()).docs;
 const exibidos=docs.slice(0,100);
 const perfis=exibidos.length?await db.getAll(...exibidos.map(d=>db.collection('usuarios').doc(d.id))):[];
 const usuarios=new Map(perfis.map(p=>[p.id,p.data()]));
 const itens=exibidos.map(d=>{
  const c=d.data(),usuario=usuarios.get(d.id);
  const preAnalise=preAnaliseVinculada(c)?c.preAnalise:null;
  const nomeCadastrado=usuario?.nome||c.nomeCadastrado||preAnalise?.nomeCadastrado||'';
  const avaliacao=avaliarRegistroCnh(c,undefined,nomeCadastrado);
  const aprovacaoVinculada=Boolean(c.aprovadoEm)&&conferenciaVinculada(c)
    && (!c.documento||(c.decisaoPdfSha256===c.documento.sha256&&c.decisaoPdfVersao===c.documento.versao));
  const aprovacaoVigente=avaliacao.apta&&aprovacaoVinculada&&usuario?.status==='ATIVO'&&usuario.condutorValidado===true
    &&usuario.cnhTipoHabilitacao==='DEFINITIVA'&&usuario.cnhCategoria===CATEGORIA_CARONA&&usuario.cnhRevisaoNecessaria!==true;
  return {
   uid:d.id,nome:c.nome,nomeCadastrado,categoria:c.categoria,validade:c.validade,
   tipoHabilitacao:normalizarTipoHabilitacao(c.tipoHabilitacao),documentoConferido:c.documentoConferido===true,
   qrConferidoVio:c.qrConferidoVio===true,
   identidadeStatus:situacaoIdentidadeCnh(c,nomeCadastrado),
   divergenciaIdentidadeConfirmada:conferenciaVinculada(c)&&c.divergenciaIdentidadeConfirmada===true&&!avaliacao.divergenciaIdentidade,
   observacao:conferenciaVinculada(c)?c.observacao:null,
   ...avaliacao,aprovacaoVigente,
   regularizarCategoria:avaliacao.apta&&usuario?.condutorValidado===true&&usuario.cnhCategoria!==CATEGORIA_CARONA,
   documentoRecebido:Boolean(c.documento),arquivoPresente:c.documento?.arquivoPresente===true,
   documentoRecebidoEm:c.documento?.recebidoEm||null,pdfSha256:c.documento?.sha256||null,pdfVersao:c.documento?.versao??null,
   conferenciaDesatualizada:Boolean(c.documento)&&!conferenciaVinculada(c),preAnalise
  };
 });
 return {disponivel:true,limitado:docs.length>100,itens};
}
// Percorre todas as páginas. Cada documento é relido na transação para não bloquear uma renovação concorrente.
export async function processarVencimentos(){
 const db=await banco();if(!db)return {disponivel:false,bloqueados:0};
 let cursor=null,bloqueados=0;
 while(true){let q=db.collection('cnh_admin').orderBy(FieldPath.documentId()).limit(100);if(cursor)q=q.startAfter(cursor);const docs=(await q.get()).docs;if(!docs.length)break;
  for(const doc of docs){if(avaliarCnh(doc.data()).situacao!=='vencida'||doc.data().bloqueioAplicado===true)continue;
   const alterado=await db.runTransaction(async tx=>{
    const ref=db.collection('cnh_admin').doc(doc.id),user=db.collection('usuarios').doc(doc.id);
    const [c,u]=await Promise.all([tx.get(ref),tx.get(user)]);
    if(!c.exists||!u.exists||avaliarCnh(c.data()).situacao!=='vencida'||c.data().bloqueioAplicado===true)return false;
    tx.update(user,{condutorValidado:false,cnhRevisaoNecessaria:true,...(u.data().papelAtivo==='MOTORISTA'?{papelAtivo:'PASSAGEIRO'}:{})});
    tx.update(ref,{bloqueioAplicado:true});
    tx.set(db.collection('cnh_eventos').doc(),{uid:doc.id,acao:'acesso de motorista retirado por vencimento',criadoEm:new Date().toISOString(),administrador:'sistema'});
    return true;
   });if(alterado)bloqueados++;
  }if(docs.length<100)break;cursor=docs.at(-1);
 }return {disponivel:true,bloqueados};
}
export function iniciarControleCnh(){let executando=false;const executar=async()=>{if(executando)return;executando=true;try{await processarVencimentos();}catch{console.error('Controle de CNH não concluído; nova tentativa em uma hora.');}try{await servicoDocumentos.reconciliar();}catch{console.error('Reconciliação dos documentos de CNH não concluída; nova tentativa em uma hora.');}finally{executando=false;}};void executar();const timer=setInterval(executar,3600000);timer.unref();return timer;}
