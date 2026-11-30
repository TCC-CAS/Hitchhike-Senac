# Entrega definitiva para apresentação — 29/11/2026

Esta seção substitui a orientação de produção real do relatório histórico abaixo. Por decisão da equipe, a apresentação utiliza exclusivamente o Firebase original e as três contas fictícias já validadas do Mercado Pago. Não realizar cobranças reais.

- Backend e painel: https://hitchihikeadm.up.railway.app (Railway empowering-unity).
- Download público: https://hitchhike-producao-production.up.railway.app/baixar (o domínio apenas hospeda a distribuição; o APK conecta à demonstração).
- APK público: https://hitchhike-producao-production.up.railway.app/downloads/hitchhike-apresentacao.apk
- APK local: entrega/2026-11-29/apresentacao/hitchhike-apresentacao.apk
- Firebase do APK: hitchhike-9568f. Variante apresentacao, versão 1.0, sem depuração, assinatura acadêmica existente.
- SHA-256: ff71317d21ba486bdcdb6b902173cf85dffdea11cbe00c1b71095e7c2ec441c6.
- Os APKs anteriores de demonstração e produção foram preservados, com os hashes históricos abaixo. A instalação atualiza a versão existente; não desinstalar para atualizar.

O backend de demonstração foi empacotado a partir de 7c727f1, alterando apenas as categorias de denúncia. Os arquivos pagamentos.js, mercadopagoOauth.js, reembolsos.js e firebaseMotoristas.js são idênticos à base validada. Credenciais, tarifas, SALDO, split, contas autorizadas e configurações financeiras não foram alterados. O aplicativo seleciona os motivos pelo papel do denunciado na carona; categorias antigas continuam aceitas e legíveis no painel.

Validação desta entrega: 61 testes Android e 16 testes relacionados do backend passaram, sem falhas; compilação e lint vital concluídos; assinatura preservada. Nenhuma cobrança ou devolução foi executada nesta entrega. Split, recebimentos e sincronização de reembolso manual são evidências anteriores informadas pela equipe; reembolso automático em produção real não está comprovado.

O novo Firebase hitchhike-producao-tcc permanece reservado, sem conclusão da configuração e sem adoção por esta entrega. O serviço de produção real mantém MERCADOPAGO_SPLIT_ENABLED=false; o isolamento continua pendente, portanto não autorizar operações financeiras reais. Nenhum dado ou ambiente foi excluído.

Publicação verificada: demonstração bf7c672c-2bb6-4e42-b374-c320b1604493 e distribuição 2b11b158-9e67-4d9b-91c6-ecc7428d5adb, ambas SUCCESS. Página, APK e saúde dos dois serviços responderam HTTP 200; o SHA-256 do download público coincide com o compilado local.

## Relatório histórico preservado (produção real adiada)

# Entrega do Hitchhike — 29/11/2026

Base conferida: branch `feat/railway-integrado`, commit `116cab4`. A revisão final foi autorizada para commit e push exclusivamente dos arquivos de código, testes e documentação necessários. APKs, pacotes, credenciais, bancos e documentos privados permanecem fora do Git. A tag `backup/demo-split-funcional` aponta para `7c727f1`.

## Acessos e arquivos

| Item | Local |
| --- | --- |
| Demonstração | https://hitchihikeadm.up.railway.app |
| Administração de produção | https://hitchhike-producao-production.up.railway.app |
| Página de distribuição | https://hitchhike-producao-production.up.railway.app/baixar |
| Download de produção | https://hitchhike-producao-production.up.railway.app/downloads/hitchhike-producao.apk |
| Metadados públicos do APK | https://hitchhike-producao-production.up.railway.app/downloads/producao.json |
| APK de produção local | `entrega/2026-11-29/producao/hitchhike-producao.apk` |
| Cópia preservada da demonstração | `entrega/2026-11-29/demonstracao/hitchhike-demonstracao.apk` |
| Checksums e relatórios | `entrega/2026-11-29/` |

O APK de produção é gerado pela variante `producao`, não depurável, com o backend real fixado no BuildConfig. `debug` continua usando o `local.properties` existente e o backend de demonstração. Os repositórios Android de CNH, caronas e pagamentos reutilizam esse mesmo BuildConfig.

Os dois APKs têm `applicationId=com.example.hitchhike`, versão 1.0 e a mesma assinatura existente. Portanto, **não são instaláveis simultaneamente**: instalar um atualiza o outro. A variante de produção reutiliza a chave Android Debug já usada na distribuição acadêmica; não é uma assinatura definitiva de publicação na Play Store.

SHA-256 do certificado: `5e0c36f48eee71f3070aae388ee518c01d3a61c46101367eabedc9cd5cceda55`.

SHA-256 do arquivo de demonstração: `4cbe43515b1c9176f555e94b7a209816fb6b61d809fdcc966c0ba7c241386b79`.

SHA-256 do arquivo de produção: `933d4b708fd255188d1ae3fec00afbf26649573eee4d867e65994fe687342bef`.

Publicação desta entrega: deploy Railway `bb79ce88-7c61-4bcf-8280-38895793c870`, serviço `hitchhike-producao`, estado `SUCCESS`. A página, CSS, JavaScript, manifesto e APK retornaram HTTP 200. O arquivo baixado pela URL pública teve o mesmo SHA-256 do compilado localmente. A página foi conferida no navegador, com tamanho, versão e hash carregados do manifesto publicado.

A demonstração permaneceu no deploy `1c8cdeb2-3d48-410f-a985-8413001acbf0`, sem publicação neste serviço. O deploy inicial informado de produção era `9c1fbed7-eaf2-4346-97bc-2159fd1b0b4c`.

## Testes executados

| Verificação | Resultado |
| --- | --- |
| Suíte final do backend | 161 passaram, zero falhas |
| Regressão financeira e distribuição após a proteção cruzada | 86 passaram, zero falhas |
| Firestore Emulator, projeto `demo-hitchhike` | 53 passaram, zero falhas |
| Android `testDebugUnitTest` | 59 passaram, zero falhas |
| Android `testProducaoUnitTest` | 59 passaram, zero falhas |
| Compilação e lint vital de produção | `BUILD SUCCESSFUL` |
| Assinaturas de ambos os APKs | Válidas, certificado existente preservado |
| `git diff --check` | Sem erros |

As APIs protegidas de usuários, caronas, denúncias, CNH e status de pagamento recusaram as consultas públicas com HTTP 401 nos dois serviços. Em produção, OAuth, cancelamento e denúncia sem autenticação foram bloqueados; webhook de pagamento sem assinatura também retornou 401. Uma preferência com corpo vazio foi recusada com HTTP 400 antes de qualquer criação. As jornadas autenticadas completas foram verificadas no ambiente sintético, sem criar contas ou cobranças reais.

## Arquivos de código e documentação alterados

- `app/build.gradle.kts`: variante separada `producao`, backend real, assinatura existente e depuração desativada.
- `admin/server.js` e `admin/distribuicaoApk.js`: rotas públicas fixas para a página e os artefatos, exclusivas de produção.
- `admin/public/download.html`, `download.css` e `download.js`: página de distribuição com identidade visual existente, instruções e checksum.
- `admin/reembolsos.js`: bloqueio de gravações da fila de outro ambiente, preservando o mecanismo existente de devolução automática e consulta manual.
- `admin/tests/distribuicaoApk.test.js` e `reembolsosIsolamento.test.js`: testes das novas proteções e do download.
- `admin/tests/firestoreEmulator.mjs`: SQLite temporário compatível com Windows, mantendo todas as asserções de integração.
- `.gitignore` e `admin/.gitignore`: artefatos, backups e relatórios locais fora do versionamento.
- `docs/ENTREGA_TCC.md`: relatório e roteiro da entrega.

## Isolamento conferido e limite atual

Os serviços têm volumes Railway diferentes, embora ambos usem o caminho interno `/data`. SQLite, arquivos de CNH, chaves de cifra de CNH e OAuth, segredos de webhook, aplicações Mercado Pago, URLs públicas e callbacks são separados. A produção não contém variáveis de contas fictícias. Os vínculos OAuth são selecionados por contexto, aplicação e Marketplace.

**O isolamento não é integral:** ambos os serviços e ambos os APKs usam Firebase Authentication e Firestore do projeto `hitchhike-9568f`, nas mesmas coleções. A equipe confirmou que ainda não existe outro projeto Firebase de produção. Usuários, caronas, solicitações, denúncias, metadados de CNH e registros financeiros do Firestore não têm separação física por ambiente.

As rotinas automáticas estão habilitadas em ambos os serviços. A expiração de caronas e o controle de CNH atuam no mesmo Firestore; não é correto declará-los isolados. Não foram criadas partições, migrados registros ou modificadas credenciais e regras existentes nesta entrega.

### Bloqueio preventivo de cobranças reais

Na revisão para commit e push, passaram 87 regressões financeiras e de distribuição, incluindo a recusa de criação e retomada enquanto a produção estiver bloqueada. Os 161 testes completos, 53 testes do emulador e 59 testes de cada variante Android acima pertencem à entrega anterior já preservada; o APK não foi recompilado nesta revisão.

A revisão confirmou que um cancelamento/expiração pelo serviço de demonstração pode alcançar a mesma carona e agendar devoluções de pagamentos de produção. A proteção do processador de reembolsos impede que um serviço execute a fila do outro, mas não impede esse agendamento pelo ciclo de caronas compartilhado. **Não há garantia de isolamento financeiro completo.**

Por autorização da equipe, `MERCADOPAGO_SPLIT_ENABLED=false` foi aplicado exclusivamente ao serviço de produção como bloqueio preventivo, mantendo `MERCADOPAGO_AMBIENTE=PRODUCAO`, Pix, OAuth, tarifas, credenciais e reembolsos existentes. Não houve retorno a Sandbox nem fallback para cobrança sem split. A API recusa novas preferências e a retomada de checkout com HTTP 503 antes de consultar o provedor ou gravar registros. Consultas, webhooks e o tratamento de valores anteriormente pagos continuam disponíveis.

A consulta autenticada somente leitura ao Firestore encontrou **zero pagamentos, zero preferências e zero aprovações com `ambiente=PRODUCAO`** no momento do bloqueio. Assim, não havia checkouts reais registrados a encerrar. Os artefatos e a página de download foram preservados.

Para liberar uma única transação real controlada: concluir e validar o isolamento do Firebase e dos processos; preparar motorista real regularizado e vinculado via OAuth e passageiro real institucional, com solicitação aceita; obter autorização explícita do valor e da transação; somente então restaurar `MERCADOPAGO_SPLIT_ENABLED=true` em produção. No checkout controlado, selecionar Pix explicitamente, pois a limitação do Checkout Pro sobre SALDO permanece.

Foi acrescentado um bloqueio pontual ao processador de reembolsos: registros de outro `ambiente` são ignorados **antes** de reservar a fila, aumentar tentativas ou gravar auditoria. A proteção vale também para recuperação por lista de pagamentos e consulta/manual. Ela evita interferência financeira cruzada, mas não substitui um Firebase separado.

Para uma operação real isolada, a equipe deve providenciar um projeto Firebase exclusivo, registrar o Android e configurar Authentication, Firestore, regras e credencial própria no serviço de produção, preservando o projeto atual da demonstração. Isso também exige remover a restrição atual ao ID de projeto no backend de forma configurável e validar o novo conjunto, sem migrar automaticamente usuários ou dados.

## Pix antes da cobrança

A preferência usa `default_payment_method_id=pix` e exclui cartões, boleto e demais tipos não permitidos. A conciliação de produção exige `payment_method_id=pix`.

Entretanto, o Mercado Pago informa expressamente que **Dinheiro em conta não pode ser excluído do Checkout Pro**. Portanto, esta integração não garante Pix exclusivo antes da cobrança. Marcar uma captura por SALDO como divergente depois não impede que ela já tenha ocorrido. A limitação foi documentada, sem reconstruir o checkout ou alterar tarifas.

Fonte oficial consultada em 29/11/2026: https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/additional-settings/payment-methods

## Evidências e limites financeiros

- `/healthz` respondeu 200 nos dois serviços durante a conferência.
- O HTTP 200 do simulador oficial de webhook de produção foi informado pela equipe. Ele comprova o recebimento da notificação simulada, não um pagamento ou repasse real.
- O split e a sincronização de devolução manual na demonstração foram informados como comprovados pela equipe; não foram repetidos nesta entrega.
- Reembolso automático e sincronização por consulta autenticada permanecem no código, incluindo idempotência, `X-Render-In-Process-Refunds` e confirmação por GET. Os fluxos são cobertos por testes simulados.
- **Pagamento, split, recebimentos e reembolso automático reais não foram executados nem declarados homologados.** Dependem de autorização e validação controlada, após resolver os limites acima.
- Cadastro, login e dados de usuário usam Firebase; CNH, ciclo de caronas, solicitações, denúncias e pagamentos usam os mesmos contratos do backend. Jornadas legítimas e bloqueios são verificados com dados sintéticos no emulador e nos testes locais. Não foi realizada uma jornada autenticada de usuário real no celular em produção.

## Reprodução da entrega

Na raiz, com o JDK do Android Studio:

```powershell
.\gradlew.bat :app:testDebugUnitTest :app:testProducaoUnitTest :app:assembleProducao
```

O APK gerado fica em `app/build/outputs/apk/producao/app-producao.apk`. O arquivo `app/build/outputs/apk/debug/app-debug.apk` não é recompilado por `assembleProducao`.

No diretório `admin`:

```powershell
npm test
npx firebase emulators:exec --only firestore --project demo-hitchhike "node --test tests/firestoreEmulator.mjs"
```

O teste integrado do painel usa SQLite temporário com caminho válido no Windows e remove apenas essa pasta criada pelo próprio teste. Nenhum comando de publicação de regras faz parte da validação.

A página e os downloads são rotas de arquivos fixos, sem autenticação administrativa e sem acesso a arquivos arbitrários. Só ficam disponíveis quando `MERCADOPAGO_AMBIENTE=PRODUCAO`. O deploy deve atingir exclusivamente `hitchhike-producao`, incluindo o APK e seu manifesto em `admin/public/downloads/`, sem enviar `.env`, SQLite, documentos, credenciais ou `node_modules` locais.
