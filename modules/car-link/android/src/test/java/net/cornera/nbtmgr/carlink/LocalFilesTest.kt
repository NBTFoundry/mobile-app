// SPDX-License-Identifier: MPL-2.0
package net.cornera.nbtmgr.carlink
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.nio.file.Files
class LocalFilesTest {
  @Test fun boundedRangesStayInPrivateStorage() {
    val root = Files.createTempDirectory("nbt-local-files").toFile()
    val outside = File.createTempFile("nbt-outside", ".nbt")
    try {
      val source = File(root, "app.nbt").apply { writeBytes(ByteArray(100) { it.toByte() }) }
      val files = LocalFiles(listOf(root))
      assertArrayEquals(byteArrayOf(10, 11, 12), files.readRange("file://" + source.absolutePath, 10, 3))
      for ((offset, count) in listOf(-1L to 1, 0L to 65537, 99L to 2, Long.MAX_VALUE to 1)) {
        try { files.readRange("file://" + source.absolutePath, offset, count); fail("range accepted") }
        catch (_: LinkException) { }
      }
      try { files.readRange("file://" + outside.absolutePath, 0, 1); fail("outside root") }
      catch (_: LinkException) { }
    } finally { root.deleteRecursively(); outside.delete() }
  }
}
