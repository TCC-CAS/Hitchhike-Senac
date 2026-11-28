package com.example.hitchhike.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CampoLocalSugeridoTest {
    private val locais = listOf(
        "Estação Autódromo",
        "Estação Primavera–Interlagos",
        "Estação João Dias",
        "Autódromo de Interlagos"
    )

    @Test
    fun `filtra por trecho sem distinguir maiusculas e acentos`() {
        assertEquals(
            listOf("Estação Autódromo", "Autódromo de Interlagos"),
            filtrarLocaisSugeridos(locais, "  AUTODROMO ")
        )
    }

    @Test
    fun `aceita hifen ao pesquisar nome com travessao curto`() {
        assertEquals(
            listOf("Estação Primavera–Interlagos"),
            filtrarLocaisSugeridos(locais, "primavera-interlagos")
        )
    }

    @Test
    fun `consulta vazia mostra todos os locais`() {
        assertEquals(locais, filtrarLocaisSugeridos(locais, ""))
    }

    @Test
    fun `local fora da lista nao gera sugestoes`() {
        assertTrue(filtrarLocaisSugeridos(locais, "Capão Redondo").isEmpty())
    }
}
