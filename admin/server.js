import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { db, audit } from './db.js';
import { lerCnh, lerCnhBuffer } from './ocr.js';
import { salvarConferencia, listarCnh, iniciarControleCnh } from './cnhFirebase.js';
import { tratarPagamentos } from './pagamentos.js';
import { tratarDistribuicaoApk } from './distribuicaoApk.js';
import { tratarCnhMotorista } from './cnhMotoristaApi.js';
import { tratarCaronas, servicoCaronas } from './caronasApi.js';
import { criarServicoDenuncias } from './denuncias.js';
import { servicoDocumentos } from './cnhDocumentos.js';
import { avisarConfiguracaoCnh } from './cnhStorage.js';
import { listarSolicitacoesMotoristas, decidirSolicitacaoMotorista, listarUsuarios, listarCaronas, listarPagamentos, garantirPoliticaSenhaServidor, auditoriaDeTeste, banco as bancoFirebase } from './firebaseMotoristas.js';
const prod=process.env.NODE_ENV==='production';
const publicDir=fileURLToPath(new URL('./public/',import.meta.url));
const attempts=new Map();
const digest=s=>createHash('sha256').update(s).digest('hex');
export function csvCell(value){let s=String(value??'');if(/^[\s]*[=+@-]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
function fail(message,status=400){throw Object.assign(Error(message),{status});}
function json(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));}
async function body(req,limite=32768){const partes=[];let total=0;for await(const chunk of req){total+=chunk.length;if(total>limite)fail('Requisição muito grande',413);partes.push(chunk);}try{return JSON.parse(Buffer.concat(partes).toString('utf8')||'{}');}catch{fail('JSON inválido');}}
function str(v,min=1,max=1000){if(typeof v!=='string'||v.trim().length<min||v.length>max)fail(`Preencha o campo com ${min} a ${max} caracteres.`);return v.trim();}
function transaction(fn){db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}
function cookie(token='',age=28800){return `hh_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${prod?'; Secure':''}`;}
function session(req){const token=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('hh_session='))?.slice(11);if(!token)return null;return db.prepare('SELECT a.id,a.email,s.token FROM sessions s JOIN admins a ON a.id=s.admin_id WHERE s.token=? AND s.expires>?').get(digest(token),Date.now());}
function tripFilter(url){const from=url.searchParams.get('from')||'',to=url.searchParams.get('to')||'',status=url.searchParams.get('status')||'';if([from,to].some(x=>x&&!/^\d{4}-\d{2}-\d{2}$/.test(x))||(from&&to&&from>to))fail('Período inválido');if(status&&!['concluida','agendada','cancelada'].includes(status))fail('Status inválido');return db.prepare(`SELECT t.*,p.name driver FROM trips t JOIN people p ON p.id=t.driver_id WHERE (?='' OR substr(t.date,1,10)>=?) AND (?='' OR substr(t.date,1,10)<=?) AND (?='' OR t.status=?) ORDER BY t.date DESC`).all(from,from,to,to,status,status);}
export const server=http.createServer(async(req,res)=>{
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','same-origin');res.setHeader('Cache-Control','no-store');
 res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
 try{
 const url=new URL(req.url,'http://localhost');const path=url.pathname;
  if(req.method==='GET'&&path==='/healthz'){db.prepare('SELECT 1').get();json(res,200,{ok:true});return;}
  if(await tratarDistribuicaoApk(req,res,url))return;
  /* Pagamentos de teste: autenticação Firebase ou assinatura do webhook, tratadas no módulo (sem cookie administrativo). */
  if((path.startsWith('/api/pagamentos/')||path.startsWith('/api/mercadopago/'))&&await tratarPagamentos(req,res,url))return;
  /* CNH enviada pelo motorista (app Android): autenticação por Firebase ID Token tratada no módulo; sem cookie administrativo. */
  if(path.startsWith('/api/motoristas/')&&await tratarCnhMotorista(req,res,url))return;
  /* Ciclo de vida das caronas, avaliações às cegas e reputação (app Android): Firebase ID Token tratado no módulo. */
  if((path.startsWith('/api/caronas/')||path==='/api/avaliacoes'||path.startsWith('/api/reputacao/'))&&await tratarCaronas(req,res,url))return;
 if(req.method==='GET'&&!path.startsWith('/api/')){const files={'/':'index.html','/styles.css':'styles.css','/app.js':'app.js','/visaoResumo.js':'visaoResumo.js','/cnhUi.js':'cnhUi.js','/cnhIdentidade.js':'cnhIdentidade.js'};if(!files[path])fail('Página não encontrada',404);const type=path.endsWith('.css')?'text/css':path.endsWith('.js')?'text/javascript':'text/html';res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});res.end(await readFile(publicDir+files[path]));return;}
 if(!['GET','POST'].includes(req.method))fail('Método não permitido',405);
 if(req.method==='POST'){
  if(req.headers['sec-fetch-site']==='cross-site')fail('Origem não permitida',403);
  if(req.headers.origin){let origin;try{origin=new URL(req.headers.origin);}catch{fail('Origem inválida',403);}if(origin.host!==req.headers.host||!['https:','http:'].includes(origin.protocol))fail('Origem não permitida',403);}
  if(!req.headers['content-type']?.startsWith('application/json'))fail('Use application/json',415);
 }
 if(path==='/api/login'&&req.method==='POST'){
  const now=Date.now();for(const [k,v]of attempts)if(v.until<now)attempts.delete(k);
  const key=req.socket.remoteAddress;let attempt=attempts.get(key)||{count:0,until:now+900000};if(attempt.count>=10)fail('Muitas tentativas. Aguarde 15 minutos.',429);attempt.count++;attempts.set(key,attempt);
  const b=await body(req);const email=str(b.email,3,254).toLowerCase();const password=str(b.password,1,256);const admin=db.prepare('SELECT * FROM admins WHERE email=?').get(email);
  const hash=scryptSync(password,admin?.salt||'dummy-salt-for-timing',64);if(!admin||!timingSafeEqual(hash,Buffer.from(admin.hash,'hex')))fail('E-mail ou senha incorretos.',401);
  attempts.delete(key);db.prepare('DELETE FROM sessions WHERE expires<?').run(now);const token=randomBytes(32).toString('hex');db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(token),admin.id,now+28800000);res.setHeader('Set-Cookie',cookie(token));json(res,200,{email:admin.email});return;
 }
 const admin=session(req);if(!admin)fail('Entre com sua conta de administrador.',401);
 const denunciaMatch=path.match(/^\/api\/denuncias-admin(?:\/([a-f0-9]{64}))?$/);
 if(denunciaMatch){
  const firestore=await bancoFirebase();
  if(!firestore)fail('Integração com o Firebase indisponível.',503);
  const denuncias=criarServicoDenuncias({banco:()=>firestore});
  const id=denunciaMatch[1];
  if(!id&&req.method==='GET'){json(res,200,await denuncias.listar(Object.fromEntries(url.searchParams)));return;}
  if(id&&req.method==='GET'){json(res,200,await denuncias.detalhe(id));return;}
  if(id&&req.method==='POST'){json(res,200,await denuncias.analisar(id,await body(req),admin.email));return;}
  fail('Método não permitido.',405);
 }
 if(path==='/api/cnh/ocr'&&req.method==='POST'){const b=await body(req,7100000);json(res,200,await lerCnh(b.imagem));return;}
 if(path==='/api/cnh'&&req.method==='GET'){json(res,200,await listarCnh());return;}
 const cnhMatch=path.match(/^\/api\/cnh\/([A-Za-z0-9_-]{1,128})$/);
 if(cnhMatch&&req.method==='POST'){json(res,200,await salvarConferencia(cnhMatch[1],await body(req),admin.email));return;}
  const docMatch=path.match(/^\/api\/cnh\/([A-Za-z0-9_-]{1,128})\/(documento|arquivo|ocr|arquivo\/excluir)$/);
  if(docMatch){
   const uid=docMatch[1],acao=docMatch[2],registrar=(...a)=>(auditoriaDeTeste()||audit)(...a);
   if(acao==='documento'&&req.method==='GET'){json(res,200,await servicoDocumentos.metadados(uid));return;}
   if(acao==='arquivo'&&req.method==='GET'){const {pdf}=await servicoDocumentos.lerArquivo(uid);registrar(admin.email,'documento CNH aberto',uid,'Conferência administrativa');res.writeHead(200,{'Content-Type':'application/pdf','Content-Length':pdf.length,'Content-Disposition':'inline; filename="cnh.pdf"','Cache-Control':'no-store',Pragma:'no-cache','X-Content-Type-Options':'nosniff'});res.end(pdf);return;}
   if(acao==='ocr'&&req.method==='POST'){const r=await servicoDocumentos.executarPreAnalise(uid);if(!r)fail('Nenhum documento armazenado.',404);registrar(admin.email,'OCR do PDF da CNH',uid,'Sugestões para conferência humana');json(res,200,r);return;}
   if(acao==='arquivo/excluir'&&req.method==='POST'){const motivo=str((await body(req)).motivo,5,500);const r=await servicoDocumentos.excluir(uid,{ator:admin.email,motivo});try{registrar(admin.email,'documento CNH excluído',uid,motivo);}catch{json(res,500,{error:'O documento foi excluído, mas a exclusão não foi registrada no histórico.',excluido:true});return;}json(res,200,{ok:true,limpezaPendente:r.limpezaPendente});return;}
   fail('Método não permitido',405);
  }
 if(path==='/api/logout'&&req.method==='POST'){db.prepare('DELETE FROM sessions WHERE token=?').run(admin.token);res.setHeader('Set-Cookie',cookie('',0));json(res,200,{ok:true});return;}
 if(path==='/api/password'&&req.method==='POST'){const b=await body(req);const current=str(b.current,1,256),password=str(b.password,12,256);const row=db.prepare('SELECT * FROM admins WHERE id=?').get(admin.id);if(!timingSafeEqual(scryptSync(current,row.salt,64),Buffer.from(row.hash,'hex')))fail('Senha atual incorreta',403);const salt=randomBytes(16).toString('hex');transaction(()=>{db.prepare('UPDATE admins SET salt=?,hash=? WHERE id=?').run(salt,scryptSync(password,salt,64).toString('hex'),admin.id);db.prepare('DELETE FROM sessions WHERE admin_id=?').run(admin.id);audit(admin.email,'senha alterada','admin','Sessões encerradas');});res.setHeader('Set-Cookie',cookie('',0));json(res,200,{ok:true});return;}
 if(path==='/api/solicitacoes-motoristas'&&req.method==='GET'){json(res,200,await listarSolicitacoesMotoristas());return;}
 if(path==='/api/usuarios'&&req.method==='GET'){json(res,200,await listarUsuarios());return;}
 if(path==='/api/caronas'&&req.method==='GET'){json(res,200,await listarCaronas());return;}
 if(path==='/api/pagamentos-admin'&&req.method==='GET'){json(res,200,{...await listarPagamentos(),reembolsosHabilitados:tratarPagamentos.reembolsosHabilitados()});return;}
 const reembolsoMatch=path.match(/^\/api\/pagamentos-admin\/([A-Za-z0-9_-]{1,128})\/reembolso\/(tentar|conferir)$/);
 if(reembolsoMatch&&req.method==='POST'){
  if(!tratarPagamentos.reembolsosHabilitados())fail('A execução de reembolsos de teste está desativada.',409);
  const id=reembolsoMatch[1];
  const conferir=reembolsoMatch[2]==='conferir';
  audit(admin.email,conferir?'conferência de reembolso solicitada':'nova tentativa de reembolso solicitada',id,'Conferência de segurança no Mercado Pago');
  const resultado=conferir?await tratarPagamentos.conferirReembolso(id,admin.email):await tratarPagamentos.tentarReembolso(id,admin.email);
  if(!resultado)fail(conferir?'Atualize o painel. A devolução já foi conferida ou está sendo consultada.':'Este reembolso ainda não permite nova tentativa.',409);
  audit(admin.email,'reembolso de teste consultado',id,resultado.ultimoResultado);
  json(res,200,{reembolso:resultado});return;
 }
 const decisaoMatch=path.match(/^\/api\/solicitacoes-motoristas\/([A-Za-z0-9_-]{1,128})\/decisao$/);
 if(decisaoMatch&&req.method==='POST'){const b=await body(req);if(b.decisao!=='aprovar'&&b.decisao!=='recusar')fail('Decisão inválida.');const motivo=typeof b.motivo==='string'?b.motivo.trim().slice(0,500):'';const resultado=await decidirSolicitacaoMotorista(decisaoMatch[1],b.decisao,motivo);if(!resultado.ok){json(res,resultado.status,{error:resultado.error,decisaoAplicada:false,auditoria:false});return;}try{(auditoriaDeTeste()||audit)(admin.email,resultado.acao,resultado.uid,resultado.motivo);}catch{json(res,500,{error:'A decisão foi aplicada no Firestore, mas não foi registrada no histórico.',decisaoAplicada:true,auditoria:false,status:resultado.statusSolicitacao});return;}json(res,200,{ok:true,decisaoAplicada:true,auditoria:true,status:resultado.statusSolicitacao});return;}
 if(path==='/api/data'&&req.method==='GET'){json(res,200,{admin:{email:admin.email},demo:db.prepare("SELECT value FROM settings WHERE key='demo'").get()?.value==='true',people:db.prepare('SELECT * FROM people ORDER BY id DESC').all(),trips:tripFilter(url),reports:db.prepare('SELECT r.*,p.name target_name,p.role target_role FROM reports r JOIN people p ON p.id=r.target_id ORDER BY r.id DESC').all(),audit:db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 200').all()});return;}
 const match=path.match(/^\/api\/people\/(\d+)\/status$/);
 if(match&&req.method==='POST'){const b=await body(req);const reason=str(b.reason,5,1000);const row=db.prepare('SELECT * FROM people WHERE id=?').get(Number(match[1]));if(!row)fail('Cadastro não encontrado',404);const transitions=row.role==='motorista'?{pendente:['ativo','cancelado'],ativo:['suspenso','cancelado'],suspenso:['ativo','cancelado'],cancelado:[]}:{ativo:['bloqueado','cancelado'],bloqueado:['ativo','cancelado'],cancelado:[]};if(!transitions[row.status]?.includes(b.status))fail('Esta alteração não é permitida para o status atual.',409);transaction(()=>{db.prepare('UPDATE people SET status=?,reason=? WHERE id=?').run(b.status,reason,row.id);audit(admin.email,`${row.status} → ${b.status}`,`${row.role} #${row.id}`,reason);});json(res,200,{ok:true});return;}
 if(path==='/api/reports'&&req.method==='POST'){const b=await body(req);const target=Number(b.target_id);if(!Number.isSafeInteger(target)||!db.prepare('SELECT id FROM people WHERE id=?').get(target))fail('Selecione um cadastro válido');const trip=b.trip_id?Number(b.trip_id):null;if(trip!==null&&(!Number.isSafeInteger(trip)||!db.prepare('SELECT id FROM trips WHERE id=?').get(trip)))fail('Viagem não encontrada');const reporter=str(b.reporter,3,150),category=str(b.category,3,100),description=str(b.description,10,3000);transaction(()=>{const r=db.prepare('INSERT INTO reports(target_id,trip_id,reporter,category,description,created) VALUES(?,?,?,?,?,?)').run(target,trip,reporter,category,description,new Date().toISOString());audit(admin.email,'denúncia registrada',r.lastInsertRowid,'Registro recebido pelo atendimento');});json(res,201,{ok:true});return;}
 const reportMatch=path.match(/^\/api\/reports\/(\d+)$/);
 if(reportMatch&&req.method==='POST'){const b=await body(req);const row=db.prepare('SELECT * FROM reports WHERE id=?').get(Number(reportMatch[1]));if(!row)fail('Denúncia não encontrada',404);if(!({aberta:['em_analise','resolvida','arquivada'],em_analise:['resolvida','arquivada'],resolvida:[],arquivada:[]})[row.status]?.includes(b.status))fail('Transição inválida',409);const resolution=str(b.resolution,5,2000);transaction(()=>{db.prepare('UPDATE reports SET status=?,resolution=? WHERE id=?').run(b.status,resolution,row.id);audit(admin.email,`denúncia ${b.status}`,row.id,resolution);});json(res,200,{ok:true});return;}
 if(path==='/api/trips.csv'&&req.method==='GET'){const rows=tripFilter(url);const fields=['id','driver','origin','destination','date','status','passengers','amount'];const csv='\uFEFF'+[['ID','Motorista','Origem','Destino','Data','Status','Passageiros','Valor combinado (R$)'],...rows.map(r=>fields.map(k=>k==='amount'?Number(r[k]).toFixed(2).replace('.',','):r[k]))].map(r=>r.map(csvCell).join(';')).join('\r\n');audit(admin.email,'exportação CSV','viagens',`${rows.length} registros`);res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="hitchhike-viagens.csv"'});res.end(csv);return;}
 fail('Rota não encontrada',404);
 }catch(e){if(!e.status)console.error('Falha no servidor:',e.message);json(res,e.status||500,{error:e.status?e.message:'Erro interno. Tente novamente.'});}
});
if(process.argv[1]===fileURLToPath(import.meta.url)){
 avisarConfiguracaoCnh();
 if (process.env.HITCHHIKE_BACKGROUND_ENABLED !== 'false') {
 void garantirPoliticaSenhaServidor();iniciarControleCnh();
 let varreduraEmCurso=false;
 const varrer=async()=>{
  if(varreduraEmCurso)return;
  varreduraEmCurso=true;
  try{
   await servicoCaronas().varrerExpiradas().catch(()=>console.error('Falha ao varrer caronas expiradas.'));
   await Promise.all([
    tratarPagamentos.varrerCheckouts().catch(()=>console.error('Falha ao verificar a vigência dos checkouts.')),
    tratarPagamentos.varrerReembolsos((id,status)=>audit('sistema','situação do reembolso de teste',id,status))
     .catch(()=>console.error('Falha ao verificar reembolsos.'))
   ]);
  }finally{varreduraEmCurso=false;}
 };
 setTimeout(varrer,5000).unref();setInterval(varrer,60000).unref();
 }
 const host=process.env.HOST||'127.0.0.1';
 server.listen(Number(process.env.PORT||3000),host,()=>console.log('Hitchhike: servidor iniciado.'));
}
