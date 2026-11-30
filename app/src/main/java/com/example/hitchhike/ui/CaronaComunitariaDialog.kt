package com.example.hitchhike.ui

import android.content.Context
import android.text.InputFilter
import android.text.InputType
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import com.example.hitchhike.R
import com.example.hitchhike.data.AlvoDenuncia
import com.example.hitchhike.data.CaronasBackendRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

internal fun categoriasDenuncia(alvoUid: String, motoristaUid: String): List<String> =
    if (alvoUid == motoristaUid) listOf(
        "DIRECAO", "VEICULO_DIFERENTE", "MOTORISTA_DIFERENTE", "COBRANCA_INDEVIDA",
        "ASSEDIO_DESRESPEITO", "ATRASO", "OUTROS"
    ) else listOf(
        "COMPORTAMENTO", "AUSENCIA", "DANOS_SUJEIRA", "REGRAS_CARONA",
        "ASSEDIO_DESRESPEITO", "ATRASO", "OUTROS"
    )

object CaronaComunitariaDialog {

    fun denunciar(context: Context, scope: CoroutineScope, backend: CaronasBackendRepository, caronaId: String, alvos: List<AlvoDenuncia>, motoristaUid: String) {
        if (alvos.size == 1) formulario(context, scope, backend, caronaId, alvos.single(), motoristaUid)
        else if (alvos.isNotEmpty()) AlertDialog.Builder(context)
            .setTitle(R.string.denuncia_escolher_participante)
            .setItems(alvos.map { it.nome }.toTypedArray()) { _, i -> formulario(context, scope, backend, caronaId, alvos[i], motoristaUid) }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun formulario(context: Context, scope: CoroutineScope, backend: CaronasBackendRepository, caronaId: String, alvo: AlvoDenuncia, motoristaUid: String) {
        val categorias = categoriasDenuncia(alvo.uid, motoristaUid)
        val opcoes = context.resources.getStringArray(
            if (alvo.uid == motoristaUid) R.array.denuncia_motivos_motorista else R.array.denuncia_motivos_passageiro
        )
        var indiceCategoria = -1
        val descricao = EditText(context).apply {
            hint = context.getString(R.string.denuncia_descricao)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            filters = arrayOf(InputFilter.LengthFilter(2000))
            minLines = 3
        }
        val categoria = Button(context).apply {
            setText(R.string.denuncia_categoria)
            setOnClickListener {
                context.getSystemService(InputMethodManager::class.java)?.hideSoftInputFromWindow(windowToken, 0)
                descricao.clearFocus()
                AlertDialog.Builder(context)
                    .setTitle(R.string.denuncia_categoria)
                    .setSingleChoiceItems(opcoes, indiceCategoria) { lista, indice ->
                        indiceCategoria = indice
                        text = opcoes[indice]
                        lista.dismiss()
                    }
                    .setNegativeButton(android.R.string.cancel, null)
                    .show()
            }
        }
        val campos = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            isFocusableInTouchMode = true
            val margem = (24 * resources.displayMetrics.density).toInt()
            setPadding(margem, 0, margem, 0)
            addView(categoria)
            addView(descricao)
        }
        val dialogo = AlertDialog.Builder(context)
            .setTitle(context.getString(R.string.denuncia_titulo, alvo.nome))
            .setMessage(R.string.denuncia_privacidade)
            .setView(ScrollView(context).apply { addView(campos) })
            .setNegativeButton(android.R.string.cancel, null)
            .setPositiveButton(R.string.denuncia_continuar, null).show()
        val enviar = dialogo.getButton(AlertDialog.BUTTON_POSITIVE)
        enviar.setOnClickListener {
            val indice = indiceCategoria
            val texto = descricao.text.toString().trim()
            if (indice !in categorias.indices || texto.isBlank()) {
                Toast.makeText(context, R.string.denuncia_campos_obrigatorios, Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            AlertDialog.Builder(context).setTitle(R.string.denuncia_confirmar)
                .setMessage(R.string.denuncia_privacidade)
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton(R.string.denuncia_enviar) { _, _ ->
                    enviar.isEnabled = false
                    scope.launch {
                        backend.denunciar(caronaId, alvo.uid, categorias[indice], texto).fold(
                            onSuccess = {
                                dialogo.dismiss()
                                Toast.makeText(context, R.string.denuncia_enviada, Toast.LENGTH_LONG).show()
                            },
                            onFailure = {
                                enviar.isEnabled = true
                                Toast.makeText(context, CaronasUiHelper.mensagemErro(context, it), Toast.LENGTH_LONG).show()
                            }
                        )
                    }
                }.show()
        }
    }

    fun avaliacoes(context: Context, scope: CoroutineScope, backend: CaronasBackendRepository, uid: String = "minha") {
        scope.launch {
            backend.avaliacoesPublicadas(uid).fold(onSuccess = { lista ->
                val linhas = lista.map { a -> context.getString(R.string.avaliacao_publicada_nota, a.nota) +
                    if (a.comentario.isBlank()) "" else "\n${a.comentario}" }
                val dialogo = AlertDialog.Builder(context).setTitle(R.string.avaliacoes_publicadas)
                    .setPositiveButton(android.R.string.ok, null)
                if (linhas.isEmpty()) dialogo.setMessage(R.string.reputacao_sem_avaliacoes)
                else dialogo.setItems(linhas.toTypedArray(), null)
                dialogo.show()
            }, onFailure = {
                Toast.makeText(context, CaronasUiHelper.mensagemErro(context, it), Toast.LENGTH_LONG).show()
            })
        }
    }
}
