# Migração do backend Hitchhike para o Railway

Criar o serviço a partir de `TCC-CAS/Hitchhike-Senac`, com raiz `/admin`. Selecione `/admin/railway.json` como caminho da configuração e monte um volume em `/data`. Use uma réplica. Node 24, Poppler não é necessário, pois a leitura usa PDF.js, Canvas e Tesseract.js com dados em português incluídos no npm. A imagem inclui fontes do sistema.

Para uma primeira validação isolada, iniciar com `HITCHHIKE_REQUIRE_RESTORED_DB=false`, `DB_PATH=/data/piloto.sqlite` e `CNH_STORAGE_DIR=/data/piloto-cnh`. Usar dados sintéticos, sem segredos de Firebase ou Mercado Pago do ambiente atual. `/healthz` responde pela aplicação e SQLite, independentemente do OCR e das integrações.

Na janela de migração, pausar gravações no painel, uploads de CNH e fluxos de pagamento e OAuth. A cópia dos documentos e o SQLite precisam representar o mesmo estado. Deixe o túnel configurado para reversão e combine como drenar os callbacks e preferências que já apontam para o ngrok. Antes da cópia final, pause as rotinas automáticas do backend local, inclusive a renovação de tokens. No computador de origem, execute com Node 24:

```
node scripts/backup-migracao.mjs "<SQLite existente>" "<pasta de CNHs>" "<pasta nova fora do Git e da sincronização de arquivos>"
```

O script usa o backup próprio do SQLite, que inclui transações confirmadas presentes no WAL. Copie `admin.sqlite` e `cnh_pdfs` por um canal autenticado para o volume. Nunca coloque os arquivos ou chaves no GitHub. Restaure antes de iniciar o backend definitivo e confira integridade, contagens, login, leitura de CNH e um vínculo OAuth existente. Mantenha cópia de recuperação separada.

Use os mesmos valores de `CNH_STORAGE_KEY` e `MERCADOPAGO_TOKEN_KEY`. Mantenha o mesmo projeto Firebase e a mesma aplicação Mercado Pago. Configure os valores no Railway, preservando as opções atuais do `.env`. Configure o Firebase em `FIREBASE_SERVICE_ACCOUNT_JSON` como segredo. O código também suporta o caminho de arquivo original. Em produção defina `DB_PATH=/data/admin.sqlite`, `CNH_STORAGE_DIR=/data/cnh_pdfs` e `HITCHHIKE_REQUIRE_RESTORED_DB=true`. O Dockerfile usa esses padrões.

Com o domínio final, use `PUBLIC_BASE_URL=https://<domínio Railway>`, `MERCADOPAGO_REDIRECT_URI=https://<domínio Railway>/api/mercadopago/oauth/callback` e configure no Mercado Pago o webhook `https://<domínio Railway>/api/pagamentos/webhook`. O código adiciona `pid` quando necessário para split. Verifique as preferências pendentes com URL antiga e preserve os parâmetros de assinatura ao planejar a transição. Habilite `HITCHHIKE_BACKGROUND_ENABLED=true` somente no backend escolhido como ativo.

Ajuste `hitchhike.pagamentosBaseUrl` no `local.properties` do Android. Gere a versão com o `google-services.json` do projeto atual e a mesma chave de assinatura usada para distribuir o APK anterior. Teste instalação como atualização, login institucional, operações de carona, envio e leitura de CNH, painel, OCR, OAuth, pagamento de teste, callback, webhook e persistência após reinício. Mantenha o ngrok até as verificações terminarem. Se houver gravações no Railway depois da virada, faça uma nova cópia consistente antes de voltar ao servidor local, pois a cópia anterior pode conter tokens OAuth vencidos ou já substituídos.
