plugins {
    id("com.android.application")
}

// Release builds pass -PsabiVersion=1.2.3 (from the git tag); the version
// code follows it: 1.2.3 -> 1002003.
val sabiVersion = (findProperty("sabiVersion") as String?) ?: "0.1.0"
val sabiVersionCode = sabiVersion.split(".").map { it.toInt() }.let { (a, b, c) -> a * 1_000_000 + b * 1_000 + c }

android {
    namespace = "io.github.kemonoelite.sabigecko"
    // Newest API level AGP 9.5 supports; current GeckoView and AndroidX need a recent one.
    compileSdk = 37

    defaultConfig {
        applicationId = "io.github.kemonoelite.sabigecko"
        minSdk = 26
        targetSdk = 35
        versionCode = sabiVersionCode
        versionName = sabiVersion
        // GeckoView ships native code for every ABI; keep only 64-bit ARM
        // (practically every phone from the last years) to keep the APK small.
        ndk { abiFilters += listOf("arm64-v8a") }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Signed by CI with apksigner.
        }
    }

    buildFeatures { buildConfig = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    // Always the newest GeckoView release at build time: the browser engine
    // gets security fixes every few weeks, so each Sabi Gecko release should
    // carry the latest one.
    implementation("org.mozilla.geckoview:geckoview:+")
    implementation("androidx.core:core-ktx:1.19.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
}
