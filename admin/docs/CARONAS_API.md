# API de ciclo de vida, avaliações e reputação (Hitchhike)

Contrato entre o backend (`caronasApi.js`) e o aplicativo Android. O backend usa o Firebase Admin SDK;
**o aplicativo não grava mais** em `caronas` (após a criação), `solicitacoes_caronas` (após a criação),
`avaliacoes` nem `nomes_abreviados` — as regras do Firestore bloqueiam essas escritas.

Autenticação: `Authorization: Bearer <Firebase ID Token>` (e-mail institucional verificado, perfil `ATIVO`).
Mesma base URL do módulo de pagamentos (`BuildConfig.PAGAMENTOS_BASE_URL`). Respostas `application/json`, `Cache-Control: no-store`.
Erros: `{ "error": "mensagem em português", "codigo": "CODIGO_ESTAVEL" }` com HTTP 400/401/403/404/409/429/503.

## Estados da carona (`caronas/{id}.status`, gravado só pelo backend após a criação)

`ABERTA` → `LOTADA` (todas as vagas aceitas) → `EM_ANDAMENTO` (motorista iniciou) → `CONCLUIDA` (motorista concluiu).
`CANCELADA` (motorista informou o motivo antes de iniciar e antes do término da tolerância). `EXPIRADA` (carona sem início após a tolerância de 15 minutos). Ambos os estados encerram novas solicitações e cobranças e preservam o histórico dos participantes e a conciliação financeira.
Transições retroativas são recusadas. Estados finais: `CONCLUIDA`, `CANCELADA`, `EXPIRADA`.

**`statusExibicao`** (calculado no servidor e espelhado no app para listas), dado `status`, `saida`, `agora`:

* `CANCELADA`, `CONCLUIDA`: iguais.
* `EM_ANDAMENTO`: mantém o estado até a conclusão.
* `ABERTA`/`LOTADA`: se `agora >= saida` → `AGUARDANDO_INICIO` até a decisão de expiração no servidor.
  senão `LOTADA` (se `status == LOTADA` ou `vagasDisponiveis <= 0`) ou `ABERTA`.
* Registros antigos (sem campos de ciclo de vida) seguem a mesma regra: nunca viram `CONCLUIDA` automaticamente.

Campos novos em `caronas/{id}` (somente leitura no app; timestamps do servidor): `iniciadaEm`, `concluidaEm`, `canceladaEm`,
`canceladaPor`, `expiradaEm`, `ultimaSolicitacaoAceitaId`.

Campos novos em `solicitacoes_caronas/{caronaId}_{passageiroUid}`: `status` ∈ `PENDENTE|ACEITA|RECUSADA|CANCELADA`,
`aceitaEm`, `participacaoConfirmadaEm`, `conclusaoConfirmadaEm`, `statusAnterior` (quando cancelada pela carona).
Participante **elegível** = `ACEITA` + `participacaoConfirmadaEm` + `conclusaoConfirmadaEm` com a carona `CONCLUIDA`.

## Endpoints

| Método e caminho | Quem | Efeito |
|---|---|---|
| `POST /api/caronas/{caronaId}/solicitacoes/{passageiroUid}/aceitar` | motorista dono, CNH vigente | Aceita e decrementa 1 vaga numa transação (`LOTADA` na última). `200 {status:"ACEITA", vagasDisponiveis, caronaStatus}` |
| `POST /api/caronas/{caronaId}/solicitacoes/{passageiroUid}/recusar` | motorista dono | `PENDENTE → RECUSADA`. `200 {status:"RECUSADA"}` |
| `POST /api/caronas/{caronaId}/iniciar` | motorista dono, CNH vigente | Só entre `saida − 30 min` e o prazo, com ≥ 1 passageiro aceito. `200 {status:"EM_ANDAMENTO", iniciadaEm}` |
| `POST /api/caronas/{caronaId}/concluir` | motorista dono | Só a partir de `EM_ANDAMENTO`. `200 {status:"CONCLUIDA", concluidaEm}` |
| `POST /api/caronas/{caronaId}/cancelar` | motorista dono | Corpo `{"motivo":"..."}` com 5 a 300 caracteres. Só `ABERTA`/`LOTADA`, antes do início. `200 {status:"CANCELADA", solicitacoesCanceladas}` |
| `POST /api/caronas/{caronaId}/participacao/confirmar` | passageiro aceito | Só com a carona `EM_ANDAMENTO`. `200 {participacaoConfirmadaEm}` |
| `POST /api/caronas/{caronaId}/conclusao/confirmar` | passageiro aceito | Só com a carona `CONCLUIDA` e participação confirmada, até 14 dias. `200 {conclusaoConfirmadaEm}` |
| `GET /api/caronas/{caronaId}/situacao` | qualquer usuário autenticado | Estado e ações permitidas para quem consulta (abaixo) |
| `POST /api/caronas/situacoes` `{ids:[...≤30]}` | qualquer | `{situacoes:{<id>:{statusExibicao,papel,acoes}}}` (sem veículo) |
| `GET /api/caronas/{caronaId}/participantes` | participante elegível (ou motorista com ≥ 1 elegível) | Histórico compartilhado (abaixo) |
| `POST /api/avaliacoes` `{caronaId, avaliadoUid, nota, comentario?}` | participante elegível | `201 {revelada:boolean}` |
| `GET /api/reputacao/{uid}/avaliacoes` | usuário autenticado | Lista anônima de notas e comentários já publicados. Use `minha` para o próprio perfil |
| `POST /api/caronas/{caronaId}/solicitacoes/{uid}/remover-nao-paga` | motorista dono | Cancela apenas essa reserva aceita da carona paga e devolve a vaga após verificar que não há cobrança em aberto |
| `POST /api/caronas/{caronaId}/denuncias` `{denunciadoUid,categoria,descricao}` | motorista e passageiro com reserva aceita em carona concluída | `201 {id,status}` |
| `POST /api/reputacao/consultar` `{uids:[...≤30]}` | qualquer | Reputação agregada, sem identidade |
| `GET /api/reputacao/minha` | o próprio | Reputação e contagens de viagens do usuário |

Códigos de erro estáveis (`codigo`): `CARONA_INEXISTENTE`, `NAO_EH_MOTORISTA`, `NAO_EH_PASSAGEIRO_ACEITO`, `TRANSICAO_INVALIDA`,
`SEM_VAGAS`, `CARONA_VENCIDA`, `MOTORISTA_NAO_APTO`, `FORA_DA_JANELA`, `SEM_PASSAGEIROS`, `MOTIVO_INVALIDO`,
`CHECKOUT_ABERTO`, `JA_CONFIRMADO`, `NAO_ELEGIVEL`, `AVALIACAO_DUPLICADA`, `AUTOAVALIACAO`,
`PAR_INVALIDO`, `NOTA_INVALIDA`, `LIMITE_REQUISICOES`.

### `GET /api/caronas/{id}/situacao`

```json
{
  "caronaId": "abc",
  "statusExibicao": "EM_ANDAMENTO",
  "papel": "MOTORISTA | PASSAGEIRO | NENHUM",
  "acoes": {
    "iniciar": false, "concluir": true, "cancelar": false,
    "confirmarParticipacao": false, "confirmarConclusao": false, "avaliar": false
  },
  "bloqueios": { "iniciar": "texto opcional explicando" },
  "minhaSolicitacao": { "status": "ACEITA", "participacaoConfirmadaEm": "ISO|null", "conclusaoConfirmadaEm": "ISO|null" },
  "veiculo": { "modelo": "...", "cor": "...", "placa": "..." },
  "motorista": { "media": 4.8, "quantidade": 23, "viagens": 31, "cnhValidada": true },
  "iniciadaEm": "ISO|null", "concluidaEm": "ISO|null"
}
```

`veiculo` só existe para passageiro com solicitação `ACEITA` e carona `ABERTA|LOTADA|AGUARDANDO_INICIO|EM_ANDAMENTO`; caso contrário é `null`.
`minhaSolicitacao` é `null` para o motorista. `avaliar` indica participante elegível com ao menos um par ainda não avaliado.

`motivoEncerramento` informa a expiração ou o motivo privado do cancelamento ao motorista e ao passageiro da carona. `pagamento.reembolso` vem apenas para o titular da cobrança e traz situação, valor integral previsto e valor devolvido confirmado, em centavos.

`alvosDenuncia` lista os participantes que podem ser denunciados. Os nomes permanecem genéricos antes da conclusão confirmada, conforme a regra de privacidade dos participantes. `reservasFinanceiras` é retornada apenas com dados para o motorista dono da carona paga. Traz o estado de cada reserva, o estado do reembolso quando houver e a ação de remoção disponível. O início exige pagamento aprovado para toda reserva aceita que permanece na carona paga.

### `GET /api/caronas/{id}/participantes` (somente carona `CONCLUIDA`)

```json
{ "participantes": [
  { "uid": "u1", "papel": "PASSAGEIRO", "nomeExibicao": "Pedro A.",
    "reputacao": { "media": null, "quantidade": 0, "viagens": 2 },
    "podeAvaliar": true, "jaAvaliou": false }
] }
```

Nunca contém nome completo, e-mail, telefone ou foto. O próprio solicitante não aparece. O passageiro vê apenas o motorista
(passageiros não se enxergam nem se avaliam). `nomeExibicao` = primeiro nome + inicial do último sobrenome; nome único → só ele.

### Reputação

`POST /api/reputacao/consultar` → `{"reputacoes": {"<uid>": {"media": 4.8, "quantidade": 23, "viagens": 31, "cnhValidada": true}}}`.
`media` é `null` e `quantidade` é `0` para quem ainda não tem avaliações **reveladas** (o app exibe "Ainda sem avaliações";
nunca nota zero). `viagens` = viagens realizadas (concluídas e confirmadas) e é independente de `quantidade`.
`GET /api/reputacao/minha` → mesmos campos, com `viagensComoMotorista` e `viagensComoPassageiro`.

### Avaliações às cegas (implementadas no servidor)

* `avaliacoes/{caronaId}_{avaliadorUid}_{avaliadoUid}`: nota 1–5, `criadoEm` (servidor), `liberaEm` (= confirmação da conclusão do passageiro + 48 h),
  `parCompleto` (as duas avaliações do par existem). Nenhum cliente lê ou grava essa coleção.
* Uma nota só entra na reputação quando `parCompleto == true` **ou** `agora >= liberaEm`. O cálculo é feito a cada consulta,
  portanto não depende de temporizadores em memória e sobrevive a reinicializações.
* Prazo para avaliar: 14 dias após a conclusão confirmada do passageiro.
* O comentário é opcional, em texto simples de até 500 caracteres Unicode, com remoção de controles invisíveis. A consulta pública retorna apenas nota e comentário liberados, sem autor, carona ou data. Oriente os participantes a manter os comentários livres de informações que os identifiquem.

### Denúncias privadas

O servidor autentica o denunciante e permite denúncias entre o motorista e cada passageiro com reserva aceita quando o status da carona é `CONCLUIDA`. O gate é independente de pagamento, avaliação e confirmações dos participantes. Reservas removidas, recusadas e canceladas são inelegíveis. O limite é uma denúncia por carona e par na mesma direção, com até cinco envios em uma janela de 24 horas por usuário. Categorias aceitas são `COMPORTAMENTO`, `ASSEDIO`, `DIRECAO`, `AUSENCIA`, `VEICULO`, `PAGAMENTO`, `FRAUDE` e `OUTROS`. A descrição tem até 2.000 caracteres.

O painel usa `GET /api/denuncias-admin` (filtros `status`, `categoria`, `busca` e `cursor`) e `GET|POST /api/denuncias-admin/{id}` com sessão administrativa. Cada moderação exige parecer e registra estado de origem e destino, responsável e data. Os estados são `PENDENTE`, `EM_ANALISE`, `RESOLVIDA` e `ARQUIVADA`. A moderação mantém o histórico e nunca altera a situação cadastral do denunciado.

As coleções `denuncias`, `denuncia_limites` e a subcoleção `auditoria` usam o bloqueio padrão das regras existentes. Somente o backend pode acessá-las. O painel mantém os relatos locais do SQLite em uma seção própria.
