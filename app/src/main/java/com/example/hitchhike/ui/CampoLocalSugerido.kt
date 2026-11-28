package com.example.hitchhike.ui

import android.content.Context
import android.util.AttributeSet
import android.widget.ArrayAdapter
import com.example.hitchhike.R
import com.google.android.material.textfield.MaterialAutoCompleteTextView
import java.text.Normalizer

class CampoLocalSugerido(context: Context, attrs: AttributeSet?) :
    MaterialAutoCompleteTextView(context, attrs) {

    private val locais = resources.getStringArray(R.array.locais_sugeridos).toList()
    private val adapterLocais = ArrayAdapter<String>(this.context, R.layout.item_local_sugerido)

    init {
        atualizarSugestoes(locais)
        setAdapter(adapterLocais)
    }

    override fun enoughToFilter() = true

    override fun showDropDown() {
        if (!isPopupShowing) atualizarSugestoes(locais)
        super.showDropDown()
    }

    override fun performFiltering(text: CharSequence?, keyCode: Int) {
        val sugestoes = filtrarLocaisSugeridos(locais, text?.toString().orEmpty())
        atualizarSugestoes(sugestoes)

        if (sugestoes.isEmpty()) {
            dismissDropDown()
        } else if (hasFocus() && hasWindowFocus()) {
            super.showDropDown()
        }
    }

    private fun atualizarSugestoes(sugestoes: List<String>) {
        adapterLocais.setNotifyOnChange(false)
        adapterLocais.clear()
        adapterLocais.addAll(sugestoes)
        adapterLocais.notifyDataSetChanged()
    }
}

private val marcasDiacriticas = Regex("\\p{M}+")

internal fun filtrarLocaisSugeridos(locais: List<String>, texto: String): List<String> {
    val termo = normalizarLocalSugerido(texto.trim())
    return locais.filter { normalizarLocalSugerido(it).contains(termo) }
}

private fun normalizarLocalSugerido(texto: String): String =
    Normalizer.normalize(texto, Normalizer.Form.NFD)
        .replace(marcasDiacriticas, "")
        .replace('–', '-')
        .lowercase()
