plugins {
    // AGP 9 compiles Kotlin itself (built-in Kotlin), so there's no separate
    // Kotlin plugin. Current GeckoView pulls in AndroidX libraries that need AGP 9.1+.
    id("com.android.application") version "9.5.1" apply false
}
