package com.example.hitchhike

import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.sqlite.db.SupportSQLiteOpenHelper
import androidx.sqlite.db.framework.FrameworkSQLiteOpenHelperFactory
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.hitchhike.data.AppDatabase
import com.example.hitchhike.ui.CadastroActivity
import com.google.android.material.textfield.TextInputLayout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CadastroECnhTest {
    @Test
    fun cadastroOrientaNomeCompletoConformeDocumento() {
        ActivityScenario.launch(CadastroActivity::class.java).use { tela ->
            tela.onActivity { atividade ->
                val campoNome = atividade.findViewById<TextInputLayout>(R.id.tilNome)
                assertEquals("Nome completo", campoNome.hint.toString())
                assertTrue(campoNome.helperText.toString().contains("documento oficial"))
            }
        }
    }

    @Test
    fun migracaoAdicionaCategoriaSemReescreverCadastro() {
        val configuracao = SupportSQLiteOpenHelper.Configuration.builder(ApplicationProvider.getApplicationContext())
            .callback(object : SupportSQLiteOpenHelper.Callback(6) {
                override fun onCreate(db: SupportSQLiteDatabase) {
                    db.execSQL("CREATE TABLE usuarios (id INTEGER PRIMARY KEY, nome TEXT, cnhTipoHabilitacao TEXT)")
                }

                override fun onUpgrade(db: SupportSQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
            })
            .build()

        FrameworkSQLiteOpenHelperFactory().create(configuracao).use { helper ->
            val db = helper.writableDatabase
            db.execSQL("INSERT INTO usuarios VALUES (1, 'Pessoa Teste', 'DEFINITIVA')")
            AppDatabase.MIGRATION_6_7.migrate(db)
            db.query("SELECT nome, cnhTipoHabilitacao, cnhCategoria FROM usuarios WHERE id = 1").use { linha ->
                assertTrue(linha.moveToFirst())
                assertEquals("Pessoa Teste", linha.getString(0))
                assertEquals("DEFINITIVA", linha.getString(1))
                assertTrue(linha.isNull(2))
            }
        }
    }
}
