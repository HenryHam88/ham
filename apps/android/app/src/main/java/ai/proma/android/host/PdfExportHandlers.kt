package ai.proma.android.host

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.pdf.PdfDocument
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import android.print.PrintAttributes
import android.print.PromaPdfPrint
import android.view.View
import android.webkit.WebView
import android.webkit.WebViewClient
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream

/**
 * 科研文稿导出 PDF（Host RPC `pdf.fromHtml`）：
 * 在离屏 WebView 中加载内核写好的 HTML（A4、CSS 分页、SVG 图表），用打印管线输出可选中文字的矢量 PDF。
 * 打印管线不可用的机型退回为逐页位图 PDF（文字不可选，但排版一致）。
 * 参数：htmlPath（应用私有目录下的 .html）、outPath（输出 .pdf）。返回 { path, pages }。
 */
object PdfExportHandlers {
    private const val A4_W_PX = 794   // 210mm @ 96dpi
    private const val A4_H_PX = 1123  // 297mm @ 96dpi

    fun register(ctx: Context) {
        val app = ctx.applicationContext
        HostRpcServer.register("pdf.fromHtml") { p -> fromHtml(app, p) }
    }

    private fun checkInside(ctx: Context, f: File) {
        val path = f.canonicalPath
        val roots = listOfNotNull(ctx.filesDir, ctx.cacheDir, ctx.getExternalFilesDir(null), ctx.dataDir).map { it.canonicalPath }
        if (roots.none { path.startsWith("$it/") }) throw SecurityException("只能读写应用私有目录内的文件")
    }

    private suspend fun fromHtml(ctx: Context, p: JSONObject): Map<String, Any?> {
        val html = File(p.getString("htmlPath"))
        val out = File(p.getString("outPath"))
        checkInside(ctx, html); checkInside(ctx, out)
        if (!html.isFile) throw IllegalArgumentException("找不到要导出的 HTML")
        out.parentFile?.mkdirs()
        val tmp = File(out.parentFile, out.name + ".part")
        try {
            withTimeout(150_000) { render(ctx, html, tmp) }
            if (!tmp.isFile || tmp.length() < 100) throw IllegalStateException("PDF 生成失败（输出为空）")
            if (!tmp.renameTo(out)) { tmp.copyTo(out, overwrite = true); tmp.delete() }
        } finally { tmp.delete() }
        val pages = withContext(Dispatchers.IO) {
            runCatching { ParcelFileDescriptor.open(out, ParcelFileDescriptor.MODE_READ_ONLY).use { PdfRenderer(it).use { r -> r.pageCount } } }.getOrDefault(0)
        }
        return mapOf("path" to out.absolutePath, "pages" to pages)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private suspend fun render(ctx: Context, html: File, out: File) = withContext(Dispatchers.Main) {
        val web = WebView(ctx)
        try {
            web.settings.javaScriptEnabled = false
            web.settings.allowFileAccess = true
            web.settings.blockNetworkLoads = true
            val loaded = CompletableDeferred<Unit>()
            web.webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) { loaded.complete(Unit) }
            }
            web.measure(View.MeasureSpec.makeMeasureSpec(A4_W_PX, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(A4_H_PX, View.MeasureSpec.EXACTLY))
            web.layout(0, 0, A4_W_PX, A4_H_PX)
            val content = withContext(Dispatchers.IO) { html.readText() }
            web.loadDataWithBaseURL("file://${html.parentFile?.absolutePath}/", content, "text/html", "utf-8", null)
            loaded.await()
            delay(400) // 字体与 SVG 排版稳定
            val attrs = PrintAttributes.Builder()
                .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                .setResolution(PrintAttributes.Resolution("pdf", "pdf", 300, 300))
                .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                .build()
            try {
                PromaPdfPrint.write(web.createPrintDocumentAdapter("proma-manuscript"), attrs, out)
            } catch (e: LinkageError) {
                bitmapFallback(web, out)
            }
        } finally {
            web.stopLoading(); web.destroy()
        }
    }

    /** 退路：按 A4 高度把整页内容逐页绘制进 PdfDocument */
    private suspend fun bitmapFallback(web: WebView, out: File) {
        val scale = web.scale.takeIf { it > 0f } ?: 1f
        val totalH = (web.contentHeight * scale).toInt().coerceAtLeast(A4_H_PX).coerceAtMost(A4_H_PX * 60)
        web.measure(View.MeasureSpec.makeMeasureSpec(A4_W_PX, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(totalH, View.MeasureSpec.EXACTLY))
        web.layout(0, 0, A4_W_PX, totalH)
        delay(300)
        val doc = PdfDocument()
        try {
            var y = 0; var n = 1
            while (y < totalH) {
                val page = doc.startPage(PdfDocument.PageInfo.Builder(595, 842, n).create())
                val c: Canvas = page.canvas
                c.scale(595f / A4_W_PX, 595f / A4_W_PX)
                c.translate(0f, -y.toFloat())
                web.draw(c)
                doc.finishPage(page)
                y += A4_H_PX; n++
            }
            withContext(Dispatchers.IO) { FileOutputStream(out).use { doc.writeTo(it) } }
        } finally { doc.close() }
    }
}
