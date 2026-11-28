
package com.example.hitchhike.util

import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.UserProfileChangeRequest

class FirebaseAuthManager {

    private val auth = FirebaseAuth.getInstance()

    // Cria a conta e envia o e-mail de confirmação
    fun cadastrar(
        email: String,
        senha: String,
        nome: String = "",
        onSuccess: (String) -> Unit,
        onError: (String) -> Unit
    ) {
        if (!InstitutionalEmailValidator.isValid(email)) {
            onError("Utilize um e-mail institucional válido.")
            return
        }

        val erroSenha = PasswordValidator.mensagemErro(senha)
        if (erroSenha != null) {
            onError(erroSenha)
            return
        }

        auth.createUserWithEmailAndPassword(email.trim(), senha)
            .addOnSuccessListener {
                val usuario = auth.currentUser

                if (usuario == null) {
                    onError("Não foi possível recuperar o usuário.")
                    return@addOnSuccessListener
                }

                val enviarConfirmacao = {
                    usuario.sendEmailVerification()
                        .addOnSuccessListener {
                            val uid = usuario.uid
                            auth.signOut()
                            onSuccess(uid)
                        }
                        .addOnFailureListener { erro ->
                            auth.signOut()
                            onError(
                                erro.localizedMessage
                                    ?: "Erro ao enviar confirmação."
                            )
                        }
                }

                val nomeLimpo = nome.trim()
                if (nomeLimpo.isNotBlank()) {
                    val req = UserProfileChangeRequest.Builder()
                        .setDisplayName(nomeLimpo)
                        .build()
                    usuario.updateProfile(req)
                        .addOnCompleteListener {
                            enviarConfirmacao()
                        }
                } else {
                    enviarConfirmacao()
                }
            }
            .addOnFailureListener { erro ->
                onError(
                    erro.localizedMessage
                        ?: "Erro ao criar conta."
                )
            }
    }

    // Envia um e-mail para redefinir a senha
    fun recuperarSenha(
        email: String,
        onSuccess: () -> Unit,
        onError: (String) -> Unit
    ) {
        if (!InstitutionalEmailValidator.isValid(email)) {
            onError("Informe um e-mail institucional válido.")
            return
        }

        auth.sendPasswordResetEmail(email.trim())
            .addOnSuccessListener {
                onSuccess()
            }
            .addOnFailureListener { erro ->
                onError(
                    erro.localizedMessage
                        ?: "Erro ao solicitar recuperação."
                )
            }
    }

    /**
     * Conclui a redefinição de senha diretamente pelo aplicativo validando a política obrigatória
     * de senha forte antes de chamar confirmPasswordReset no Firebase Authentication.
     */
    fun confirmarRedefinicaoSenha(
        linkOuCodigo: String,
        novaSenha: String,
        confirmacao: String,
        onSuccess: (String) -> Unit,
        onError: (String) -> Unit
    ) {
        val oobCode = PasswordValidator.extrairOobCode(linkOuCodigo)
        if (oobCode == null) {
            onError("Cole o link completo recebido no e-mail institucional ou o código oobCode válido.")
            return
        }
        val resultado = PasswordValidator.avaliar(novaSenha, confirmacao)
        if (!resultado.senhaForte) {
            onError(
                PasswordValidator.mensagemErro(novaSenha)
                    ?: "A nova senha não atende a todos os requisitos obrigatórios."
            )
            return
        }
        if (!resultado.confirmacaoCorresponde) {
            onError("As senhas não coincidem.")
            return
        }

        auth.verifyPasswordResetCode(oobCode)
            .addOnSuccessListener { emailConta ->
                if (!emailConta.isNullOrBlank() && !InstitutionalEmailValidator.isValid(emailConta)) {
                    onError("Este código não pertence a uma conta institucional autorizada.")
                    return@addOnSuccessListener
                }
                auth.confirmPasswordReset(oobCode, novaSenha)
                    .addOnSuccessListener {
                        onSuccess(emailConta.orEmpty())
                    }
                    .addOnFailureListener { erro ->
                        onError(
                            erro.localizedMessage
                                ?: "Não foi possível redefinir a senha. Solicite um novo e-mail."
                        )
                    }
            }
            .addOnFailureListener {
                onError("Link ou código de redefinição inválido, expirado ou já utilizado. Solicite um novo e-mail.")
            }
    }

    // Consulta se o usuário confirmou o e-mail
    fun emailVerificado(): Boolean {
        return auth.currentUser?.isEmailVerified == true
    }

    fun entrar(
        email: String,
        senha: String,
        onSuccess: (String) -> Unit,
        onError: (String) -> Unit
    ) {
        if (!InstitutionalEmailValidator.isValid(email)) {
            onError("Informe um e-mail institucional válido.")
            return
        }

        auth.signInWithEmailAndPassword(email.trim(), senha)
            .addOnSuccessListener {
                val usuario = auth.currentUser

                if (usuario == null) {
                    onError("Usuário não encontrado.")
                    return@addOnSuccessListener
                }

                usuario.reload()
                    .addOnSuccessListener {
                        if (usuario.isEmailVerified) {
                            usuario.getIdToken(true)
                                .addOnSuccessListener {
                                    onSuccess(usuario.uid)
                                }
                                .addOnFailureListener { erro ->
                                    auth.signOut()
                                    onError(
                                        erro.localizedMessage
                                            ?: "Erro ao atualizar a autenticação."
                                    )
                                }
                        } else {
                            auth.signOut()
                            onError("Confirme seu e-mail institucional antes de entrar.")
                        }
                    }
                    .addOnFailureListener { erro ->
                        auth.signOut()
                        onError(
                            erro.localizedMessage
                                ?: "Não foi possível verificar o e-mail."
                        )
                    }
            }
            .addOnFailureListener { erro ->
                onError(
                    erro.localizedMessage
                        ?: "E-mail ou senha inválidos."
                )
            }
    }

}
