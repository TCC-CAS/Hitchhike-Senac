import { compararNomesIdentidade } from './public/cnhIdentidade.js';
export { compararNomesIdentidade, normalizarNomeIdentidade } from './public/cnhIdentidade.js';

// Regras da plataforma; não são uma consulta ao Detran.
export const CATEGORIAS_VALIDAS = ['A', 'B', 'AB', 'C', 'AC', 'D', 'AD', 'E', 'AE', 'ACC'];
export const TIPOS_HABILITACAO = ['DEFINITIVA', 'PPD', 'NAO_IDENTIFICADA'];
export const CATEGORIA_CARONA = 'B';

export function normalizarTipoHabilitacao(tipo) {
  if (typeof tipo !== 'string') return 'NAO_IDENTIFICADA';
  const limpo = tipo.trim().toUpperCase();
  if (limpo === 'DEFINITIVA') return 'DEFINITIVA';
  if (limpo === 'PPD' || limpo === 'PROVISORIA' || limpo === 'PERMISSAO') return 'PPD';
  return 'NAO_IDENTIFICADA';
}

export function hojeSP(agora = new Date()) {
  const p = new Intl.DateTimeFormat('en-CA', {timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(agora);
  const v = tipo => p.find(x=>x.type===tipo).value;
  return `${v('year')}-${v('month')}-${v('day')}`;
}
export function dataValida(v) {
  return typeof v==='string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v+'T12:00:00Z')) && new Date(v+'T12:00:00Z').toISOString().slice(0,10)===v;
}
export function avaliarCnh(cnh, hoje=hojeSP()) {
  if (!cnh || !dataValida(cnh.validade)) return {situacao:'revisao',dias:null,apta:false};
  const dias=Math.round((Date.parse(cnh.validade+'T12:00:00Z')-Date.parse(hoje+'T12:00:00Z'))/86400000);
  if(dias<0)return {situacao:'vencida',dias,apta:false};
  const tipo=normalizarTipoHabilitacao(cnh.tipoHabilitacao);
  if(tipo==='PPD')return {situacao:'revisao',dias,apta:false,provisoria:true,tipoHabilitacao:'PPD'};
  if(tipo!=='DEFINITIVA')return {situacao:'revisao',dias,apta:false,tipoNaoIdentificado:true,tipoHabilitacao:'NAO_IDENTIFICADA'};
  const apta=cnh.documentoConferido===true&&cnh.qrConferidoVio===true&&cnh.categoria===CATEGORIA_CARONA;
  return {situacao:!apta?'revisao':dias<=30?'vence_em_breve':'conferida',dias,apta,tipoHabilitacao:'DEFINITIVA'};
}
export function validarConferencia(b) {
  if(typeof b.nome!=='string'||b.nome.trim().length<3||b.nome.length>200)throw Object.assign(Error('Informe o nome conferido no documento.'),{status:400});
  if(!dataValida(b.validade))throw Object.assign(Error('Data de validade inválida.'),{status:400});
  if(!CATEGORIAS_VALIDAS.includes(b.categoria))throw Object.assign(Error('Categoria inválida.'),{status:400});
  const tipoRaw=b.tipoHabilitacao===undefined||b.tipoHabilitacao===''?'NAO_IDENTIFICADA':String(b.tipoHabilitacao).trim().toUpperCase();
  if(!TIPOS_HABILITACAO.includes(tipoRaw))throw Object.assign(Error('Informe o tipo de habilitação (DEFINITIVA, PPD ou NAO_IDENTIFICADA).'),{status:400});
  if(typeof b.observacao!=='string'||b.observacao.trim().length<5||b.observacao.length>1000)throw Object.assign(Error('Informe o parecer com 5 a 1.000 caracteres.'),{status:400});
  return {nome:b.nome.trim(),categoria:b.categoria,tipoHabilitacao:tipoRaw,validade:b.validade,documentoConferido:b.documentoConferido===true,qrConferidoVio:b.qrConferidoVio===true,observacao:b.observacao.trim(),divergenciaIdentidadeConfirmada:b.divergenciaIdentidadeConfirmada===true};
}
export function detectarTipoHabilitacaoTexto(texto) {
  const normal = String(texto ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
  // Na CNH brasileira a coluna de cabeçalho traz "PERMISSAO" e na caixa de status aparece "P", "PPD" ou "D"/"DEFINITIVA".
  // Só sinalizamos PPD quando houver menção explícita a PPD / PERMISSAO PARA DIRIGIR / HABILITACAO PROVISORIA
  // ou indicador isolado de Permissão fora do rótulo padrão impresso.
  if (/\bPPD\b|PERMISSAO\s+PARA\s+DIRIGIR|HABILITACAO\s+PROVISORIA|\bPROVISORIA\b/.test(normal)) {
    return 'PPD';
  }
  const semRotuloPadrao = normal
    .replace(/PERMISSAO\s*[/|]?\s*ACC/g, ' ')
    .replace(/PERMISSAO\s+CAT(?:EGORIA)?\.?\s*HAB/g, ' ');
  if (/\bDEFINITIVA\b/.test(semRotuloPadrao)) return 'DEFINITIVA';
  return '';
}
export function sugerirCnh(texto,confidence=0) {
  const linhas=String(texto).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().split(/\r?\n/).map(x=>x.trim());
  const proximo=(regex)=>{const i=linhas.findIndex(x=>regex.test(x));return i<0?'':linhas.slice(i,i+3).join(' ');};
  // Não varrer as três linhas seguintes: elas podem pertencer à emissão ou ao nascimento.
  const indices=linhas.map((x,i)=>/\bVALIDADE\b/.test(x)?i:-1).filter(i=>i>=0);
  const trecho=indices.length===1?linhas[indices[0]]:'';
  const outrosRotulos=/NASCIMENTO|EMISSAO|EXPEDICAO|HABILITACAO|1[ªA.]?\s*HAB|\bCPF\b|\bREGISTRO\b/;
  const dataRegex=/\b(\d{2})[\/.-](\d{2})[\/.-](\d{4})\b/g;
  let candidato='';
  if(trecho&&!outrosRotulos.test(trecho)){
    const depois=trecho.replace(/^.*?\bVALIDADE\b\s*[:.-]?\s*/,'');
    if(/^(?:\d{2}[\/.-]\d{2}[\/.-]\d{4})\s*$/.test(depois))candidato=depois;
    else if(!depois&&/^\d{2}[\/.-]\d{2}[\/.-]\d{4}$/.test(linhas[indices[0]+1]||''))candidato=linhas[indices[0]+1];
  }
  const datas=[...candidato.matchAll(dataRegex)].map(m=>`${m[3]}-${m[2]}-${m[1]}`).filter(dataValida);
  const nomeLinha=linhas.findIndex(x=>/\bNOME\b/.test(x));
  const nome=nomeLinha<0?'':linhas[nomeLinha].replace(/^.*?\bNOME\b\s*[:.-]?\s*/,'').replace(/E SOBRENOME.*/,'').trim()||linhas[nomeLinha+1]||'';
  const categoria=proximo(/CAT(?:EGORIA)?\.?\s*(?:HAB|HABILITACAO)/).match(/(?:HAB(?:ILITACAO)?\.?\s*[:.-]?\s*)(AB|AC|AD|AE|ACC|A|B|C|D|E)\b(?!\s*[/+&-]\s*(?:ACC|[ABCDE])\b)/)?.[1]||'';
  const tipoDetectado=detectarTipoHabilitacaoTexto(texto);
  const confianca=Number.isFinite(confidence)?confidence:0;
  const baixaConfianca=confianca<70;
  const nomeLimpo=/^[A-Z][A-Z '\-]{2,199}$/.test(nome)?nome:'';
  const sugestoes=baixaConfianca?{nome:'',categoria:'',validade:'',...(tipoDetectado?{tipoHabilitacao:tipoDetectado}:{})}:{nome:nomeLimpo,categoria,validade:datas.length===1?datas[0]:'',...(tipoDetectado?{tipoHabilitacao:tipoDetectado}:{})};
  return {sugestoes,confianca,revisaoNecessaria:true,mensagem:(baixaConfianca?'Leitura inconclusiva: confiança baixa; preencha os campos manualmente. ':'Sugestões de OCR. ')+(sugestoes.validade?'Confira a validade sugerida no documento. ':'Validade não identificada com segurança; confira e preencha manualmente. ')+'Confira documento e QR no Vio. OCR não comprova autenticidade.'};
}

// Instante (ms) do último milissegundo do dia de validade em America/Sao_Paulo.
// O deslocamento é obtido do fuso (Intl), sem fixar -03:00, para não errar datas com horário de verão.
function deslocamentoSP(instanteMs) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(instanteMs));
  const v = tipo => Number(p.find(x => x.type === tipo).value);
  return Date.UTC(v('year'), v('month') - 1, v('day'), v('hour'), v('minute'), v('second')) - Math.floor(instanteMs / 1000) * 1000;
}
export function fimDoDiaSP(validade) {
  if (!dataValida(validade)) return null;
  const [a, m, d] = validade.split('-').map(Number);
  const meiaNoiteLocal = Date.UTC(a, m - 1, d + 1, 0, 0, 0);
  let instante = meiaNoiteLocal - deslocamentoSP(meiaNoiteLocal + 3 * 3600000);
  instante = meiaNoiteLocal - deslocamentoSP(instante);
  return instante - 1;
}
// A conferência só vale para a versão exata do PDF armazenado. Sem documento recebido pelo app
// (fluxo administrativo anterior), não há vínculo a exigir.
export function conferenciaVinculada(registro) {
  const doc = registro?.documento;
  if (!doc) return true;
  return typeof doc.sha256 === 'string' && registro.pdfSha256 === doc.sha256 && registro.pdfVersao === doc.versao;
}
export function preAnaliseVinculada(registro) {
  const doc = registro?.documento;
  const pre = registro?.preAnalise;
  if (!doc || !pre) return false;
  return typeof doc.sha256 === 'string' && pre.pdfSha256 === doc.sha256 && pre.pdfVersao === doc.versao;
}
// Monta o checklist automático e a recomendação de pré-análise a partir do resultado do OCR e do nome cadastrado.
// Importante: presença de QR Code e pré-análise favorável NÃO significam autenticidade nem aprovam automaticamente.
export function construirPreAnalise({ ocrResultado, nomeCadastrado = '', pdfSha256 = null, pdfVersao = null, hoje = hojeSP(), analisadoEm = new Date().toISOString() }) {
  const sug = ocrResultado?.sugestoes || {};
  const nomeExtraido = typeof sug.nome === 'string' ? sug.nome.trim() : '';
  const categoriaExtraida = typeof sug.categoria === 'string' ? sug.categoria.trim().toUpperCase() : '';
  const validadeExtraida = typeof sug.validade === 'string' ? sug.validade.trim() : '';
  const tipoExtraido = typeof sug.tipoHabilitacao === 'string' && TIPOS_HABILITACAO.includes(sug.tipoHabilitacao.trim().toUpperCase())
    ? sug.tipoHabilitacao.trim().toUpperCase()
    : '';
  const confianca = Number.isFinite(ocrResultado?.confianca) ? Math.round(ocrResultado.confianca) : 0;
  const qrDetectado = ocrResultado?.qrDetectado === true;

  const compNome = compararNomesIdentidade(nomeExtraido, nomeCadastrado);
  const identidade = {
    compativel: { status: 'ok', titulo: 'Identidade compatível com o cadastro', detalhe: `Extraído "${nomeExtraido}" compatível com "${nomeCadastrado}".` },
    abreviado: { status: 'pendente_humano', titulo: 'Possível nome abreviado', detalhe: 'O primeiro e o último nome coincidem. Confira os nomes intermediários e confirme manualmente que o documento pertence ao titular.' },
    divergente: { status: 'erro', titulo: 'Divergência de identidade detectada', detalhe: `Nome extraído no PDF ("${nomeExtraido}") diverge do nome cadastrado ("${nomeCadastrado}").` },
    cadastro_ausente: { status: 'pendente', titulo: 'Nome cadastrado indisponível', detalhe: 'Confira manualmente a identidade com os dados do cadastro.' },
    ausente: { status: 'pendente', titulo: 'Nome não extraído automaticamente', detalhe: 'Não foi possível ler o nome com segurança. Confira visualmente no PDF.' }
  };
  const itemNome = { item: 'identidade', ...identidade[compNome.status] };

  const catRegistrada = CATEGORIAS_VALIDAS.includes(categoriaExtraida);
  const catCompativel = categoriaExtraida === CATEGORIA_CARONA;
  const itemCategoria = !catRegistrada
    ? { item: 'categoria', status: 'pendente', titulo: 'Categoria não identificada pelo OCR', detalhe: 'Preencha e confira a categoria manualmente no documento.' }
    : catCompativel
      ? { item: 'categoria', status: 'ok', titulo: 'Categoria B identificada', detalhe: 'Confirme visualmente que o documento indica exclusivamente a categoria B.' }
      : { item: 'categoria', status: 'erro', titulo: `Categoria ${categoriaExtraida} incompatível`, detalhe: 'A plataforma aceita exclusivamente a categoria B.' };

  let diasValidade = null;
  let validadeVigente = false;
  if (dataValida(validadeExtraida)) {
    diasValidade = Math.round((Date.parse(validadeExtraida + 'T12:00:00Z') - Date.parse(hoje + 'T12:00:00Z')) / 86400000);
    validadeVigente = diasValidade >= 0;
  }
  const itemValidade = diasValidade === null
    ? { item: 'validade', status: 'pendente', titulo: 'Validade não identificada pelo OCR', detalhe: 'Confira o campo 4b no PDF e informe a data de validade.' }
    : validadeVigente
      ? { item: 'validade', status: 'ok', titulo: `Validade vigente (${validadeExtraida})`, detalhe: diasValidade <= 30 ? `Vence em ${diasValidade} dia(s).` : `Faltam ${diasValidade} dias para o vencimento.` }
      : { item: 'validade', status: 'erro', titulo: `CNH vencida (${validadeExtraida})`, detalhe: `Vencida há ${Math.abs(diasValidade)} dia(s).` };

  const itemQr = qrDetectado
    ? { item: 'qr_vio', status: 'pendente_humano', titulo: 'QR Code detectado no PDF (autenticidade não comprovada)', detalhe: 'Conferência humana obrigatória no aplicativo oficial Vio.' }
    : { item: 'qr_vio', status: 'erro', titulo: 'QR Code não detectado', detalhe: 'Exija o PDF original da CNH Digital com QR Code legível.' };

  const itemTipo = tipoExtraido === 'PPD'
    ? { item: 'tipo_habilitacao', status: 'erro', titulo: 'Indício de Permissão para Dirigir (PPD / provisória)', detalhe: 'A plataforma exige CNH Definitiva vigente para atuar como motorista. Confira visualmente se é PPD.' }
    : tipoExtraido === 'DEFINITIVA'
      ? { item: 'tipo_habilitacao', status: 'pendente_humano', titulo: 'Indício de CNH Definitiva (exige confirmação humana)', detalhe: 'Confirme visualmente no documento e selecione CNH Definitiva na conferência.' }
      : { item: 'tipo_habilitacao', status: 'pendente_humano', titulo: 'Tipo de habilitação (Definitiva vs PPD) exige confirmação humana', detalhe: 'Verifique visualmente no PDF se o documento é CNH Definitiva (D) ou Permissão para Dirigir (P / PPD).' };

  const checklist = [itemNome, itemCategoria, itemValidade, itemTipo, itemQr];
  const temInconsistencia = compNome.divergente || (catRegistrada && !catCompativel) || (diasValidade !== null && !validadeVigente) || tipoExtraido === 'PPD' || !qrDetectado;
  const todosAutomaticosOk = compNome.compativel && catCompativel && validadeVigente && tipoExtraido !== 'PPD' && qrDetectado && confianca >= 70;

  const recomendacao = temInconsistencia
    ? 'inconsistencias_encontradas'
    : todosAutomaticosOk
      ? 'pre_analise_favoravel'
      : 'revisao_necessaria';

  const resumo = recomendacao === 'pre_analise_favoravel'
    ? 'Pré-análise favorável: nome compatível com o cadastro, categoria apta e validade vigente. Confira a identidade e valide o QR Code no app Vio antes de aprovar.'
    : recomendacao === 'inconsistencias_encontradas'
      ? 'Inconsistências encontradas na pré-análise automática. Verifique os itens destacados antes de tomar qualquer decisão.'
      : compNome.status === 'abreviado'
        ? 'Possível nome abreviado. Confira os dados e a identidade do titular e valide o QR no Vio antes de decidir.'
        : 'Revisão necessária: um ou mais campos não puderam ser extraídos com segurança pelo OCR. Preencha e confira manualmente o PDF e o QR no Vio.';

  return {
    status: 'concluida',
    pdfSha256,
    pdfVersao,
    analisadoEm,
    confianca,
    metodo: ocrResultado?.metodo || 'pdf',
    qrDetectado,
    sugestoes: { nome: nomeExtraido, categoria: categoriaExtraida, validade: validadeExtraida, ...(tipoExtraido ? { tipoHabilitacao: tipoExtraido } : {}) },
    tipoHabilitacaoExtraido: tipoExtraido || null,
    provisoriaDetectada: tipoExtraido === 'PPD',
    nomeCadastrado: typeof nomeCadastrado === 'string' ? nomeCadastrado.trim() : '',
    identidadeStatus: compNome.status,
    divergenciaIdentidade: compNome.divergente,
    categoriaStatus: !catRegistrada ? 'ausente' : catCompativel ? 'compativel' : 'incompativel',
    validadeStatus: diasValidade === null ? 'ausente' : validadeVigente ? (diasValidade <= 30 ? 'vence_em_breve' : 'vigente') : 'vencida',
    diasValidade,
    recomendacao,
    resumo,
    checklist,
    revisaoHumanaObrigatoria: true
  };
}
export function situacaoIdentidadeCnh(registro, nomeCadastrado = '') {
  if (!registro) return null;
  const pre = preAnaliseVinculada(registro) ? registro.preAnalise : null;
  const refCadastro = nomeCadastrado || registro.nomeCadastrado || pre?.nomeCadastrado;
  const manual = conferenciaVinculada(registro) ? compararNomesIdentidade(registro.nome, refCadastro).status : null;
  const ocr = pre?.sugestoes?.nome && refCadastro
    ? compararNomesIdentidade(pre.sugestoes.nome, refCadastro).status
    : pre?.identidadeStatus || (pre?.divergenciaIdentidade ? 'divergente' : null);
  if (manual === 'divergente' || ocr === 'divergente') return 'divergente';
  if (manual === 'abreviado' || ocr === 'abreviado') return 'abreviado';
  return null;
}
export function identidadeDivergenteNaoResolvida(registro, nomeCadastrado = '') {
  const pendencia = situacaoIdentidadeCnh(registro, nomeCadastrado);
  if (!pendencia) return false;
  if (!conferenciaVinculada(registro) || registro.divergenciaIdentidadeConfirmada !== true) return true;
  const cadastroConferido = registro.nomeCadastrado || registro.preAnalise?.nomeCadastrado;
  return Boolean(nomeCadastrado && cadastroConferido && !compararNomesIdentidade(cadastroConferido, nomeCadastrado).compativel);
}
export function avaliarRegistroCnh(registro, hoje = hojeSP(), nomeCadastrado = '') {
  const base = avaliarCnh(registro, hoje);
  if (!conferenciaVinculada(registro)) {
    return { ...base, apta: false, situacao: base.situacao === 'vencida' ? 'vencida' : 'revisao', documentoDivergente: true };
  }
  if (identidadeDivergenteNaoResolvida(registro, nomeCadastrado)) {
    return { ...base, apta: false, situacao: base.situacao === 'vencida' ? 'vencida' : 'revisao', divergenciaIdentidade: true };
  }
  return base;
}
