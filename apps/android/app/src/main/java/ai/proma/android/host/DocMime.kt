package ai.proma.android.host

/**
 * 文档 MIME：系统 MimeTypeMap 在不同厂商 / 版本上缺 epub、md、docx 等，先查内置表再回退系统表。
 * 纯 Kotlin（不依赖 Android 类），便于 JVM 单测；系统回退通过 [fallback] 注入。
 */
object DocMime {
    private val TABLE = mapOf(
        "pdf" to "application/pdf",
        "doc" to "application/msword", "dot" to "application/msword", "wps" to "application/vnd.ms-works",
        "docx" to "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" to "application/vnd.ms-excel", "xlsm" to "application/vnd.ms-excel.sheet.macroEnabled.12",
        "xlsx" to "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" to "application/vnd.ms-powerpoint",
        "pptx" to "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "odt" to "application/vnd.oasis.opendocument.text", "ods" to "application/vnd.oasis.opendocument.spreadsheet",
        "odp" to "application/vnd.oasis.opendocument.presentation",
        "rtf" to "application/rtf", "epub" to "application/epub+zip",
        "csv" to "text/csv", "tsv" to "text/tab-separated-values", "txt" to "text/plain", "log" to "text/plain",
        "md" to "text/markdown", "markdown" to "text/markdown", "html" to "text/html", "htm" to "text/html",
        "json" to "application/json", "xml" to "text/xml",
        "png" to "image/png", "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "webp" to "image/webp", "gif" to "image/gif", "svg" to "image/svg+xml",
        "zip" to "application/zip",
    )

    fun of(name: String, fallback: (String) -> String? = { null }): String {
        val ext = name.substringAfterLast('.', "").lowercase()
        return TABLE[ext] ?: fallback(ext) ?: "text/plain".takeIf { ext in TEXT_LIKE } ?: "application/octet-stream"
    }

    private val TEXT_LIKE = setOf("kt", "java", "js", "ts", "tsx", "jsx", "py", "go", "rs", "c", "h", "cpp", "sh", "yml", "yaml", "toml", "ini", "css", "sql")

    /** 保存到「下载」时的文件名：去掉路径分隔符和系统不允许的字符，空名回退 */
    fun safeFileName(name: String, fallback: String = "Proma-file"): String {
        val cleaned = name.replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), "_").trim().trim('.')
        return cleaned.ifBlank { fallback }.take(120)
    }
}
