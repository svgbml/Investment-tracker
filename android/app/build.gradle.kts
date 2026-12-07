import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

// Ondertekenen met een eigen sleutel als de CI die meegeeft (zie android/README.md); anders de debugsleutel
val sleutelPad: String? = System.getenv("ANDROID_KEYSTORE_PAD")?.takeIf { it.isNotBlank() && file(it).exists() }

android {
    namespace = "nl.svgbml.investeringstracker"
    compileSdk = 36

    defaultConfig {
        applicationId = "nl.svgbml.investeringstracker"
        minSdk = 26
        targetSdk = 36
        versionCode = (System.getenv("VERSIE_CODE") ?: "1").toInt()
        versionName = System.getenv("VERSIE_NAAM") ?: "0.1.0"
    }

    signingConfigs {
        if (sleutelPad != null) {
            create("eigen") {
                storeFile = file(sleutelPad)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASS")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASS")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (sleutelPad != null) signingConfigs.getByName("eigen") else signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
    }

    testOptions {
        unitTests.isIncludeAndroidResources = true
    }

    lint {
        abortOnError = false
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.work:work-runtime-ktx:2.10.5")
    implementation("androidx.datastore:datastore-preferences:1.1.7")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")

    implementation(platform("androidx.compose:compose-bom:2025.10.00"))
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.16")
    testImplementation("androidx.test:core:1.7.0")
}

// ./gradlew testDebugUnitTest --tests '*VoorbeeldTest' -Pvoorbeelden tekent alle widgets naar app/build/voorbeelden
tasks.withType<Test>().configureEach {
    if (project.hasProperty("voorbeelden")) systemProperty("voorbeelden", layout.buildDirectory.dir("voorbeelden").get().asFile.absolutePath)
}
