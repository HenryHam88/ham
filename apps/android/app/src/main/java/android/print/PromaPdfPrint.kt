package android.print

import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import java.io.File
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine

/**
 * 把 WebView 的 PrintDocumentAdapter 直接写成 PDF 文件（不弹系统打印对话框）。
 * LayoutResultCallback / WriteResultCallback 的构造函数在 SDK 里是包内可见，
 * 所以这个类放在 android.print 包下。调用方需在主线程调用。
 */
object PromaPdfPrint {
    suspend fun write(adapter: PrintDocumentAdapter, attrs: PrintAttributes, out: File): Unit = suspendCancellableCoroutine { cont ->
        val cancel = CancellationSignal()
        cont.invokeOnCancellation { runCatching { cancel.cancel() } }
        adapter.onStart()
        adapter.onLayout(null, attrs, cancel, object : PrintDocumentAdapter.LayoutResultCallback() {
            override fun onLayoutFinished(info: PrintDocumentInfo?, changed: Boolean) {
                val pfd = try {
                    ParcelFileDescriptor.open(out, ParcelFileDescriptor.MODE_CREATE or ParcelFileDescriptor.MODE_TRUNCATE or ParcelFileDescriptor.MODE_READ_WRITE)
                } catch (e: Exception) { adapter.onFinish(); if (cont.isActive) cont.resumeWithException(e); return }
                adapter.onWrite(arrayOf(PageRange.ALL_PAGES), pfd, cancel, object : PrintDocumentAdapter.WriteResultCallback() {
                    override fun onWriteFinished(pages: Array<out PageRange>?) {
                        runCatching { pfd.close() }; adapter.onFinish()
                        if (cont.isActive) cont.resume(Unit)
                    }
                    override fun onWriteFailed(error: CharSequence?) {
                        runCatching { pfd.close() }; adapter.onFinish()
                        if (cont.isActive) cont.resumeWithException(IllegalStateException("PDF 写入失败：${error ?: "未知错误"}"))
                    }
                    override fun onWriteCancelled() {
                        runCatching { pfd.close() }; adapter.onFinish()
                        if (cont.isActive) cont.resumeWithException(IllegalStateException("PDF 写入已取消"))
                    }
                })
            }
            override fun onLayoutFailed(error: CharSequence?) {
                adapter.onFinish()
                if (cont.isActive) cont.resumeWithException(IllegalStateException("PDF 排版失败：${error ?: "未知错误"}"))
            }
            override fun onLayoutCancelled() {
                adapter.onFinish()
                if (cont.isActive) cont.resumeWithException(IllegalStateException("PDF 排版已取消"))
            }
        }, null)
    }
}
