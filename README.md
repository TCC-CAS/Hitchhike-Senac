# Hitchhike — Caronas Universitárias Seguras

**Projeto de Trabalho de Conclusão de Curso — Bacharelado em Sistemas de Informação | Centro Universitário Senac**

O Hitchhike é uma plataforma de mobilidade universitária que conecta estudantes interessados em compartilhar caronas, promovendo uma alternativa de deslocamento mais acessível, colaborativa e segura.

O projeto foi desenvolvido com foco na comunidade acadêmica do Senac Santo Amaro, utilizando autenticação institucional e mecanismos de segurança para proporcionar maior confiança entre motoristas e passageiros.

## Sobre o projeto

A proposta busca facilitar o deslocamento dos estudantes entre a instituição de ensino, estações de transporte público e outros pontos de interesse, incentivando o compartilhamento de veículos e contribuindo para a redução de deslocamentos individuais.

A plataforma é composta por duas partes integradas:

- **Aplicativo Android:** ambiente utilizado pelos estudantes para acessar as funcionalidades de caronas.
- **Painel administrativo:** ambiente responsável pelo gerenciamento, acompanhamento e validação de informações dos usuários.

## Funcionalidades

### Aplicativo Android
- Cadastro e autenticação com e-mail institucional.
- Verificação de e-mail e recuperação de senha.
- Gerenciamento de perfil de usuário.
- Cadastro e gerenciamento de caronas.
- Solicitação e gerenciamento de vagas.
- Controle de disponibilidade de vagas.
- Visualização de rotas e paradas intermediárias.
- Avaliações e sistema de reputação.
- Validação de elegibilidade para motoristas.
- Integração com Firebase.

### Painel administrativo
- Gerenciamento de usuários e motoristas.
- Recebimento e validação de documentos de CNH.
- Pré-análise documental com OCR.
- Controle de validade e renovação da CNH.
- Gerenciamento do ciclo de vida das caronas.
- Controle de solicitações e reputação.
- Integração com Firebase e Mercado Pago.

## Segurança

A segurança é um dos pilares do Hitchhike.

Entre os mecanismos implementados estão:

- Autenticação por e-mail institucional.
- Verificação de e-mail.
- Proteção de dados pessoais.
- Armazenamento protegido de documentos de CNH.
- Validação administrativa de motoristas.
- Verificação de elegibilidade e validade da CNH.
- Regras de segurança do Cloud Firestore.
- Testes automatizados de autorização e integridade.

## Tecnologias utilizadas

| Área | Tecnologias |
|---|---|
| Aplicativo | Kotlin, Android Studio |
| Arquitetura | MVVM, Clean Architecture |
| Banco local | Room |
| Backend | Node.js |
| Banco em nuvem | Firebase Firestore |
| Autenticação | Firebase Authentication |
| Documentos | OCR e processamento de PDF |
| Pagamentos | Mercado Pago |
| Testes | JUnit, Node.js Test Runner, Firebase Emulator |
| Versionamento | Git e GitHub |

## Estrutura do repositório

```text
Hitchhike-Senac/
│
├── app/                  # Aplicativo Android
│
├── admin/                # Backend e painel administrativo
│
├── site/                 # Página pública de download do APK
│
├── docs/                 # Trabalho final e documentação técnica
│
├── gradle/               # Configurações do Gradle
│
├── README.md             # Documentação principal
│
├── build.gradle.kts      # Configuração do projeto
├── settings.gradle.kts   # Configuração dos módulos
└── gradlew               # Gradle Wrapper
```

O [trabalho final em Word e PDF](docs/trabalho-final/) está disponível em `docs/trabalho-final/`. A [página pública de download](https://hitchhike-9568f.web.app/#download) oferece o APK de demonstração com pagamentos fictícios.

## Como executar

### Aplicativo Android

1. Instale o Android Studio.
2. Clone este repositório.
3. Configure o projeto Firebase e o arquivo `google-services.json` localmente.
4. Abra o projeto no Android Studio.
5. Aguarde a sincronização do Gradle.
6. Execute o aplicativo em um dispositivo ou emulador Android.

### Backend administrativo

1. Instale o Node.js (versão 24 LTS).
2. Acesse a pasta `admin/`.
3. Instale as dependências com `npm ci`.
4. Configure as variáveis de ambiente conforme o arquivo `admin/.env.example`.
5. Execute os testes com `npm test`.
6. Inicie o servidor com `npm start`.

## Deployment (Implantação do Projeto)

O Hitchhike é composto por três frentes integradas de implantação: **Backend + Painel Administrativo (Railway/Docker)**, **Firebase (Authentication e Cloud Firestore)** e **Aplicativo Android (APK assinado)**. Nenhum segredo, chave privada ou banco de dados é versionado no Git.

### 1. Backend e Painel Administrativo (Railway + Docker)

O backend (`admin/`) é empacotado via `admin/Dockerfile` (base `node:24-bookworm-slim` com dependências de OCR/PDF) e implantado no **Railway** com volume persistente montado em `/data`.

1. **Pré-requisitos:** conta no Railway, CLI instalada (`npm i -g @railway/cli`) e serviço vinculado à pasta `admin/` com um volume persistente montado em `/data`.
2. **Variáveis de ambiente obrigatórias** (consulte `admin/.env.example` para demonstração e `admin/.env.production.example` para produção):
   - **Servidor e persistência:** `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=3000`, `DB_PATH=/data/admin.sqlite`, `CNH_STORAGE_DIR=/data/cnh_pdfs`, `HITCHHIKE_BACKGROUND_ENABLED=true`.
   - **Firebase Admin:** `FIREBASE_SERVICE_ACCOUNT_JSON` (JSON da conta de serviço definido apenas nos segredos do Railway) e `FIREBASE_PROJECT_ID` (quando em projeto exclusivo de produção).
   - **Criptografia (AES-256-GCM):** `CNH_STORAGE_KEY` e `MERCADOPAGO_TOKEN_KEY` (chaves exclusivas de 32 bytes / 64 caracteres hexadecimais geradas com `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`).
   - **Mercado Pago (Checkout Pro + Split 1:1 + OAuth + Webhooks):** `MERCADOPAGO_AMBIENTE` (`TESTE` ou `PRODUCAO`), `MERCADOPAGO_SPLIT_ENABLED`, `MERCADOPAGO_CLIENT_ID`, `MERCADOPAGO_CLIENT_SECRET`, `MERCADOPAGO_REDIRECT_URI`, `MERCADOPAGO_WEBHOOK_SECRET`, `PUBLIC_BASE_URL`, `MERCADOPAGO_TARIFA_PIX_PERCENT` (em produção) e `MERCADOPAGO_REFUNDS_ENABLED=true`.
3. **Execução do deploy:**
   ```bash
   cd admin
   npm test
   railway up --ci
   ```
4. **Verificação pós-deploy:**
   - Healthcheck: `GET https://<dominio-railway>/healthz` → `200 {"ok":true}`.
   - Painel administrativo: `https://<dominio-railway>/` (protegido por sessão administrativa).
   - Página de distribuição do APK: `https://<dominio-railway>/download`.

### 2. Firebase (Authentication e Cloud Firestore)

1. Crie/configure o projeto no Firebase Console com **Authentication (E-mail/Senha)** e **Cloud Firestore** ativos.
2. Publique as regras de segurança e índices do Firestore:
   ```bash
   firebase deploy --only firestore:rules,firestore:indexes --project <PROJECT_ID>
   ```
3. Gere a chave da conta de serviço (*Configurações do projeto → Contas de serviço*) e cadastre-a exclusivamente como segredo (`FIREBASE_SERVICE_ACCOUNT_JSON`) no Railway.
4. Para o aplicativo Android, baixe o arquivo `google-services.json` do projeto correspondente e coloque-o localmente em `app/google-services.json` (ou `app/src/producao/google-services.json` para a variante de produção).

### 3. Mercado Pago (OAuth e Webhooks)

1. No painel **Mercado Pago Developers**, cadastre na aplicação:
   - **URL de redirecionamento OAuth:** `https://<dominio-railway>/api/mercadopago/oauth/callback` com permissões `read`, `write` e `offline_access`.
   - **Webhook (Modo de produção):** `https://<dominio-railway>/api/pagamentos/webhook` assinado com o evento **Pagamentos**.
2. Copie a **Assinatura secreta** para `MERCADOPAGO_WEBHOOK_SECRET` no Railway (validação estrita em HMAC-SHA256) e valide o recebimento com **Simular notificação** (`200 OK`).

### 4. Aplicativo Android (Compilação e Distribuição do APK)

1. **Pré-requisitos:** JDK 21 (ex.: Android Studio JBR), Android SDK 36 e arquivo `local.properties` configurado localmente com:
   ```properties
   sdk.dir=<caminho-do-android-sdk>
   hitchhike.pagamentosBaseUrl=https://<dominio-railway>
   ```
2. **Compilação do APK:**
   ```bash
   # Variante de demonstração
   ./gradlew assembleDebug

   # Variante de produção
   ./gradlew assembleProducao
   ```
3. **Saída e verificação de assinatura:**
   - APKs gerados em `app/build/outputs/apk/debug/app-debug.apk` e `app/build/outputs/apk/producao/app-producao.apk`.
   - Conferência de integridade/assinatura: `apksigner verify --print-certs <caminho-do-apk>`.

### 5. Ambientes implantados

- **Backend e Painel Administrativo (Demonstração TCC):** `https://hitchihikeadm.up.railway.app`
- **Backend e Painel Administrativo (Produção isolada):** `https://hitchhike-producao-production.up.railway.app`
- **Site institucional (Firebase Hosting):** `https://hitchhike-9568f.web.app`

## Objetivo acadêmico

Este projeto foi desenvolvido como Trabalho de Conclusão de Curso do Bacharelado em Sistemas de Informação do Centro Universitário Senac.

A proposta está alinhada aos Objetivos de Desenvolvimento Sustentável (ODS), especialmente ao ODS 11 — Cidades e Comunidades Sustentáveis — e ao ODS 13 — Ação Contra a Mudança Global do Clima.

---

**Hitchhike — Compartilhando caminhos, conectando pessoas.**
