package com.example.hitchhike

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.example.hitchhike.data.CaronaFirestore
import com.example.hitchhike.data.CaronaFirestoreRepository
import com.example.hitchhike.data.ElegibilidadeMotorista
import com.example.hitchhike.data.EstadoMotorista
import com.google.android.gms.tasks.Tasks
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.Timestamp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.Source
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.net.HttpURLConnection
import java.net.URL
import java.util.Date
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class PublicacaoCaronaTest {
    // Requer Auth e Firestore do projeto demo-hitchhike nas portas abaixo, com adb reverse.
    @Test
    fun publicaComCategoriaBETipoDefinitivaLidosDoPerfilNoFirestore() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("firebaseLocal") == "true")
        val contexto = ApplicationProvider.getApplicationContext<android.content.Context>()
        val app = FirebaseApp.initializeApp(
            contexto,
            FirebaseOptions.Builder()
                .setProjectId(PROJETO)
                .setApplicationId("1:123456789:android:0123456789abcdef")
                .setApiKey("chave-ficticia-do-emulador")
                .build(),
            "publicacao-emulador-${UUID.randomUUID()}"
        )
        try {
            val auth = FirebaseAuth.getInstance(app).apply { useEmulator(HOST, PORTA_AUTH) }
            val firestore = FirebaseFirestore.getInstance(app).apply { useEmulator(HOST, PORTA_FIRESTORE) }
            val email = "motorista-teste-${UUID.randomUUID()}@senacsp.edu.br"
            val senha = "teste-${UUID.randomUUID()}"
            postarFixture(
                PORTA_AUTH,
                "/identitytoolkit.googleapis.com/v1/projects/$PROJETO/accounts",
                JSONObject().put("email", email).put("password", senha).put("emailVerified", true)
            )
            val usuario = checkNotNull(Tasks.await(auth.signInWithEmailAndPassword(email, senha), 20, TimeUnit.SECONDS).user)
            assertTrue(usuario.isEmailVerified)

            val repository = CaronaFirestoreRepository(firestore, auth)
            val carona = CaronaFirestore(
                origem = "Estação Socorro",
                destino = "Senac Santo Amaro",
                dataHoraSaida = Timestamp(Date(System.currentTimeMillis() + TimeUnit.HOURS.toMillis(1))),
                vagasTotais = 2,
                valor = 2.50
            )
            val campos = JSONObject()
                .put("status", JSONObject().put("stringValue", "ATIVO"))
                .put("condutorValidado", JSONObject().put("booleanValue", true))
                .put("papelAtivo", JSONObject().put("stringValue", "MOTORISTA"))
                .put("cnhValidade", JSONObject().put("stringValue", "2099-12-31"))
                .put("cnhValidadeFimMs", JSONObject().put("integerValue", "4102455599999"))
                .put("cnhRevisaoNecessaria", JSONObject().put("booleanValue", false))
                .put("cnhTipoHabilitacao", JSONObject().put("stringValue", "DEFINITIVA"))
                .put("cnhCategoria", JSONObject().put("stringValue", "B"))

            for (campo in listOf("cnhTipoHabilitacao", "cnhCategoria")) {
                val incompleto = JSONObject(campos.toString()).apply { remove(campo) }
                salvarPerfilNoEmulador(usuario.uid, incompleto)
                val (id, erro) = publicar(repository, carona)
                assertNull(id)
                assertEquals(campo, ElegibilidadeMotorista.mensagemBloqueio(EstadoMotorista.REGULARIZACAO_CNH_NECESSARIA), erro)
            }

            salvarPerfilNoEmulador(usuario.uid, campos)
            val (id, erro) = publicar(repository, carona)
            assertNull(erro, erro)
            assertNotNull(id)
            val gravada = Tasks.await(firestore.collection("caronas").document(requireNotNull(id)).get(Source.SERVER), 20, TimeUnit.SECONDS)
            assertTrue(gravada.exists())
            assertEquals(usuario.uid, gravada.getString("motoristaUid"))
            assertEquals("ABERTA", gravada.getString("status"))
            auth.signOut()
        } finally {
            app.delete()
        }
    }

    private fun publicar(repository: CaronaFirestoreRepository, carona: CaronaFirestore): Pair<String?, String?> {
        val resposta = CompletableFuture<Pair<String?, String?>>()
        repository.publicar(carona, { resposta.complete(it to null) }, { resposta.complete(null to it) })
        return resposta.get(20, TimeUnit.SECONDS)
    }

    private fun salvarPerfilNoEmulador(uid: String, campos: JSONObject) {
        val projeto = "projects/$PROJETO/databases/(default)"
        val documento = JSONObject().put("name", "$projeto/documents/usuarios/$uid").put("fields", campos)
        postarFixture(PORTA_FIRESTORE, "/v1/$projeto/documents:commit", JSONObject().put("writes", JSONArray().put(JSONObject().put("update", documento))))
    }

    private fun postarFixture(porta: Int, caminho: String, dados: JSONObject) {
        val conexao = URL("http://$HOST:$porta$caminho").openConnection() as HttpURLConnection
        try {
            conexao.requestMethod = "POST"
            conexao.instanceFollowRedirects = false
            conexao.connectTimeout = 5_000
            conexao.readTimeout = 10_000
            conexao.doOutput = true
            conexao.setRequestProperty("Authorization", "Bearer owner")
            conexao.setRequestProperty("Content-Type", "application/json")
            conexao.outputStream.use { it.write(dados.toString().toByteArray(Charsets.UTF_8)) }
            val status = conexao.responseCode
            check(status in 200..299) { "Falha HTTP $status ao preparar fixture local na porta $porta." }
        } finally {
            conexao.disconnect()
        }
    }

    private companion object {
        const val PROJETO = "demo-hitchhike"
        const val HOST = "127.0.0.1"
        const val PORTA_AUTH = 19099
        const val PORTA_FIRESTORE = 18080
    }
}
