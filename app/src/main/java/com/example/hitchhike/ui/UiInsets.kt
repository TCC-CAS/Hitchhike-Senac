package com.example.hitchhike.ui

import android.view.View
import android.view.ViewGroup
import android.widget.ScrollView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.widget.NestedScrollView
import kotlin.math.max

/**
 * Aplica os insets das barras de sistema (status bar e navigation bar) e do teclado virtual (IME)
 * em telas com enableEdgeToEdge().
 *
 * Quando o teclado (IME) é aberto, o padding inferior é ajustado dinamicamente com max(bars.bottom, ime.bottom)
 * e qualquer ScrollView/NestedScrollView presente na tela rola suavemente para manter o campo em foco visível.
 */
fun View.applySystemInsets() {
    val initialLeft = paddingLeft
    val initialTop = paddingTop
    val initialRight = paddingRight
    val initialBottom = paddingBottom
    var ultimoImeBottom = 0

    ViewCompat.setOnApplyWindowInsetsListener(this) { view, insets ->
        val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
        val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
        val bottomInset = max(bars.bottom, ime.bottom)

        view.setPadding(
            initialLeft + bars.left,
            initialTop + bars.top,
            initialRight + bars.right,
            initialBottom + bottomInset
        )

        if (ime.bottom > bars.bottom && ime.bottom != ultimoImeBottom) {
            garantirCampoFocadoVisivel(view)
        }
        ultimoImeBottom = ime.bottom
        insets
    }
}

private fun garantirCampoFocadoVisivel(raiz: View) {
    val focado = raiz.findFocus() ?: return
    val scrollView = encontrarScrollPai(focado) ?: return
    scrollView.post {
        val rect = android.graphics.Rect()
        focado.getDrawingRect(rect)
        // Adiciona margem extra abaixo do campo focado para exibir também o rótulo/erro do TextInputLayout
        val extraPx = (48 * focado.resources.displayMetrics.density).toInt()
        rect.bottom += extraPx
        (scrollView as? ViewGroup)?.offsetDescendantRectToMyCoords(focado, rect)
        when (scrollView) {
            is ScrollView -> scrollView.scrollToDescendant(rect)
            is NestedScrollView -> scrollView.scrollToDescendant(rect)
        }
    }
}

private fun ScrollView.scrollToDescendant(rect: android.graphics.Rect) {
    val alturaVisivel = height - paddingTop - paddingBottom
    if (alturaVisivel <= 0) return
    val topoVisivel = scrollY
    val baseVisivel = scrollY + alturaVisivel
    when {
        rect.bottom > baseVisivel -> smoothScrollTo(0, rect.bottom - alturaVisivel)
        rect.top < topoVisivel -> smoothScrollTo(0, max(0, rect.top))
    }
}

private fun NestedScrollView.scrollToDescendant(rect: android.graphics.Rect) {
    val alturaVisivel = height - paddingTop - paddingBottom
    if (alturaVisivel <= 0) return
    val topoVisivel = scrollY
    val baseVisivel = scrollY + alturaVisivel
    when {
        rect.bottom > baseVisivel -> smoothScrollTo(0, rect.bottom - alturaVisivel)
        rect.top < topoVisivel -> smoothScrollTo(0, max(0, rect.top))
    }
}

private fun encontrarScrollPai(view: View): View? {
    var atual = view.parent
    while (atual is View) {
        if (atual is ScrollView || atual is NestedScrollView) return atual
        atual = atual.parent
    }
    return null
}

fun AppCompatActivity.configurarBotaoVoltar(botao: View) {
    botao.setOnClickListener {
        onBackPressedDispatcher.onBackPressed()
    }
}
