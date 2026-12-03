package ai.proma.android.host

import org.junit.Assert.assertEquals
import org.junit.Test

class DocMimeTest {
    @Test fun officeAndEbookTypes() {
        assertEquals("application/pdf", DocMime.of("数学分析-不定积分知识点.pdf"))
        assertEquals("application/vnd.openxmlformats-officedocument.wordprocessingml.document", DocMime.of("a.DOCX"))
        assertEquals("application/vnd.ms-excel", DocMime.of("a.xls"))
        assertEquals("application/vnd.ms-powerpoint", DocMime.of("a.ppt"))
        assertEquals("application/epub+zip", DocMime.of("book.epub"))
        assertEquals("text/csv", DocMime.of("t.csv"))
        assertEquals("text/markdown", DocMime.of("README.md"))
    }
    @Test fun codeFilesAreTextAndUnknownIsBinary() {
        assertEquals("text/plain", DocMime.of("main.py"))
        assertEquals("application/octet-stream", DocMime.of("blob.bin"))
        assertEquals("application/octet-stream", DocMime.of("noext"))
    }
    @Test fun systemFallbackIsUsedForUnlistedTypes() {
        assertEquals("audio/mpeg", DocMime.of("a.mp3") { if (it == "mp3") "audio/mpeg" else null })
    }
    @Test fun safeFileNameStripsIllegalCharacters() {
        assertEquals("a_b_c.pdf", DocMime.safeFileName("a/b:c.pdf"))
        assertEquals("Proma-file", DocMime.safeFileName("  ...  "))
        assertEquals("中文 名.pdf", DocMime.safeFileName("中文 名.pdf"))
        assertEquals(120, DocMime.safeFileName("x".repeat(300)).length)
    }
}
