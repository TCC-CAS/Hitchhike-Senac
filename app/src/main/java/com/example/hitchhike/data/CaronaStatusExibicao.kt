package com.example.hitchhike.data

/**
 * Espelha `statusExibicao` do contrato (docs/CARONAS_API.md) para listas:
 *
 * - CANCELADA, CONCLUIDA: iguais.
 * - EM_ANDAMENTO: mantém o estado até a conclusão.
 * - ABERTA/LOTADA: se agora >= saída → AGUARDANDO_INICIO;
 *   senão LOTADA (status LOTADA ou vagas <= 0) ou ABERTA.
 * - A expiração vem do servidor, após a tolerância e a verificação financeira.
 *
 * ENCERRADA/FINALIZADA são valores legados do Room e são devolvidos como ENCERRADA.
 */
object CaronaStatusExibicao {

    fun calcular(
        statusArmazenado: String,
        dataHoraSaidaMillis: Long,
        vagasDisponiveis: Int,
        agoraMillis: Long = System.currentTimeMillis(),
        iniciadaEmMillis: Long? = null
    ): String {
        return when (statusArmazenado) {
            StatusCarona.CANCELADA.name -> StatusCarona.CANCELADA.name
            StatusCarona.CONCLUIDA.name -> StatusCarona.CONCLUIDA.name
            StatusCarona.EXPIRADA.name -> StatusCarona.EXPIRADA.name
            StatusCarona.ENCERRADA.name, StatusCarona.FINALIZADA.name -> StatusCarona.ENCERRADA.name
            StatusCarona.EM_ANDAMENTO.name -> StatusCarona.EM_ANDAMENTO.name
            else -> when {
                iniciadaEmMillis != null -> StatusCarona.EM_ANDAMENTO.name
                agoraMillis >= dataHoraSaidaMillis -> StatusCarona.AGUARDANDO_INICIO.name
                vagasDisponiveis <= 0 || statusArmazenado == StatusCarona.LOTADA.name ->
                    StatusCarona.LOTADA.name
                else -> StatusCarona.ABERTA.name
            }
        }
    }

    fun calcular(carona: CaronaFirestore, agoraMillis: Long = System.currentTimeMillis()): String {
        return calcular(
            statusArmazenado = carona.status,
            dataHoraSaidaMillis = carona.dataHoraSaida.toDate().time,
            vagasDisponiveis = carona.vagasDisponiveis,
            agoraMillis = agoraMillis,
            iniciadaEmMillis = carona.iniciadaEm?.toDate()?.time
        )
    }

    fun calcular(carona: CaronaEntity, agoraMillis: Long = System.currentTimeMillis()): String {
        return calcular(
            statusArmazenado = carona.status,
            dataHoraSaidaMillis = carona.dataHoraSaida,
            vagasDisponiveis = carona.vagasDisponiveis,
            agoraMillis = agoraMillis
        )
    }

    /** Estados finais: nenhuma ação de pedir vaga, aceitar, pagar ou avaliar o andamento. */
    fun estadoFinal(statusExibicao: String): Boolean = statusExibicao in ESTADOS_FINAIS

    fun disponivelParaNovaSolicitacao(
        statusArmazenado: String,
        dataHoraSaidaMillis: Long,
        vagasDisponiveis: Int,
        agoraMillis: Long = System.currentTimeMillis()
    ): Boolean {
        return calcular(
            statusArmazenado,
            dataHoraSaidaMillis,
            vagasDisponiveis,
            agoraMillis
        ) == StatusCarona.ABERTA.name
    }

    fun disponivelParaNovaSolicitacao(
        carona: CaronaFirestore,
        agoraMillis: Long = System.currentTimeMillis()
    ): Boolean {
        return calcular(carona, agoraMillis) == StatusCarona.ABERTA.name
    }

    private val ESTADOS_FINAIS = setOf(
        StatusCarona.CONCLUIDA.name,
        StatusCarona.CANCELADA.name,
        StatusCarona.EXPIRADA.name,
        StatusCarona.ENCERRADA.name
    )
}
