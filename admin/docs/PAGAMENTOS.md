# Pagamentos de teste (Mercado Pago Checkout Pro)

Infraestrutura backend para o Checkout Pro de teste. Na demonstração sem split, o vendedor original recebe o pagamento. O fluxo com split usa o OAuth do motorista e exige homologação dos repasses no provedor. Código em `pagamentos.js` e testes em `tests/pagamentos.test.js` e `tests/split.test.js`.

## Regras

- O app envia **somente** `caronaId` e o Firebase ID Token. Valores, `passageiroUid` e status enviados pelo app são ignorados.
- O servidor exige e-mail verificado, `usuarios/{uid}.status == ATIVO` e `solicitacoes_caronas/{caronaId}_{uid}` com status `ACEITA`.
- Valor-base vem de `caronas/{caronaId}.valor` (mínimo R$ 2,50; máximo R$ 1.000,00 no ambiente de teste). Taxa de 25% e total são calculados em centavos inteiros, com arredondamento meio para cima.
- Todo resultado vem da API do Mercado Pago (`GET /v1/payments/{id}` ou busca por `external_reference`). Parâmetros da URL de retorno nunca aprovam nada.
- A aprovação exige referência, moeda `BRL`, valor e recebedor compatíveis. Um pagamento com `live_mode: true` só é conciliado se o registro for de teste sem split e os IDs `payer.id` e `collector_id` da consulta autenticada estiverem nas listas de teste do servidor. A aprovação mantém o primeiro ID confirmado e sinaliza um segundo pagamento válido para revisão.
- A criação reserva uma tentativa por solicitação em transação. Uma falha ambígua fica em `DIVERGENTE` e impede uma nova tentativa até a conciliação. A preferência vence na partida prevista ou antes, se a viagem começar antecipadamente.
- `APROVADO` é final: tentativas antigas, recusadas ou repetidas não sobrescrevem. Eventos mais antigos que o último gravado são ignorados.
- Nesta versão de teste, estornos e chargebacks posteriores à aprovação não alteram o registro.
- A coleção `pagamentos/` é privada. O Android recebe somente os dados permitidos pelas rotas autenticadas.

## Endpoints

| Método | Rota | Autenticação |
| --- | --- | --- |
| POST | `/api/pagamentos/preferencia` | `Authorization: Bearer <Firebase ID Token>`; corpo `{ "caronaId": "..." }`. Retorna `pagamentoId`, `checkoutUrl`, `valorBase`, `taxa`, `total`, `status` |
| GET | `/api/pagamentos/:pagamentoId/status` | Mesmo token (passageiro ou motorista do pagamento). O passageiro dispara a reconciliação com o Mercado Pago quando ainda não está `APROVADO` |
| POST | `/api/pagamentos/webhook` | Assinatura `x-signature` (HMAC-SHA256 do manifesto `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`) com `MERCADOPAGO_WEBHOOK_SECRET`. Sem cookie administrativo |
| GET | `/api/pagamentos/retorno` | Página informativa das `back_urls`; não lê nem altera nada |

Estas rotas são tratadas **antes** da sessão administrativa em `server.js`, somente para o prefixo `/api/pagamentos/`. Todas as demais rotas continuam exigindo sessão de administrador e a verificação de origem existente. Nenhum cabeçalho CORS é enviado: o app Android não precisa de CORS.

## Registro `pagamentos/{pagamentoId}`

`id`, `caronaId`, `solicitacaoId`, `passageiroUid`, `motoristaUid`, `valorBase`/`taxa`/`total` (R$) e `valorBaseCentavos`/`taxaCentavos`/`totalCentavos`, `taxaPercentual`, `moeda`, `ambiente` (`TESTE`), `status` (`PENDENTE`, `EM_PROCESSAMENTO`, `APROVADO`, `RECUSADO`, `CANCELADO`, `DIVERGENTE`), `mpPreferenceId`, `mpPaymentId`, `mpStatus`, `mpStatusDetail`, `mpUltimaAtualizacao`, `criadoEm`, `atualizadoEm`, `aprovadoEm`.

## Configuração

Defina as variáveis no `.env` local (ignorado pelo Git) ou no painel do serviço de hospedagem. Nunca coloque valores no repositório ou em `.env.example`.

| Variável | Uso |
| --- | --- |
| `MERCADOPAGO_ACCESS_TOKEN` | Access Token de **teste** da conta vendedora de teste (Suas integrações > Credenciais de teste) |
| `MERCADOPAGO_WEBHOOK_SECRET` | Assinatura secreta do webhook (Suas integrações > Webhooks) |
| `PUBLIC_BASE_URL` | URL pública HTTPS do backend, sem barra final, por exemplo a URL do Render |
| `MERCADOPAGO_CHECKOUT_URL` | Opcional: `init_point` (padrão) ou `sandbox_init_point` |
| `MERCADOPAGO_DEMO_PAYMENT_METHOD` | Demonstração sem split. Use `SALDO` para saldo fictício ou `CARTAO` para crédito de teste em uma parcela |
| `MERCADOPAGO_TEST_BUYER_IDS` | IDs numéricos de compradores de teste do Devsite, separados por vírgula |
| `MERCADOPAGO_TEST_SELLER_IDS` | IDs numéricos de vendedores de teste do Devsite, separados por vírgula |
| `MERCADOPAGO_REFUNDS_ENABLED` | `false` por padrão. Só use `true` após autorização para enviar devoluções de teste |
| `MERCADOPAGO_REFUND_PAYMENT_IDS` | Opcional. Restringe a execução aos IDs numéricos de pagamentos do Mercado Pago indicados, separados por vírgula |
| `FIREBASE_SERVICE_ACCOUNT_PATH` | Já usada pelo painel; o módulo reutiliza o mesmo Firebase Admin |

Sem `MERCADOPAGO_ACCESS_TOKEN` as rotas respondem 503. Sem `MERCADOPAGO_WEBHOOK_SECRET` o webhook responde 503 e nada é processado.

### URL de checkout

A API retorna `init_point` e `sandbox_init_point`. O servidor só entrega uma URL de domínio oficial quando ela contém o ID da preferência consultada. O Android abre uma Custom Tab. O modo de teste com split continua limitado a `sandbox_init_point` e identificado como split. A demonstração recomendada usa `init_point`, uma conta compradora de teste autorizada e o rótulo **Demonstração de pagamento sem split**. Erros da API registram apenas status HTTP e indicadores de validação, sem URL, credencial, referência ou corpo da resposta. [Checkout Pro em Android](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/mobile-integration/java-kotlin) · [Compras de teste](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/integration-test/test-purchases)

### Configuração única para a demonstração

Mantenha o SQLite, o vínculo OAuth, a chave de cifra, as credenciais e a URL do ngrok já configurados. No servidor de demonstração, configure uma vez:

```dotenv
MERCADOPAGO_SPLIT_ENABLED=false
MERCADOPAGO_DEMO_PAYMENT_METHOD=SALDO
MERCADOPAGO_CHECKOUT_URL=init_point
MERCADOPAGO_TEST_SELLER_IDS=3797087920
MERCADOPAGO_TEST_BUYER_IDS=3797087942
MERCADOPAGO_OAUTH_TEST_DRIVER_IDS=3796774566
MERCADOPAGO_SPLIT_TEST_BUYERS=<UID Firebase já configurado>:3797087942
MERCADOPAGO_REFUND_PAYMENT_IDS=
```

O modo de demonstração confirma o vendedor brasileiro de teste por `/users/me`. A captura só é conciliada para o comprador mapeado e para o meio configurado. Para usar cartão, selecione `CARTAO` e utilize o cartão oficial de teste em uma parcela. A demonstração usa o preço-base mais 25% e o vendedor de teste da plataforma. O repasse automático ao motorista pertence ao fluxo com split.

Habilite `MERCADOPAGO_REFUNDS_ENABLED=true` apenas no ambiente de demonstração autorizado. Deixe a lista de IDs vazia para processar toda a fila elegível. Se já existir checkout criado com split, a mudança de modo não cria outra tentativa em paralelo. O backend exige expiração e duas consultas sem cobrança antes da reemissão. A conciliação e os reembolsos anteriores continuam usando a credencial correspondente ao registro.

Para a conferência física, use uma sessão de navegador exclusiva para a conta compradora de teste. Confira primeiro o rótulo do modo e o total no Hitchhike, abra o checkout, volte sem pagar e confirme que retomar mantém a preferência. Prossiga apenas com saldo fictício ou cartão oficial de teste. [Contas de teste](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/test-accounts)

Para reconsultar uma cobrança divergente, use **Atualizar pagamento** no app como passageiro titular. O backend consulta `GET /v1/payments/{mpPaymentId}` com a credencial do servidor e confirma que a referência corresponde ao registro. Sem ID do Mercado Pago salvo, pesquisa pela referência. Isso funciona também após a partida ou a expiração da carona.

A vigência de preferências legadas é ajustada pela varredura após a publicação, mediante confirmação da referência e do coletor de teste. Ao cancelar ou expirar uma carona, o servidor encerra as preferências e mantém o acompanhamento das cobranças criadas anteriormente.

## Cancelamento, expiração e reembolso

O pagamento original mantém seu estado e identificador. Cancelamento antes do início e expiração depois dos 15 minutos registram, separadamente, a devolução por pagamento. O servidor acompanha pagamentos pendentes, e a aprovação tardia de uma cobrança elegível também entra na fila. As situações do reembolso são `REEMBOLSO_PENDENTE`, `REEMBOLSO_EM_PROCESSAMENTO`, `REEMBOLSADO` e `REEMBOLSO_FALHOU`.

A fila e o histórico de tentativas são persistidos no Firestore. O servidor verifica a carona, confirma o pagamento autenticado, valida as contas de teste, confere a titularidade do token e consulta devoluções existentes. Com split, usa a credencial OAuth do mesmo motorista registrado na preferência confirmada e exige ambiente de teste, comprador, recebedor e meio coincidentes. A chamada de reembolso reutiliza a chave de idempotência persistida antes do envio. O corpo vazio solicita o total quando ainda não existe devolução. Com uma devolução parcial confirmada, o pedido se limita ao saldo remanescente. O servidor só registra `REEMBOLSADO` quando a consulta autenticada confirma o total. Contas desconhecidas, valores divergentes ou alteração incerta do saldo exigem conferência. [API de reembolsos](https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-pro-preferences/create-refund/post)

O painel permite conferência e nova tentativa autenticada para falhas recuperáveis. O histórico administrativo registra a solicitação e o resultado e o histórico privado preserva cada tentativa. No split 1:1, o Mercado Pago devolve proporcionalmente as partes do vendedor e do marketplace. Saldo insuficiente do vendedor pode impedir a devolução integral. Nessa situação, o painel apresenta o montante já confirmado e a pendência para análise. Uma recusa definitiva ou dúvida sobre o valor exige intervenção administrativa. Se o provedor reutilizar a recusa para a mesma chave, confira o caso no painel do Mercado Pago antes de nova ação. [Reembolsos no split 1:1](https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace)

Para habilitar a fila automática de testes, mantenha `MERCADOPAGO_REFUND_PAYMENT_IDS` vazio e, após autorização, defina `MERCADOPAGO_REFUNDS_ENABLED=true`. A lista de pagamentos só é necessária para restringir uma operação excepcional. Pagamentos antigos sem reembolso agendado, cujo encerramento ocorreu antes desta funcionalidade, podem ser conferidos por esse mecanismo opcional.

Na carona paga, o backend exige pagamento aprovado por reserva aceita antes do início. O motorista pode remover individualmente uma reserva sem cobrança confirmada. Quando houver checkout emitido, o servidor exige expiração confirmada e conciliação sem cobrança antes da remoção. O pagamento aprovado e as cobranças ainda em conferência preservam a reserva. Se o provedor confirmar mais tarde uma cobrança de reserva já removida, o servidor agenda sua devolução separadamente e mantém a viagem e as demais reservas.

### Webhook em ambiente local

O Mercado Pago entrega notificações a uma URL pública HTTPS. `PUBLIC_BASE_URL` tem prioridade. Se ausente, o servidor usa a origem HTTPS de `MERCADOPAGO_REDIRECT_URI`, com caminho exato `/api/mercadopago/oauth/callback`, porta padrão e nenhuma credencial, parâmetro ou fragmento. Isso permite reutilizar o ngrok já configurado para OAuth nas notificações e URLs de retorno de novas preferências. Confira se o túnel encaminha ao backend local e se a URL do callback corresponde ao domínio ativo.

Sem uma base pública válida, o resultado é confirmado por `GET /api/pagamentos/:id/status`, mediante consulta autenticada ao Mercado Pago. O servidor continua escutando em `127.0.0.1`. A assinatura do webhook continua obrigatória e as preferências anteriores conservam as URLs já enviadas ao provedor.

Não há validação de data (`ts`) no webhook, para não rejeitar reenvios legítimos. A proteção contra replay vem da consulta obrigatória à API e da idempotência das atualizações.

## Split 1:1 (Mercado Pago) — estrutura em teste, DESLIGADA por padrão

O split fica desligado até a habilitação explícita no servidor. Os testes usam respostas simuladas.

Configuração proposta para a preparação, sem ativação:

```dotenv
MERCADOPAGO_SPLIT_ENABLED=false
MERCADOPAGO_SPLIT_TEST_METHOD=CARTAO
MERCADOPAGO_TARIFA_CARTAO_PERCENT=
MERCADOPAGO_SPLIT_SOMENTE_PIX=true
MERCADOPAGO_SPLIT_CHECKOUT_URL=sandbox_init_point
```

Preencha o percentual somente após confirmar a tarifa da conta do motorista. A escolha de `init_point` é explícita para a homologação posterior e mantém todas as verificações de ambiente e contas. As credenciais, os IDs autorizados e o mapeamento Firebase existentes são reutilizados. Nenhuma operação exige uma configuração por pagamento.

### Retomada do checkout

O status `PREFERENCIA_CRIADA` indica que existe um checkout sem cobrança confirmada. `PENDENTE` e `EM_PROCESSAMENTO` indicam uma cobrança registrada pelo provedor que ainda aguarda conclusão. `APROVADO` indica captura confirmada. A API também reconhece preferências de versões anteriores que foram gravadas como `PENDENTE` sem ID de pagamento.

O botão **Retomar checkout** chama a mesma rota de preferência. Se o Mercado Pago confirmar que a preferência continua vigente e que não há cobrança, a rota devolve a URL e o ID existentes com HTTP 200. Preferências novas valem até 15 minutos, limitadas ao horário da partida. Depois de uma expiração confirmada, **Verificar e tentar novamente** só cria uma nova preferência se o prazo da carona estiver aberto e as buscas por pagamentos e pedidos comerciais estiverem completas e sem cobranças. O servidor espera pelo menos um minuto depois da expiração para a propagação do resultado. Uma resposta imprecisa ou indisponível mantém o bloqueio para conferência.

### Modelo financeiro (em centavos)
- `valorBase` = quanto o motorista deseja receber. `taxa` = 25% do valor-base (meio para cima). `total` = base + taxa (o que o passageiro paga).
- `tarifaEstimada` é o percentual do meio escolhido aplicado ao total e arredondado para cima em centavos. Cada meio tem uma variável própria.
- `marketplace_fee` enviado ao Mercado Pago = `taxa − tarifaEstimada`. A tarifa do Mercado Pago é descontada do vendedor antes da comissão do marketplace. O Hitchhike absorve a tarifa estimada ao reduzir a própria comissão. [Integração de split 1:1](https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace)
- Se `taxa − tarifaEstimada < 1 centavo`, a cobrança é recusada (422).
- A conferência usa `fee_details` e `transaction_details.net_received_amount` da consulta autenticada. Registra `CONFERIDA` quando o total fecha, a comissão é a enviada na preferência e o motorista recebeu o valor-base. Qualquer diferença é registrada como `DIVERGENTE`. Se faltarem os campos necessários, a conferência fica `INDISPONIVEL` e pode ser completada por outro webhook ou consulta do passageiro. O status de captura do pagamento é preservado.

### OAuth do motorista
- `POST /api/mercadopago/oauth/iniciar` (Bearer Firebase) → `{ authUrl }`, com `state` aleatório, hash no SQLite, uso único e validade de 10 min.
- Modo padrão (`MERCADOPAGO_OAUTH_TEST_MODE=SANDBOX`): `GET /api/mercadopago/oauth/callback` troca o código com `test_token=true`. Aceita `live_mode: false` ou a ausência do campo com token `TEST-`. Em ambos os casos, o `user_id` precisa estar em `MERCADOPAGO_OAUTH_TEST_DRIVER_IDS` e coincidir com o titular de `GET /users/me`.
- Modo homologação por contas fictícias (`MERCADOPAGO_OAUTH_TEST_MODE=CONTAS_FICTICIAS`): exige aplicação criada dentro de uma conta Marketplace fictícia listada em `MERCADOPAGO_TEST_MARKETPLACE_IDS`, comprovada por `client_credentials` + `GET /users/me` (`site_id=MLB` e tag `test_user`). Troca o código sem `test_token=true` (token `APP_USR-`), confirma que o motorista é `test_user` brasileiro distinto do Marketplace e grava `client_id`, `modo_teste` e `marketplace_id` no SQLite para nunca reutilizar tokens de outra aplicação.
- `GET /api/mercadopago/oauth/status` retorna `{ vinculado, autorizacaoEmAndamento, splitAtivo }`. O Android consulta o estado ao retornar do navegador. `POST /api/mercadopago/oauth/desvincular` remove o vínculo e invalida autorizações abertas.
- Os tokens e o refresh token rotativo ficam cifrados com AES-256-GCM no SQLite. A renovação usa o grant original e revalida o modo de teste, a aplicação/Marketplace (quando em `CONTAS_FICTICIAS`) e o mesmo titular antes de salvar as novas credenciais. As mensagens do callback e os logs usam motivos fixos e omitem códigos OAuth, tokens, segredos e dados de perfil.
- A recuperação de uma conta exige `sandbox_verificado=1`, titular na lista OAuth autorizada e compatibilidade com o `client_id` e modo de teste ativos. Na conciliação do split, `live_mode=true` só é aceito em registros criados sob `CONTAS_FICTICIAS` com isolamento fictício confirmado para as três contas distintas (Marketplace, motorista e comprador) e meio exclusivo `account_money` (`SALDO`). Em qualquer outro cenário de split, `live_mode=false` continua obrigatório.
- Para habilitar o vínculo de demonstração, configure `MERCADOPAGO_OAUTH_TEST_DRIVER_IDS` no servidor com os User IDs de motoristas de teste, separados por vírgula. O vínculo funciona com `MERCADOPAGO_SPLIT_ENABLED=false`. Registros OAuth anteriores vinculados a outra aplicação ou modo de teste permanecem isolados e exigem nova autorização.

### Primeiro teste de split

1. Preserve o SQLite e as variáveis do OAuth já configuradas (`MERCADOPAGO_CLIENT_ID`, `MERCADOPAGO_CLIENT_SECRET`, `MERCADOPAGO_REDIRECT_URI` e `MERCADOPAGO_TOKEN_KEY`). Mantenha `3796774566` em `MERCADOPAGO_OAUTH_TEST_DRIVER_IDS` e confirme o vínculo existente no Android.
2. Inclua o comprador de teste `3797087942` em `MERCADOPAGO_TEST_BUYER_IDS` e defina `MERCADOPAGO_SPLIT_TEST_BUYERS=<UID Firebase do passageiro>:3797087942`. Para mais compradores, separe os pares por vírgula. O servidor autentica o passageiro e valida esse mapeamento antes de solicitar a preferência. A sessão Mercado Pago escolhida pelo usuário no checkout é identificada depois, no campo `payer.id` da consulta autenticada.
3. Prepare `MERCADOPAGO_SPLIT_TEST_METHOD=CARTAO` e confirme a tarifa de crédito à vista da conta do motorista em **Seu negócio → Custos → Checkouts** antes de preencher `MERCADOPAGO_TARIFA_CARTAO_PERCENT`. A ausência do percentual bloqueia a criação. Informe zero somente com tarifa zero confirmada. A tarifa Pix e os 5% experimentais de saldo não são utilizados no cálculo do cartão. [Taxas e prazos do Checkout Mercado Pago](https://www.mercadopago.com.br/ferramentas-para-vender/check-out)
4. Para notificações automáticas, configure `PUBLIC_BASE_URL` com a URL pública HTTPS e `MERCADOPAGO_WEBHOOK_SECRET` com o segredo já usado pelo backend. O webhook exige assinatura e referência da preferência em `?pid=`. Se o provedor omitir esse parâmetro, o passageiro pode conciliar por **Atualizar status do pagamento**, usando a consulta autenticada com o token do motorista.
5. Nesta etapa de preparação, mantenha `MERCADOPAGO_SPLIT_ENABLED=false`. A habilitação pertence ao teste externo autorizado posterior. A preferência exige conta OAuth verificada e confirmação de referência, recebedor, comissão e vigência. `MERCADOPAGO_SPLIT_CHECKOUT_URL` aceita `sandbox_init_point` (padrão preservado) ou `init_point`. A URL deve usar HTTPS, domínio oficial, porta padrão, nenhuma credencial embutida e o ID correto da preferência. Cada preferência nova persiste a escolha em `splitCheckoutUrl`, utilizada também na retomada. Registros anteriores sem esse campo usam a configuração atual ou o padrão. `MERCADOPAGO_CHECKOUT_URL` continua aplicável ao fluxo sem split.
6. Abra o checkout com a conta compradora de teste e use o cartão fictício em uma parcela, com cenário APRO, conforme o roteiro abaixo. A conciliação exige o meio configurado naquela preferência, `live_mode: false` e os dois IDs esperados. Um resultado `live_mode=true` continuará divergente nesta etapa. A abertura por `init_point` não muda essa validação. [Meios de pagamento](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/additional-settings/payment-methods) · [Compras de teste](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/integration-test/test-purchases)
7. Confira no painel a titularidade da aplicação OAuth que receberá a comissão, a disponibilidade de saldo fictício e a tarifa do motorista. No teste posterior, confira a comissão e o valor líquido recebido. O cálculo protege a base na estimativa, e a consulta autenticada verifica o repasse efetivo. Uma tarifa efetiva diferente da estimativa pode gerar divergência. Os registros de split já emitidos continuam usando a credencial do motorista para conciliação.

### Painel administrativo
Página **Pagamentos (teste)** (`GET /api/pagamentos-admin`, só com sessão administrativa): mostra valores cobrados, estimativa (tarifa e comissão enviada) e valores conferidos na API em colunas separadas. Não expõe UIDs nem tokens.

### Pendências para homologação

Conforme confirmação do suporte Mercado Pago fornecida pela equipe, o teste usa três contas (Marketplace `3887138532`, motorista `3796774566` e comprador `3797087942`) e dispensa um vínculo separado do Marketplace à aplicação. O fluxo é criar a preferência com o OAuth do motorista, enviar `marketplace_fee` e abrir `init_point`. A aplicação autorizada é `5816274879284539`. O recebimento da comissão na conta Marketplace será conferido no extrato durante a homologação.

Antes de um teste externo, confirme a conta beneficiária da comissão, a tarifa aplicável ao motorista e o comportamento de `live_mode` no fluxo escolhido. Nesta integração, split com `live_mode=true` continua divergente. Os testes automatizados cobrem a escolha do OAuth de diferentes motoristas e a distribuição de diferentes valores, com saldo fictício e respostas simuladas. A confirmação dos recebimentos nos dois extratos depende da homologação no provedor.

O Pix é o único meio previsto para a versão final. A API Payments documenta Pix por QR Code e código copiável, com expiração mínima configurável de 30 minutos. O guia do split 1:1 documenta a comissão no Checkout Transparente e restringe transferências de instituições externas. As referências não confirmam a combinação de Pix, `application_fee` e teste integral sem dinheiro real com o OAuth sandbox existente. O Checkout Pro permanece como integração de teste enquanto faltar essa confirmação. [Pix na API Payments](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-payments/integration-configuration/integrate-pix) · [Integração de split 1:1](https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace)

Para homologar, confirme com o provedor o fluxo Pix no sandbox, a comissão, os repasses e o reembolso com split. CARTAO e SALDO são opções de teste, cada uma com sua tarifa. A proteção contra operações reais deve permanecer ativa durante a demonstração.

### Execução manual do teste com cartão fictício em uma parcela

Conforme orientação do suporte fornecida pela equipe, a próxima homologação usa cartão fictício com cenário APRO. A compatibilidade de saldo com OAuth sandbox permanece pendente. Configure no ambiente de teste:

```dotenv
MERCADOPAGO_SPLIT_ENABLED=true
MERCADOPAGO_SPLIT_TEST_METHOD=CARTAO
MERCADOPAGO_SPLIT_CHECKOUT_URL=init_point
MERCADOPAGO_SPLIT_SOMENTE_PIX=true
MERCADOPAGO_TARIFA_CARTAO_PERCENT=
```

Preencha a tarifa específica do cartão de crédito à vista, confirmada para a conta do motorista. O campo vazio bloqueia a criação. Os 5% usados experimentalmente para saldo não são transferidos para cartão. Mantenha as credenciais OAuth, a chave de cifra, o vínculo existente, as listas autorizadas e o mapeamento Firebase. O ID Marketplace não substitui o Client ID, o token OAuth ou o vendedor original nas variáveis existentes. Reinicie o backend local após editar o ambiente e confira se o ngrok continua apontando para ele.

Configure `MERCADOPAGO_WEBHOOK_SECRET` com a assinatura secreta da aplicação para receber notificações automáticas. Sem essa configuração, o webhook responde 503 e o passageiro precisa usar **Atualizar status do pagamento**, que consulta o provedor com autenticação.

No aplicativo, utilize uma carona com saída futura, motorista vinculado e solicitação aceita do passageiro mapeado. Abra uma nova preferência em modo **Checkout de teste com split** e entre com o comprador de teste autorizado. Preferências anteriores conservam seu meio de pagamento. Para emitir a tentativa de cartão de uma reserva que já tem checkout, aguarde a expiração e a conciliação da tentativa anterior.

Utilize o cartão Mastercard fictício `5480 8328 0103 3311`, CVV `123`, validade `11/30`, titular `APRO` e CPF de teste `12345678909`. Escolha uma parcela. Esses dados e o cenário aprovado estão na documentação oficial do Checkout Pro. Se a sessão do navegador estiver em outra conta, utilize uma sessão exclusiva do comprador de teste. [Compras de teste](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/integration-test/test-purchases)

A preferência envia `installments=1` e `default_installments=1`. A conciliação exige `payment_type_id=credit_card`, `installments=1`, `live_mode=false`, comprador e recebedor esperados, valor e moeda corretos. As credenciais vêm do OAuth sandbox verificado e os registros são criados em ambiente `TESTE`. O cartão é uma exceção exclusiva da homologação; `MERCADOPAGO_SPLIT_SOMENTE_PIX=true` permanece ativo e os parâmetros de precificação Pix são preservados. Esta etapa não habilita pagamentos de produção.

Confira os extratos das contas de teste motorista e Marketplace, a captura autenticada e a conferência de repasses no painel Hitchhike. O total continua base mais 25%, e a comissão enviada é esse acréscimo menos a tarifa estimada do cartão. O recebimento integral da base pelo motorista exige que a tarifa efetiva corresponda ao cálculo configurado. O estado `DIVERGENTE` exige consulta da causa antes de outra cobrança. Pix permanece reservado à versão definitiva e sua homologação está pendente.

---

## Operação em Produção (Mercado Pago Real — Checkout Pro + Pix Exclusivo + Split 1:1 + Reembolso Automático)

A configuração de produção é **totalmente separada** da demonstração de teste e está documentada em [admin/.env.production.example](../.env.production.example). Por padrão (`MERCADOPAGO_AMBIENTE` ausente ou `TESTE`), o servidor preserva integralmente o modo de demonstração existente.

### Pré-requisitos oficiais do Mercado Pago para produção
1. **Conta real proprietária do Marketplace (KYC nível 6, `site_id=MLB`, sem tag `test_user`):**
   - Criar uma aplicação do tipo **Marketplace** no painel Mercado Pago Developers da conta **real** da plataforma (nunca reutilizar a aplicação da conta fictícia `3887138532`).
   - Ativar as **Credenciais de produção** (`MERCADOPAGO_CLIENT_ID`, `MERCADOPAGO_CLIENT_SECRET`), informar o ID numérico real em `MERCADOPAGO_MARKETPLACE_ID` e habilitar as permissões OAuth (`read`, `write`, `offline_access`).
2. **Contas reais dos motoristas (KYC nível 6, `site_id=MLB`, sem tag `test_user`):**
   - Cada motorista autoriza o aplicativo via OAuth (`POST /api/mercadopago/oauth/iniciar`). O servidor rejeita automaticamente contas fictícias (`test_user`), tokens `TEST-` ou `live_mode=false`, e tokens pertencentes à conta do Marketplace.
   - Os tokens cifrados no SQLite são isolados por `modo_teste='PRODUCAO'`, `client_id` e `marketplace_id`: tokens da demonstração jamais são reutilizados em produção e vice-versa.
3. **URL HTTPS, Redirect URI e Webhook em Modo de produção:**
   - Cadastrar `https://<dominio-producao>/api/mercadopago/oauth/callback` em **URLs de redirecionamento**.
   - Cadastrar `https://<dominio-producao>/api/pagamentos/webhook` em **Webhooks → Modo de produção** com o evento **Pagamentos** marcado e salvar a **Assinatura secreta** em `MERCADOPAGO_WEBHOOK_SECRET`.
4. **Pix exclusivo e tarifa confirmada:**
   - Em `MERCADOPAGO_AMBIENTE=PRODUCAO`, o backend exige obrigatoriamente `MERCADOPAGO_SPLIT_ENABLED=true`, `MERCADOPAGO_SPLIT_TEST_METHOD=PIX`, `MERCADOPAGO_SPLIT_SOMENTE_PIX=true`, `MERCADOPAGO_SPLIT_CHECKOUT_URL=init_point`, `PUBLIC_BASE_URL` HTTPS e `MERCADOPAGO_TARIFA_PIX_PERCENT` confirmado no painel (*Seu negócio → Custos → Checkouts*, tipicamente `0.99`).
   - Como o Checkout Pro não permite excluir `account_money` na preferência, a conciliação bloqueia qualquer pagamento cujo `payment_method_id` não seja `pix` (marcando `DIVERGENTE`).
   - Qualquer variável de contas fictícias (`MERCADOPAGO_TEST_*`, `MERCADOPAGO_OAUTH_TEST_DRIVER_IDS`, `MERCADOPAGO_SPLIT_TEST_BUYERS`, `MERCADOPAGO_DEMO_PAYMENT_METHOD`) bloqueia a operação em produção (`HTTP 503`).
5. **Reembolso automático via API (`POST /v1/payments/{id}/refunds`):**
   - Com `MERCADOPAGO_REFUNDS_ENABLED=true`, o cancelamento ou expiração da carona agenda e executa o estorno integral usando o token OAuth `APP_USR-` real do motorista, chave única `X-Idempotency-Key` e o cabeçalho oficial de contingência Pix **`X-Render-In-Process-Refunds: true`**.
   - Respostas `in_process` permanecem em `REEMBOLSO_EM_PROCESSAMENTO` até confirmação via `GET /v1/payments/{id}/refunds` (`approved`), sem duplicar solicitações.
