package sh.paseo.files

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest

class PaseoFilesModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw CodedException("ERR_NO_CONTEXT", "No Android context", null)

  override fun definition() = ModuleDefinition {
    Name("PaseoFiles")

    // Copies a local file into the shared Downloads folder. MediaStore needs no permission (minSdk 29).
    AsyncFunction("saveToDownloads") { sourceUri: String, fileName: String, mimeType: String? ->
      val resolver = context.contentResolver
      val values = ContentValues().apply {
        put(MediaStore.Downloads.DISPLAY_NAME, fileName)
        put(MediaStore.Downloads.MIME_TYPE, normalizeMimeType(mimeType, fileName))
        put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
        put(MediaStore.Downloads.IS_PENDING, 1)
      }
      val target = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
        ?: throw CodedException("ERR_SAVE", "Could not create the file in Downloads", null)
      try {
        val input = resolver.openInputStream(Uri.parse(sourceUri))
          ?: throw CodedException("ERR_SAVE", "Could not read the downloaded file", null)
        input.use { source ->
          val output = resolver.openOutputStream(target)
            ?: throw CodedException("ERR_SAVE", "Could not write to Downloads", null)
          output.use { source.copyTo(it) }
        }
        resolver.update(target, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
      } catch (error: Throwable) {
        runCatching { resolver.delete(target, null, null) }
        throw error
      }
      target.toString()
    }

    // Page sizes in PDF points, so the app can lay out pages before rendering them.
    AsyncFunction("readPdfPages") { uri: String ->
      prunePageCache()
      openPdf(uri) { renderer ->
        (0 until renderer.pageCount).map { index ->
          renderer.openPage(index).use { page ->
            requirePageSize(page)
            mapOf("width" to page.width, "height" to page.height)
          }
        }
      }
    }

    // Renders one page to a JPEG in the cache directory and returns its file:// URI. The bitmap is
    // capped at MAX_PAGE_PIXELS so a large page or a dense screen cannot exhaust memory.
    AsyncFunction("renderPdfPage") { uri: String, pageIndex: Int, widthPx: Int ->
      openPdf(uri) { renderer ->
        renderer.openPage(pageIndex).use { page ->
          requirePageSize(page)
          var width = widthPx.coerceIn(1, MAX_PAGE_WIDTH)
          var height = (width.toLong() * page.height / page.width).toInt().coerceAtLeast(1)
          if (width.toLong() * height > MAX_PAGE_PIXELS) {
            val scale = Math.sqrt(MAX_PAGE_PIXELS.toDouble() / (width.toLong() * height))
            width = (width * scale).toInt().coerceAtLeast(1)
            height = (height * scale).toInt().coerceAtLeast(1)
          }
          val out = File(pageCacheDir(), "${sha256(uri)}-$pageIndex-$width.jpg")
          if (out.exists()) return@use Uri.fromFile(out).toString()
          val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
          try {
            bitmap.eraseColor(Color.WHITE)
            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
            // Write then rename, so a reader never sees a half-written page.
            val temp = File.createTempFile("page", ".tmp", out.parentFile)
            val written = FileOutputStream(temp).use { bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it) }
            if (!written || !temp.renameTo(out)) {
              temp.delete()
              throw CodedException("ERR_PDF", "Could not save the rendered page", null)
            }
            Uri.fromFile(out).toString()
          } finally {
            bitmap.recycle()
          }
        }
      }
    }
  }

  private fun <T> openPdf(uri: String, block: (PdfRenderer) -> T): T {
    val descriptor = openDescriptor(uri)
    // PdfRenderer owns the descriptor only once constructed (corrupt or encrypted PDFs throw).
    val renderer = try {
      PdfRenderer(descriptor)
    } catch (error: Throwable) {
      runCatching { descriptor.close() }
      throw CodedException("ERR_PDF", "Could not open the PDF: ${error.message}", error)
    }
    return renderer.use(block)
  }

  private fun requirePageSize(page: PdfRenderer.Page) {
    if (page.width <= 0 || page.height <= 0) {
      throw CodedException("ERR_PDF", "The PDF has a page with no size", null)
    }
  }

  private fun pageCacheDir(): File = File(context.cacheDir, "pdf-pages").apply { mkdirs() }

  // shortcut: age-based eviction on open; switch to a size-capped LRU if PDFs get huge.
  private fun prunePageCache() {
    val cutoff = System.currentTimeMillis() - PAGE_CACHE_MAX_AGE_MS
    pageCacheDir().listFiles()?.forEach { if (it.lastModified() < cutoff) it.delete() }
  }

  private fun sha256(value: String): String =
    MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).joinToString("") { "%02x".format(it) }

  private fun normalizeMimeType(mimeType: String?, fileName: String): String =
    mimeType?.substringBefore(';')?.trim()?.ifEmpty { null }
      ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(fileName.substringAfterLast('.', "").lowercase())
      ?: "application/octet-stream"

  companion object {
    private const val MAX_PAGE_WIDTH = 2048
    private const val MAX_PAGE_PIXELS = 6_000_000L
    private const val PAGE_CACHE_MAX_AGE_MS = 24L * 60 * 60 * 1000
  }

  private fun openDescriptor(uri: String): ParcelFileDescriptor {
    val parsed = Uri.parse(uri)
    if (parsed.scheme == "file" || parsed.scheme == null) {
      return ParcelFileDescriptor.open(File(parsed.path ?: uri), ParcelFileDescriptor.MODE_READ_ONLY)
    }
    return context.contentResolver.openFileDescriptor(parsed, "r")
      ?: throw CodedException("ERR_PDF", "Could not open the PDF", null)
  }
}
