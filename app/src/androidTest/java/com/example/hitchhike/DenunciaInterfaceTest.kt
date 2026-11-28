package com.example.hitchhike

import android.widget.EditText
import androidx.appcompat.app.AppCompatDelegate
import androidx.lifecycle.lifecycleScope
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso.onData
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.action.ViewActions.click
import androidx.test.espresso.action.ViewActions.typeText
import androidx.test.espresso.assertion.ViewAssertions.matches
import androidx.test.espresso.matcher.RootMatchers.isDialog
import androidx.test.espresso.matcher.ViewMatchers.isAssignableFrom
import androidx.test.espresso.matcher.ViewMatchers.isDisplayed
import androidx.test.espresso.matcher.ViewMatchers.withText
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.example.hitchhike.data.AlvoDenuncia
import com.example.hitchhike.data.CaronasBackendRepository
import com.example.hitchhike.ui.CadastroActivity
import com.example.hitchhike.ui.CaronaComunitariaDialog
import org.hamcrest.CoreMatchers.equalTo
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DenunciaInterfaceTest {
    @Test
    fun ultimaCategoriaEConfirmacaoNoTemaClaro() = verificarFormulario(AppCompatDelegate.MODE_NIGHT_NO)

    @Test
    fun ultimaCategoriaEConfirmacaoNoTemaEscuro() = verificarFormulario(AppCompatDelegate.MODE_NIGHT_YES)

    private fun verificarFormulario(modo: Int) {
        val instrumentacao = InstrumentationRegistry.getInstrumentation()
        val anterior = AppCompatDelegate.getDefaultNightMode()
        instrumentacao.runOnMainSync { AppCompatDelegate.setDefaultNightMode(modo) }
        try {
            ActivityScenario.launch(CadastroActivity::class.java).use { tela ->
                tela.onActivity { activity ->
                    CaronaComunitariaDialog.denunciar(
                        activity, activity.lifecycleScope, CaronasBackendRepository(), "carona-ficticia",
                        listOf(AlvoDenuncia("motorista-ficticio", "Motorista"))
                    )
                }
                onView(isAssignableFrom(EditText::class.java)).inRoot(isDialog()).perform(click(), typeText("Relato de teste"))
                onView(withText(R.string.denuncia_categoria)).inRoot(isDialog()).perform(click())
                onData(equalTo("Outros")).inRoot(isDialog()).perform(click())
                onView(withText("Outros")).inRoot(isDialog()).check(matches(isDisplayed()))
                onView(withText(R.string.denuncia_continuar)).inRoot(isDialog()).perform(click())
                onView(withText(R.string.denuncia_confirmar)).inRoot(isDialog()).check(matches(isDisplayed()))
                onView(withText(android.R.string.cancel)).inRoot(isDialog()).perform(click())
            }
        } finally {
            instrumentacao.runOnMainSync { AppCompatDelegate.setDefaultNightMode(anterior) }
        }
    }
}
