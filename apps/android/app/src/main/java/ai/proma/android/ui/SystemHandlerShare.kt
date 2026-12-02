package ai.proma.android.ui

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import java.io.File

object SystemHandlerShare {
    fun share(ctx: Context, f: File) {
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", f)
        val i = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        ctx.startActivity(Intent.createChooser(i, "分享日志"))
    }
}
