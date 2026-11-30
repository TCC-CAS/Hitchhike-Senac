package com.example.hitchhike.ui

import org.junit.Assert.*
import org.junit.Test

class DenunciaMotivosTest {
    @Test fun passageiroNaoRecebeMotivosExclusivosDeMotorista() {
        val motivos = categoriasDenuncia("passageiro", "motorista")
        assertEquals(7, motivos.size)
        assertTrue(motivos.containsAll(listOf("COMPORTAMENTO", "AUSENCIA", "DANOS_SUJEIRA", "REGRAS_CARONA")))
        assertFalse(motivos.any { it in setOf("DIRECAO", "VEICULO_DIFERENTE", "MOTORISTA_DIFERENTE", "COBRANCA_INDEVIDA") })
    }

    @Test fun motoristaRecebeSomenteMotivosAdequadosAoPapelNaCarona() {
        val motivos = categoriasDenuncia("motorista", "motorista")
        assertEquals(7, motivos.size)
        assertTrue(motivos.containsAll(listOf("DIRECAO", "VEICULO_DIFERENTE", "MOTORISTA_DIFERENTE", "COBRANCA_INDEVIDA")))
        assertFalse(motivos.any { it in setOf("AUSENCIA", "DANOS_SUJEIRA", "REGRAS_CARONA") })
        assertTrue(motivos.containsAll(listOf("ASSEDIO_DESRESPEITO", "ATRASO", "OUTROS")))
    }
}
