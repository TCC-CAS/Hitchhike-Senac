import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.ksp)
    id("com.google.gms.google-services")
}

android {
    namespace = "com.example.hitchhike"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.example.hitchhike"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        // URL base do backend de pagamentos (sem segredos). Defina em local.properties:
        // hitchhike.pagamentosBaseUrl=https://seu-backend
        val props = Properties().apply {
            val arq = rootProject.file("local.properties")
            if (arq.exists()) arq.inputStream().use { load(it) }
        }
        val urlPagamentos = (props.getProperty("hitchhike.pagamentosBaseUrl") ?: "").trim()
        buildConfigField("String", "PAGAMENTOS_BASE_URL", "\"$urlPagamentos\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        // APK separado para o backend real. Não modifica a variante debug da demonstração.
        create("producao") {
            initWith(getByName("release"))
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += listOf("release")
            buildConfigField(
                "String",
                "PAGAMENTOS_BASE_URL",
                "\"https://hitchhike-producao-production.up.railway.app\""
            )
        }
        // Entrega acadêmica: Firebase original e backend de demonstração validado.
        create("apresentacao") {
            initWith(getByName("release"))
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += listOf("release")
            buildConfigField("String", "PAGAMENTOS_BASE_URL", "\"https://hitchihikeadm.up.railway.app\"")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    kotlinOptions {
        jvmTarget = "11"
    }
    buildFeatures {
        viewBinding = true
        buildConfig = true
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.appcompat)
    implementation(libs.material)
    implementation(libs.androidx.activity)
    implementation(libs.androidx.constraintlayout)
    implementation(libs.androidx.browser)
    implementation(libs.androidx.room.runtime)
    implementation(libs.androidx.room.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    ksp(libs.androidx.room.compiler)
    testImplementation(libs.junit)
    androidTestImplementation(libs.androidx.junit)
    androidTestImplementation(libs.androidx.espresso.core)

    // Firebase Authentication
    implementation(platform("com.google.firebase:firebase-bom:34.4.0"))
    implementation("com.google.firebase:firebase-auth")
    implementation("com.google.firebase:firebase-firestore")
}
