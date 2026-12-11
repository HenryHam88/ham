import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val promaVersion: String = run {
    val pkg = file("../../electron/package.json").readText()
    Regex("\"version\"\\s*:\\s*\"([^\"]+)\"").find(pkg)?.groupValues?.get(1) ?: "0.0.0"
}

val signingProps = Properties().apply {
    val f = file(System.getenv("PROMA_SIGNING_PROPERTIES") ?: "/workspace/proma-android-signing/signing.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

android {
    namespace = "ai.proma.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "ai.proma.android"
        // 决策：最低 Android 10。
        minSdk = 29
        // 符合 W^X：Node 从 nativeLibraryDir 执行；前缀中的工具经 termux-exec 改写为 linker64 启动。
        targetSdk = 34
        versionCode = 14
        // 安卓单独修复版：1.0.1 修复内核启动崩溃，1.0.2 修复宽公式/表格被裁切（桌面版仍为 $promaVersion）
        versionName = "1.0.2"
        buildConfigField("String", "PROMA_VERSION", "\"$promaVersion\"")
    }

    flavorDimensions += "abi"
    productFlavors {
        create("arm64") {
            dimension = "abi"
            ndk { abiFilters += "arm64-v8a" }
            buildConfigField("String", "PREFIX_ARCH", "\"aarch64\"")
        }
        create("x64") {
            dimension = "abi"
            ndk { abiFilters += "x86_64" }
            buildConfigField("String", "PREFIX_ARCH", "\"x86_64\"")
        }
    }

    signingConfigs {
        create("release") {
            if (signingProps.getProperty("storeFile") != null) {
                storeFile = file(signingProps.getProperty("storeFile"))
                storePassword = signingProps.getProperty("storePassword")
                keyAlias = signingProps.getProperty("keyAlias")
                keyPassword = signingProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (signingProps.getProperty("storeFile") != null) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
        debug {
            applicationIdSuffix = ""
        }
    }

    buildFeatures { buildConfig = true }

    androidResources {
        // 运行时压缩包本身已压缩，存储方式放入 APK 便于流式解压
        noCompress += listOf("zip")
    }

    packaging {
        jniLibs { useLegacyPackaging = true }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        abortOnError = false
        checkReleaseBuilds = false
        disable += setOf("OldTargetApi")
    }

    testOptions { unitTests.isReturnDefaultValues = true }
}

kotlin {
    compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.browser:browser:1.8.0")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    implementation("androidx.documentfile:documentfile:1.0.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
