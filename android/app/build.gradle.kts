plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val buildNo = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()

android {
    namespace = "com.mirrorcast.app"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.mirrorcast.app"
        minSdk = 29          // Android 10+ (dibutuhkan untuk menangkap audio internal)
        targetSdk = 34
        versionCode = buildNo
        versionName = "1.0.$buildNo"
    }

    signingConfigs {
        create("release") {
            // Kunci tetap (ada di repo) supaya tiap versi baru bisa langsung menimpa yang lama.
            storeFile = file("mirrorcast.p12")
            storeType = "pkcs12"
            storePassword = "mirrorcast"
            keyAlias = "mirrorcast"
            keyPassword = "mirrorcast"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }
    lint { checkReleaseBuilds = false }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}
