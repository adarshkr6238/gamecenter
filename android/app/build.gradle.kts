plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "dev.gamecenter.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "dev.gamecenter.app"
        minSdk = 24
        targetSdk = 35
        versionCode = 3
        versionName = "0.3.0"

        // Change this one value to point the app at production or a preview.
        buildConfigField("String", "SITE_URL", "\"https://gamecenter-f48oo8.freebuff.site\"")
    }

    buildFeatures {
        buildConfig = true
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}
