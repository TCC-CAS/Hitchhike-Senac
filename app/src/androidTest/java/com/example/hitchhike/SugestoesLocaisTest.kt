package com.example.hitchhike

import android.widget.ListView
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso.onData
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.action.ViewActions.click
import androidx.test.espresso.action.ViewActions.replaceText
import androidx.test.espresso.action.ViewActions.scrollTo
import androidx.test.espresso.action.ViewActions.swipeUp
import androidx.test.espresso.assertion.ViewAssertions.matches
import androidx.test.espresso.matcher.RootMatchers.isPlatformPopup
import androidx.test.espresso.matcher.RootMatchers.withDecorView
import androidx.test.espresso.matcher.ViewMatchers.hasDescendant
import androidx.test.espresso.matcher.ViewMatchers.isAssignableFrom
import androidx.test.espresso.matcher.ViewMatchers.isDisplayed
import androidx.test.espresso.matcher.ViewMatchers.withId
import androidx.test.espresso.matcher.ViewMatchers.withText
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.hitchhike.ui.BuscarCaronaActivity
import com.example.hitchhike.ui.CampoLocalSugerido
import com.example.hitchhike.ui.OferecerCaronaActivity
import org.hamcrest.CoreMatchers.allOf
import org.hamcrest.CoreMatchers.equalTo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SugestoesLocaisTest {
    private val listaSugestoes = isAssignableFrom(ListView::class.java)
    private val popupSugestoes = allOf(isPlatformPopup(), withDecorView(hasDescendant(listaSugestoes)))

    @Test
    fun buscarAbreFiltraSelecionaEAceitaTextoLivre() {
        ActivityScenario.launch(BuscarCaronaActivity::class.java).use { tela ->
            onView(withId(R.id.etOrigem)).perform(click())
            onView(listaSugestoes).inRoot(popupSugestoes).perform(swipeUp())
            escolherSugestao("Autódromo de Interlagos")
            onView(withId(R.id.etOrigem)).check(matches(withText("Autódromo de Interlagos")))
            tela.onActivity {
                assertFalse(it.findViewById<CampoLocalSugerido>(R.id.etOrigem).isPopupShowing)
            }

            onView(withId(R.id.etDestino)).perform(click())
            onView(withText("Shopping SP Market")).inRoot(popupSugestoes).check(matches(isDisplayed()))
            onView(withId(R.id.etDestino)).perform(replaceText("JOAO DIAS"))
            tela.onActivity {
                assertEquals(1, it.findViewById<CampoLocalSugerido>(R.id.etDestino).adapter.count)
            }
            escolherSugestao("Estação João Dias")
            onView(withId(R.id.etDestino)).check(matches(withText("Estação João Dias")))

            val destinoLivre = "Capão Redondo"
            onView(withId(R.id.etDestino)).perform(replaceText(destinoLivre))
                .check(matches(withText(destinoLivre)))
            tela.onActivity {
                assertFalse(it.findViewById<CampoLocalSugerido>(R.id.etDestino).isPopupShowing)
            }
        }
    }

    @Test
    fun oferecerSugereNosDoisCamposENaParadaAdicionada() {
        ActivityScenario.launch(OferecerCaronaActivity::class.java).use {
            onView(withId(R.id.etOrigem)).perform(scrollTo(), click())
            escolherSugestao("Shopping SP Market")
            onView(withId(R.id.etDestino)).perform(scrollTo(), click())
            escolherSugestao("Shopping SP Market")
            onView(withId(R.id.btnAddParada)).perform(scrollTo(), click())
            onView(withId(R.id.etParada)).perform(scrollTo(), click())
            escolherSugestao("Shopping SP Market")
            onView(withId(R.id.etParada)).check(matches(withText("Shopping SP Market")))
        }
    }

    private fun escolherSugestao(local: String) {
        onData(equalTo(local)).inRoot(popupSugestoes).perform(click())
    }
}
