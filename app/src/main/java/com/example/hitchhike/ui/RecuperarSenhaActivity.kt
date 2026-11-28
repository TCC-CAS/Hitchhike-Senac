package com.example.hitchhike.ui

import android.os.Bundle
import android.view.View
import android.widget.TextView
import android.widget.Toast
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.widget.doAfterTextChanged
import com.example.hitchhike.R
import com.example.hitchhike.databinding.ActivityRecuperarSenhaBinding
import com.example.hitchhike.util.FirebaseAuthManager
import com.example.hitchhike.util.InstitutionalEmailValidator
import com.example.hitchhike.util.PasswordValidator

class RecuperarSenhaActivity : AppCompatActivity() {

    private lateinit var binding: ActivityRecuperarSenhaBinding
    private val firebaseAuthManager = FirebaseAuthManager()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        binding = ActivityRecuperarSenhaBinding.inflate(layoutInflater)
        setContentView(binding.root)

        binding.rootRecuperar.applySystemInsets()
        configurarBotaoVoltar(binding.btnVoltar)

        binding.grupoRedefinir.visibility = View.GONE
        binding.btnEnviarCodigo.text = getString(R.string.action_enviar_codigo)

        binding.btnEnviarCodigo.setOnClickListener {
            enviarEmailRecuperacao()
        }

        binding.btnAlternarModoLink.setOnClickListener {
            val visivel = binding.grupoRedefinir.visibility == View.VISIBLE
            binding.grupoRedefinir.visibility = if (visivel) View.GONE else View.VISIBLE
            binding.btnAlternarModoLink.text = getString(
                if (visivel) R.string.action_ja_tenho_link_recuperacao
                else R.string.action_ocultar_link_recuperacao
            )
        }

        binding.etCodigo.doAfterTextChanged {
            binding.tilCodigo.error = null
        }
        binding.etNovaSenha.doAfterTextChanged {
            binding.tilNovaSenha.error = null
            atualizarChecklistNovaSenha()
        }
        binding.etConfirmarNovaSenha.doAfterTextChanged {
            binding.tilConfirmarNovaSenha.error = null
            atualizarChecklistNovaSenha()
        }

        atualizarChecklistNovaSenha()

        binding.btnRedefinir.setOnClickListener {
            redefinirComLinkNoApp()
        }

        // Caso a activity receba um deep link com oobCode na Intent
        intent?.data?.toString()?.let { dataUrl ->
            if (PasswordValidator.extrairOobCode(dataUrl) != null) {
                binding.grupoRedefinir.visibility = View.VISIBLE
                binding.btnAlternarModoLink.text = getString(R.string.action_ocultar_link_recuperacao)
                binding.etCodigo.setText(dataUrl)
            }
        }
    }

    private fun atualizarChecklistNovaSenha() {
        val senha = binding.etNovaSenha.text?.toString().orEmpty()
        val confirmar = binding.etConfirmarNovaSenha.text?.toString().orEmpty()
        val resultado = PasswordValidator.avaliar(senha, confirmar)

        val corAtendido = ContextCompat.getColor(this, R.color.hh_green)
        val corPendente = ContextCompat.getColor(this, R.color.hh_text_secondary)

        aplicarEstadoRequisito(binding.tvReqTamanhoRec, resultado.tamanhoMinimo, getString(R.string.senha_req_minimo_8), corAtendido, corPendente)
        aplicarEstadoRequisito(binding.tvReqMaiusculaRec, resultado.temMaiuscula, getString(R.string.senha_req_maiuscula), corAtendido, corPendente)
        aplicarEstadoRequisito(binding.tvReqMinusculaRec, resultado.temMinuscula, getString(R.string.senha_req_minuscula), corAtendido, corPendente)
        aplicarEstadoRequisito(binding.tvReqNumeroRec, resultado.temNumero, getString(R.string.senha_req_numero), corAtendido, corPendente)
        aplicarEstadoRequisito(binding.tvReqEspecialRec, resultado.temEspecial, getString(R.string.senha_req_especial), corAtendido, corPendente)
        aplicarEstadoRequisito(binding.tvReqConfirmacaoRec, resultado.confirmacaoCorresponde, getString(R.string.senha_req_confirmacao), corAtendido, corPendente)

        binding.progressForcaSenhaRec.progress = resultado.requisitosAtendidos

        if (resultado.senhaForte) {
            binding.tvIndicadorForcaSenhaRec.setTextColor(corAtendido)
            binding.tvIndicadorForcaSenhaRec.text = getString(
                R.string.senha_indicador_completa,
                resultado.requisitosAtendidos,
                resultado.totalRequisitos
            )
        } else {
            binding.tvIndicadorForcaSenhaRec.setTextColor(corPendente)
            binding.tvIndicadorForcaSenhaRec.text = getString(
                R.string.senha_indicador_progresso,
                resultado.requisitosAtendidos,
                resultado.totalRequisitos
            )
        }

        if (confirmar.isNotEmpty() && !resultado.confirmacaoCorresponde) {
            binding.tilConfirmarNovaSenha.error = getString(R.string.erro_senhas_diferentes)
        } else {
            binding.tilConfirmarNovaSenha.error = null
        }
    }

    private fun aplicarEstadoRequisito(
        view: TextView,
        atendido: Boolean,
        rotulo: String,
        corAtendido: Int,
        corPendente: Int
    ) {
        view.setTextColor(if (atendido) corAtendido else corPendente)
        view.text = getString(
            if (atendido) R.string.senha_req_atendido else R.string.senha_req_pendente,
            rotulo
        )
    }

    private fun enviarEmailRecuperacao() {
        val email = binding.etEmail.text
            ?.toString()
            ?.trim()
            .orEmpty()

        binding.tilEmail.error = null

        if (!InstitutionalEmailValidator.isValid(email)) {
            binding.tilEmail.error =
                getString(R.string.erro_email_institucional)
            return
        }

        binding.btnEnviarCodigo.isEnabled = false

        firebaseAuthManager.recuperarSenha(
            email = email,
            onSuccess = {
                binding.btnEnviarCodigo.isEnabled = true
                binding.grupoRedefinir.visibility = View.VISIBLE
                binding.btnAlternarModoLink.text = getString(R.string.action_ocultar_link_recuperacao)

                Toast.makeText(
                    this,
                    getString(R.string.recuperar_email_enviado_instrucao),
                    Toast.LENGTH_LONG
                ).show()
            },
            onError = { erro ->
                binding.btnEnviarCodigo.isEnabled = true

                Toast.makeText(
                    this,
                    "Não foi possível solicitar a recuperação: $erro",
                    Toast.LENGTH_LONG
                ).show()
            }
        )
    }

    private fun redefinirComLinkNoApp() {
        val linkOuCodigo = binding.etCodigo.text?.toString()?.trim().orEmpty()
        val novaSenha = binding.etNovaSenha.text?.toString().orEmpty()
        val confirmar = binding.etConfirmarNovaSenha.text?.toString().orEmpty()

        binding.tilCodigo.error = null
        binding.tilNovaSenha.error = null
        binding.tilConfirmarNovaSenha.error = null

        if (PasswordValidator.extrairOobCode(linkOuCodigo) == null) {
            binding.tilCodigo.error = getString(R.string.erro_link_recuperacao_invalido)
            return
        }

        val validacao = PasswordValidator.avaliar(novaSenha, confirmar)
        if (!validacao.senhaForte) {
            binding.tilNovaSenha.error = PasswordValidator.mensagemErro(novaSenha)
                ?: getString(R.string.erro_senha_fraca)
            Toast.makeText(this, getString(R.string.erro_senha_fraca), Toast.LENGTH_LONG).show()
            return
        }

        if (!validacao.confirmacaoCorresponde) {
            binding.tilConfirmarNovaSenha.error = getString(R.string.erro_senhas_diferentes)
            return
        }

        binding.btnRedefinir.isEnabled = false

        firebaseAuthManager.confirmarRedefinicaoSenha(
            linkOuCodigo = linkOuCodigo,
            novaSenha = novaSenha,
            confirmacao = confirmar,
            onSuccess = {
                binding.btnRedefinir.isEnabled = true
                Toast.makeText(
                    this,
                    getString(R.string.sucesso_senha),
                    Toast.LENGTH_LONG
                ).show()
                finish()
            },
            onError = { erro ->
                binding.btnRedefinir.isEnabled = true
                Toast.makeText(
                    this,
                    erro,
                    Toast.LENGTH_LONG
                ).show()
            }
        )
    }
}
