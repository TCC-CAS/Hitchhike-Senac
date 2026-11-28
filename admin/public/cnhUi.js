// O PDF recebido do motorista fica armazenado de forma privada e criptografada no servidor.
// O OCR é executado automaticamente após o recebimento, gerando checklist e recomendação de pré-análise
// vinculados à versão atual do PDF, sem jamais aprovar automaticamente.
const ROTULOS_RECOMENDACAO = {
 pre_analise_favoravel: { texto: 'Pré-análise favorável', classe: 'ativo' },
 inconsistencias_encontradas: { texto: 'Inconsistências encontradas', classe: 'suspenso' },
 revisao_necessaria: { texto: 'Revisão necessária', classe: 'pendente' }
};
const ROTULOS_IDENTIDADE = { abreviado: 'Possível nome abreviado', divergente: 'Divergência de identidade' };
function cnhDoMotorista(uid){return (state.cnh?.itens||[]).find(x=>x.uid===uid);}
function podeAprovarCnh(c){return c?.apta===true&&!c.aprovacaoVigente;}
function etiquetaPreAnalise(pre){
 if(!pre)return '';
 if(pre.status==='em_andamento')return '<span class="badge em_analise">OCR automático em andamento</span>';
 if(pre.status==='falha')return '<span class="badge pendente">OCR inconclusivo (revisar)</span>';
 const info=ROTULOS_RECOMENDACAO[pre.recomendacao]||ROTULOS_RECOMENDACAO.revisao_necessaria;
 return `<span class="badge ${info.classe}">${esc(info.texto)}</span>`;
}
function etiquetaSituacaoCnh(c){
 if(c.apta)return '<span class="badge ativo">Conferência concluída</span>';
 const identidade=ROTULOS_IDENTIDADE[c.identidadeStatus];
 if(identidade&&!c.divergenciaIdentidadeConfirmada){
  return `<span class="badge ${c.identidadeStatus==='abreviado'?'pendente':'suspenso'}">${esc(identidade)}</span>`;
 }
 return etiquetaPreAnalise(c.preAnalise);
}
function situacaoDocumental(c){
 if(c.situacao==='vencida')return 'CNH vencida';
 if(c.conferenciaDesatualizada)return 'Aguardando conferência do PDF recebido';
 if(c.aprovacaoVigente)return c.situacao==='vence_em_breve'?'Motorista aprovado · CNH vence em até 30 dias':'Motorista aprovado · CNH vigente';
 if(c.regularizarCategoria)return 'Categoria B conferida · Aguarda registro da aprovação no perfil';
 if(c.apta)return 'Aguardando decisão de aprovação';
 if(c.tipoHabilitacao==='PPD')return 'PPD / Provisória (não elegível)';
 if(c.tipoHabilitacao!=='DEFINITIVA')return 'Tipo de habilitação não confirmado';
 if(!c.documentoConferido||!c.categoria)return 'Categoria ainda não confirmada';
 if(c.categoria!=='B')return 'Categoria incompatível · somente B é aceita';
 return 'Revisão necessária';
}
function indicadorCnh(uid){
 const c=cnhDoMotorista(uid);
 return c?`<span class="sub">${etiquetaSituacaoCnh(c)} ${esc(situacaoDocumental(c))}</span>`:'';
}
function painelCnh(){
 const lista=state.cnh?.itens||[];
 const documento=c=>c.documentoRecebido?`<span class="sub">${c.arquivoPresente?'Documento v'+esc(c.pdfVersao)+' recebido em '+date(String(c.documentoRecebidoEm||'').slice(0,10)):'PDF excluído (reenvio necessário)'}</span>`:'';
 const categoria=c=>!c.conferenciaDesatualizada&&c.documentoConferido&&c.categoria?esc(c.categoria):c.preAnalise?.sugestoes?.categoria?`${esc(c.preAnalise.sugestoes.categoria)}<span class="sub">Sugestão do OCR</span>`:'—';
 return `<section class="panel cnh-panel"><div class="panel-head"><div><h2>CNH · conferência e vencimentos</h2><p>Para aprovar, confirme a CNH definitiva vigente de categoria B e confira o QR no Vio.</p></div></div><p class="note cnh-note">Sem consulta ao Detran: esta conferência não verifica suspensão ou cassação. A presença de QR Code e a pré-análise favorável nunca aprovam automaticamente. O controle de vencimento roda a cada hora enquanto o servidor está ligado.</p>${state.cnh?.disponivel?table(['Motorista','Categoria','Validade','Situação documental','Ações'],lista.map(c=>`<tr><td>${esc(c.nome||c.preAnalise?.sugestoes?.nome||'—')}<span class="sub">${esc(c.uid)}</span></td><td>${categoria(c)}</td><td>${(c.validade||c.preAnalise?.sugestoes?.validade)?date(c.validade||c.preAnalise.sugestoes.validade):'—'}${c.dias!==null&&c.dias!==undefined?`<span class="sub">${c.dias<0?'Vencida há '+Math.abs(c.dias):'Faltam '+c.dias} dias</span>`:''}</td><td>${etiquetaSituacaoCnh(c)}<div>${esc(situacaoDocumental(c))}</div>${documento(c)}</td><td><button class="secondary" data-cnh="${esc(c.uid)}">Revisar / renovar</button>${podeAprovarCnh(c)?`<button class="primary" data-uid="${esc(c.uid)}" data-decisao="aprovar">${c.regularizarCategoria?'Registrar categoria B e aprovar':'Aprovar após conferência'}</button>`:''}</td></tr>`)):'<p class="note cnh-note">Consulta de CNH indisponível. Configure o Firebase e as permissões da coleção administrativa.</p>'}${state.cnh?.limitado?'<p class="note">Exibindo as primeiras 100 conferências.</p>':''}</section>`;
}
function renderChecklistPreAnalise(pre){
 if(!pre)return '<div class="cnh-preanalise"><p class="note">Nenhuma pré-análise automática disponível para este registro.</p></div>';
 if(pre.status==='em_andamento')return '<div class="cnh-preanalise"><span class="badge em_analise">Pré-análise automática em andamento</span><p class="note">O servidor está executando o OCR automático do PDF recebido. Clique em "Executar OCR novamente" para atualizar.</p></div>';
 const rec=ROTULOS_RECOMENDACAO[pre.recomendacao]||ROTULOS_RECOMENDACAO.revisao_necessaria;
 const icone=st=>st==='ok'?'✓':st==='erro'?'✕':'!';
 const classeItem=st=>st==='ok'?'cnh-item-ok':st==='erro'?'cnh-item-erro':'cnh-item-pendente';
 const itens=(pre.checklist||[]).map(i=>`<li class="${classeItem(i.status)}"><span class="cnh-icone">${icone(i.status)}</span><div><strong>${esc(i.titulo)}</strong><span class="sub">${esc(i.detalhe)}</span></div></li>`).join('');
 return `<div class="cnh-preanalise"><div class="cnh-preanalise-topo"><div><strong>Recomendação automática:</strong> <span class="badge ${rec.classe}">${esc(rec.texto)}</span></div>${Number.isFinite(pre.confianca)?`<span class="sub">Confiança OCR: ${Math.round(pre.confianca)}% · PDF v${esc(pre.pdfVersao)}</span>`:''}</div><p class="note">${esc(pre.resumo)}</p>${itens?`<ul class="cnh-checklist">${itens}</ul>`:''}</div>`;
}
async function abrirCnh(uid){
 const { compararNomesIdentidade }=await import('/cnhIdentidade.js');
 const c=cnhDoMotorista(uid)||{};
 const sol=(state.firebase?.solicitacoes||[]).find(x=>x.uid===uid)||{};
 const usr=(state.usuariosFirebase?.usuarios||[]).find(x=>x.uid===uid)||{};
 const nomeCadastrado=c.nomeCadastrado||sol.nome||usr.nome||c.preAnalise?.nomeCadastrado||'';
 const recebido=c.documentoRecebido===true,presente=recebido&&c.arquivoPresente===true;
 const usarSugestoes=recebido&&c.conferenciaDesatualizada&&c.preAnalise?.status==='concluida';
 const nomeInicial=usarSugestoes?(c.preAnalise.sugestoes?.nome||c.nome||''):(c.nome||c.preAnalise?.sugestoes?.nome||'');
 const catInicial=c.conferenciaDesatualizada?'':c.categoria||'';
 const tipoInicial=usarSugestoes?(c.preAnalise.sugestoes?.tipoHabilitacao==='PPD'?'PPD':'NAO_IDENTIFICADA'):(c.tipoHabilitacao==='DEFINITIVA'||c.tipoHabilitacao==='PPD'?c.tipoHabilitacao:(c.preAnalise?.sugestoes?.tipoHabilitacao==='PPD'?'PPD':'NAO_IDENTIFICADA'));
 const valInicial=usarSugestoes?(c.preAnalise.sugestoes?.validade||c.validade||''):(c.validade||c.preAnalise?.sugestoes?.validade||'');

 const blocoDoc=recebido?`<div class="cnh-doc"><p class="note"><strong>Documento recebido do motorista</strong> (versão ${esc(c.pdfVersao)}) em ${date(String(c.documentoRecebidoEm||'').slice(0,10))}. ${presente?'O PDF está armazenado de forma privada e criptografada; a pré-análise e a conferência ficam vinculadas a esta versão.':'O PDF foi excluído. Peça o reenvio antes de conferir.'}</p><div class="cnh-doc-actions"><button type="button" class="secondary" id="cnh-abrir" ${presente?'':'disabled'}>Abrir CNH enviada pelo motorista</button> <button type="button" class="secondary" id="cnh-ocr-armazenado" ${presente?'':'disabled'}>Executar OCR novamente</button> <button type="button" class="secondary" id="cnh-excluir" ${presente?'':'disabled'}>Excluir documento</button></div><input type="hidden" name="pdfSha256" value="${esc(c.pdfSha256||'')}"><input type="hidden" name="pdfVersao" value="${esc(c.pdfVersao??'')}"></div>`:'';

 const blocoPreAnalise=recebido?`<details class="cnh-manual-details" ${c.apta||c.divergenciaIdentidadeConfirmada?'':'open'}><summary>Pré-análise automática do PDF</summary><div id="cnh-preanalise-wrap">${renderChecklistPreAnalise(c.preAnalise)}</div></details>`:'';

 const blocoManual=`<div class="cnh-manual-box"><p class="note">Envie somente o PDF original completo da CNH, exportado pelo aplicativo oficial, contendo frente, verso e QR Code legível, em uma página e com até 5 MB. Fotos, prints, PNG e JPG não são aceitos. O arquivo manual não é armazenado.</p><label>Documento da CNH (envio manual)<input id="cnh-imagem" type="file" accept="application/pdf,.pdf"></label><button type="button" class="secondary" id="cnh-ocr">Ler documento</button></div>`;
 const secaoManual=recebido?`<details class="cnh-manual-details"><summary>Envio manual alternativo (documento recebido pelo atendimento)</summary>${blocoManual}</details>`:blocoManual;

 dialog('Conferir CNH',`${c.apta?`<p class="note">${etiquetaSituacaoCnh(c)} ${esc(situacaoDocumental(c))}</p>`:''}${blocoDoc}<div id="cnh-alerta-identidade" hidden></div>${blocoPreAnalise}${secaoManual}<p id="cnh-ocr-status" role="status" class="note"></p>${nomeCadastrado?`<p class="note"><strong>Nome cadastrado no Firebase:</strong> ${esc(nomeCadastrado)}</p>`:''}<label>Nome conforme documento<input name="nome" required minlength="3" maxlength="200" value="${esc(nomeInicial)}"></label><label>Categoria conferida no documento<select name="categoria" required><option value="">Selecione</option>${['A','B','AB','C','AC','D','AD','E','AE','ACC'].map(x=>`<option value="${x}" ${catInicial===x?'selected':''}>${x}${x==='B'?'':' (não elegível)'}</option>`).join('')}</select></label><label>Tipo de habilitação (confirmação humana obrigatória)<select name="tipoHabilitacao" required><option value="NAO_IDENTIFICADA" ${tipoInicial==='NAO_IDENTIFICADA'?'selected':''}>Não identificada / Aguardando confirmação visual</option><option value="DEFINITIVA" ${tipoInicial==='DEFINITIVA'?'selected':''}>CNH Definitiva confirmada</option><option value="PPD" ${tipoInicial==='PPD'?'selected':''}>Permissão para Dirigir — PPD / Provisória (não elegível para motorista)</option></select></label><label>Validade<input type="date" name="validade" required value="${esc(valInicial)}"></label><label class="cnh-check"><input type="checkbox" name="documentoConferido" ${c.documentoConferido&&!c.conferenciaDesatualizada?'checked':''}> Conferi visualmente o nome, a identidade, a categoria, o tipo e a validade no documento</label><label class="cnh-check"><input type="checkbox" name="qrConferidoVio" ${c.qrConferidoVio&&!c.conferenciaDesatualizada?'checked':''}> Conferi a autenticidade do QR Code no aplicativo oficial Vio e comparei os dados</label><label class="cnh-check cnh-check-divergencia" id="cnh-divergencia-wrap" hidden><input type="checkbox" name="divergenciaIdentidadeConfirmada" ${c.divergenciaIdentidadeConfirmada&&!c.conferenciaDesatualizada?'checked':''}> Confirmo que verifiquei manualmente a diferença de nome e que o documento pertence ao titular cadastrado</label><label>Parecer / pendências<textarea name="observacao" required minlength="5" maxlength="1000" placeholder="Informe o que foi conferido ou o motivo da revisão.">${esc(c.observacao||'')}</textarea></label><p class="note">A aprovação exige CNH definitiva vigente exclusivamente de categoria B. Quem não atende a esse requisito continua com acesso como passageiro.</p>`,async b=>api('cnh/'+encodeURIComponent(uid),{...b,documentoConferido:b.documentoConferido==='on',qrConferidoVio:b.qrConferidoVio==='on',divergenciaIdentidadeConfirmada:b.divergenciaIdentidadeConfirmada==='on',pdfVersao:b.pdfVersao===undefined||b.pdfVersao===''?undefined:Number(b.pdfVersao),pdfSha256:b.pdfSha256||undefined}));

 let preAtual=c.preAnalise||null;
 const formulario=$('#dialog-form');
 const campo=nome=>formulario.elements.namedItem(nome);
 const atualizarAvisoDivergencia=()=>{
  const wrap=$('#cnh-divergencia-wrap'),aviso=$('#cnh-alerta-identidade');
  const manual=compararNomesIdentidade(campo('nome').value,nomeCadastrado).status;
  const ocr=preAtual?.sugestoes?.nome&&nomeCadastrado
   ? compararNomesIdentidade(preAtual.sugestoes.nome,nomeCadastrado).status
   : preAtual?.identidadeStatus||(preAtual?.divergenciaIdentidade?'divergente':null);
  const tipo=[manual,ocr].includes('divergente')?'divergente':[manual,ocr].includes('abreviado')?'abreviado':null;
  const confirmada=campo('divergenciaIdentidadeConfirmada').checked;
  wrap.hidden=!tipo;
  wrap.classList.toggle('cnh-identidade-abreviada',tipo==='abreviado');
  aviso.hidden=!tipo;
  aviso.innerHTML=!tipo?'':confirmada
   ? '<p class="note">Identidade conferida manualmente.</p>'
   : `<div class="cnh-divergencia-box ${tipo==='abreviado'?'cnh-identidade-abreviada':''}" role="alert"><strong>${ROTULOS_IDENTIDADE[tipo]}</strong><p>${tipo==='abreviado'?'O primeiro e o último nome coincidem, com nomes intermediários omitidos.':'O nome no documento difere do cadastro.'} Compare os dados do documento com o cadastro e confirme a identidade do titular antes de aprovar.</p></div>`;
 };
 atualizarAvisoDivergencia();
 const reverIdentidade=()=>{
  campo('documentoConferido').checked=false;
  campo('divergenciaIdentidadeConfirmada').checked=false;
  atualizarAvisoDivergencia();
 };
 campo('nome').addEventListener('input',reverIdentidade);
 campo('divergenciaIdentidadeConfirmada').addEventListener('change',atualizarAvisoDivergencia);
 for(const nome of ['categoria','tipoHabilitacao','validade']){
  campo(nome).addEventListener('change',()=>{campo('documentoConferido').checked=false;});
 }

 const preencher=(r,msg)=>{
  for(const k of ['nome','validade','tipoHabilitacao']){
   const v=r.sugestoes?.[k];
   if(v&&(k!=='tipoHabilitacao'||v==='PPD'))campo(k).value=v;
  }
  if(r.preAnalise){
   preAtual=r.preAnalise;
   const wrap=$('#cnh-preanalise-wrap');
   if(wrap){wrap.innerHTML=renderChecklistPreAnalise(r.preAnalise);wrap.closest('details').open=true;}
  }
  reverIdentidade();
  msg.textContent=(r.mensagem||r.preAnalise?.resumo||'Leitura concluída.')+' Qualidade estimada do texto: '+Math.round(r.confianca??r.preAnalise?.confianca??0)+'%.'
   +(r.sugestoes?.categoria?` Categoria sugerida: ${r.sugestoes.categoria}. Confirme no documento.`:'');
 };
 if($('#cnh-abrir'))$('#cnh-abrir').onclick=()=>{window.open('/api/cnh/'+encodeURIComponent(uid)+'/arquivo','_blank','noopener');};
 if($('#cnh-ocr-armazenado'))$('#cnh-ocr-armazenado').onclick=async()=>{
  const msg=$('#cnh-ocr-status'),button=$('#cnh-ocr-armazenado'),form=$('#dialog-form');
  button.disabled=true;msg.textContent='Executando OCR e pré-análise no PDF armazenado. Aguarde até 60 segundos…';
  try{const r=await api('cnh/'+encodeURIComponent(uid)+'/ocr',{});
   if(!$('#dialog').open)return;
   if(r.pdfSha256!==form.elements.namedItem('pdfSha256').value||String(r.pdfVersao)!==form.elements.namedItem('pdfVersao').value){msg.textContent='O motorista enviou outro documento. Feche e reabra a conferência para analisar o PDF atual.';return;}
   preencher(r,msg);
  }catch(err){msg.textContent='Leitura inconclusiva. Preencha manualmente e registre as pendências. '+err.message;}finally{button.disabled=false;}
 };
 if($('#cnh-excluir'))$('#cnh-excluir').onclick=async()=>{
  const motivo=prompt('Motivo da exclusão do PDF (mínimo de 5 caracteres):','Retenção concluída após a decisão administrativa');
  if(!motivo||!confirm('Excluir definitivamente o PDF armazenado desta CNH? O motorista precisará reenviar para uma nova conferência.'))return;
  const button=$('#cnh-excluir');button.disabled=true;
  try{await api('cnh/'+encodeURIComponent(uid)+'/arquivo/excluir',{motivo});$('#dialog').close();await load();toast('Documento excluído.');}catch(err){$('#dialog-error').textContent=err.message;button.disabled=false;}
 };
 $('#cnh-ocr').onclick=async()=>{
  const f=$('#cnh-imagem').files[0],msg=$('#cnh-ocr-status'),button=$('#cnh-ocr');
  if(!f||f.size>5*1024*1024||(f.type!=='application/pdf'||!f.name.toLowerCase().endsWith('.pdf'))){msg.textContent='Aceitamos somente PDF original da CNH com QR Code legível, até 5 MB.';return;}
  button.disabled=true;msg.textContent='Lendo documento em memória no servidor. Aguarde até 60 segundos…';
  try{const imagem=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(f);});const r=await api('cnh/ocr',{imagem});
   if(!$('#dialog').open)return;
   preencher(r,msg);
  }catch(err){msg.textContent='Leitura inconclusiva. Preencha manualmente e registre as pendências. '+err.message;}finally{button.disabled=false;}
 };
}
