package ai.proma.android.core

import org.json.JSONObject
import java.io.File

/**
 * 原生界面（启动 / 恢复 / 失败页）的语言：读取内核配置 ~/.proma/settings.json 的
 * uiLanguage（"en"）或 englishLearning.enabled。读不到时为中文。结果缓存 5 秒。
 */
object UiLang {
    @Volatile private var cached = false
    @Volatile private var checkedAt = 0L

    fun isEnglish(): Boolean {
        val now = System.currentTimeMillis()
        if (now - checkedAt < 5_000) return cached
        cached = try {
            val f = File(File(Paths.FIXED_DATA_DIR, "home"), ".proma/settings.json")
            if (!f.isFile) false else {
                val json = JSONObject(f.readText())
                json.optString("uiLanguage") == "en" || json.optJSONObject("englishLearning")?.optBoolean("enabled") == true
            }
        } catch (_: Exception) { false }
        checkedAt = now
        return cached
    }

    /** 按当前语言取文案 */
    fun tr(zh: String, en: String): String = if (isEnglish()) en else zh
}
