package ai.proma.android.system

import android.database.Cursor
import android.database.MatrixCursor
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract.Document
import android.provider.DocumentsContract.Root
import android.provider.DocumentsProvider
import android.webkit.MimeTypeMap
import ai.proma.android.R
import ai.proma.android.core.Paths
import java.io.File
import java.io.FileNotFoundException

/**
 * 让系统文件管理器 / 其它应用通过 SAF 访问 Proma 的 HOME（项目、会话文件、工作区）。
 * documentId 即文件绝对路径，只允许 HOME 之内。
 */
class PromaDocumentsProvider : DocumentsProvider() {
    private val rootCols = arrayOf(Root.COLUMN_ROOT_ID, Root.COLUMN_FLAGS, Root.COLUMN_ICON, Root.COLUMN_TITLE, Root.COLUMN_SUMMARY, Root.COLUMN_DOCUMENT_ID, Root.COLUMN_AVAILABLE_BYTES)
    private val docCols = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_MIME_TYPE, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_LAST_MODIFIED, Document.COLUMN_FLAGS, Document.COLUMN_SIZE)

    private fun home(): File = File(Paths.FIXED_DATA_DIR, "home")

    private fun fileFor(docId: String): File {
        val f = File(docId).canonicalFile
        val h = home().canonicalFile
        if (f != h && !f.path.startsWith(h.path + "/")) throw FileNotFoundException("不允许访问 $docId")
        return f
    }

    override fun onCreate(): Boolean = true

    override fun queryRoots(projection: Array<out String>?): Cursor = MatrixCursor(projection ?: rootCols).apply {
        val h = home(); h.mkdirs()
        newRow().add(Root.COLUMN_ROOT_ID, "proma").add(Root.COLUMN_FLAGS, Root.FLAG_SUPPORTS_CREATE or Root.FLAG_SUPPORTS_IS_CHILD or Root.FLAG_LOCAL_ONLY)
            .add(Root.COLUMN_ICON, R.mipmap.ic_launcher).add(Root.COLUMN_TITLE, "Proma")
            .add(Root.COLUMN_SUMMARY, "项目与会话文件").add(Root.COLUMN_DOCUMENT_ID, h.absolutePath).add(Root.COLUMN_AVAILABLE_BYTES, h.freeSpace)
    }

    private fun addRow(c: MatrixCursor, f: File) {
        val dir = f.isDirectory
        var flags = Document.FLAG_SUPPORTS_DELETE or Document.FLAG_SUPPORTS_RENAME
        flags = flags or if (dir) Document.FLAG_DIR_SUPPORTS_CREATE else Document.FLAG_SUPPORTS_WRITE
        c.newRow().add(Document.COLUMN_DOCUMENT_ID, f.absolutePath)
            .add(Document.COLUMN_MIME_TYPE, if (dir) Document.MIME_TYPE_DIR else mime(f.name))
            .add(Document.COLUMN_DISPLAY_NAME, if (f.absolutePath == home().absolutePath) "Proma" else f.name)
            .add(Document.COLUMN_LAST_MODIFIED, f.lastModified()).add(Document.COLUMN_FLAGS, flags).add(Document.COLUMN_SIZE, if (dir) null else f.length())
    }

    private fun mime(name: String) = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"

    override fun queryDocument(documentId: String, projection: Array<out String>?): Cursor =
        MatrixCursor(projection ?: docCols).also { addRow(it, fileFor(documentId)) }

    override fun queryChildDocuments(parentDocumentId: String, projection: Array<out String>?, sortOrder: String?): Cursor =
        MatrixCursor(projection ?: docCols).also { c -> fileFor(parentDocumentId).listFiles()?.sortedBy { it.name.lowercase() }?.forEach { addRow(c, it) } }

    override fun openDocument(documentId: String, mode: String, signal: CancellationSignal?): ParcelFileDescriptor =
        ParcelFileDescriptor.open(fileFor(documentId), ParcelFileDescriptor.parseMode(mode))

    override fun isChildDocument(parentDocumentId: String, documentId: String): Boolean =
        documentId.startsWith(parentDocumentId.trimEnd('/') + "/")

    override fun createDocument(parentDocumentId: String, mimeType: String, displayName: String): String {
        val parent = fileFor(parentDocumentId)
        var f = File(parent, displayName); var n = 1
        while (f.exists()) f = File(parent, "${displayName.substringBeforeLast('.')} ($n)${if (displayName.contains('.')) "." + displayName.substringAfterLast('.') else ""}").also { n++ }
        if (mimeType == Document.MIME_TYPE_DIR) f.mkdirs() else f.createNewFile()
        return f.absolutePath
    }

    override fun deleteDocument(documentId: String) { fileFor(documentId).deleteRecursively() }

    override fun renameDocument(documentId: String, displayName: String): String {
        val f = fileFor(documentId); val t = File(f.parentFile, displayName)
        if (!f.renameTo(t)) throw FileNotFoundException("重命名失败")
        return t.absolutePath
    }

    companion object { const val AUTHORITY = "ai.proma.android.documents" }
}
