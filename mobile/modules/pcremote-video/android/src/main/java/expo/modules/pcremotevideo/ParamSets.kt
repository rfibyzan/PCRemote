package expo.modules.pcremotevideo

internal enum class VideoCodec(val mime: String) { H264("video/avc"), HEVC("video/hevc") }

/**
 * Parameter sets of an Annex-B stream, remembered from its keyframes (they
 * come before the slices). No Android classes here: ParamSetsTest runs on a PC.
 */
internal class ParamSets(val codec: VideoCodec) {
  private var vps: ByteArray? = null // HEVC only
  var sps: ByteArray? = null
    private set
  private var pps: ByteArray? = null

  val complete: Boolean
    get() = sps != null && pps != null && (codec == VideoCodec.H264 || vps != null)

  /** csd-0, csd-1, ... for MediaFormat: H.264 wants SPS and PPS apart, HEVC
   * wants VPS + SPS + PPS in one buffer. Only valid when [complete]. */
  fun codecSpecificData(): List<ByteArray> {
    val s = START + sps!!
    val p = START + pps!!
    return if (codec == VideoCodec.HEVC) listOf(START + vps!! + s + p) else listOf(s, p)
  }

  fun scan(d: ByteArray) {
    val n = d.size
    var i = 0
    var start = -1
    while (i + 3 <= n) {
      if (d[i].toInt() == 0 && d[i + 1].toInt() == 0 && d[i + 2].toInt() == 1) {
        if (start >= 0) take(d, start, i)
        start = i + 3
        if (start < n && isSlice(d[start])) return // no parameter sets after this
        i += 3
      } else {
        i += 1
      }
    }
    if (start in 0 until n) take(d, start, n)
  }

  private fun type(b: Byte) = if (codec == VideoCodec.HEVC) (b.toInt() shr 1) and 0x3f else b.toInt() and 0x1f

  private fun isSlice(b: Byte) = type(b) in (if (codec == VideoCodec.HEVC) 0..31 else 1..5)

  private fun take(d: ByteArray, start: Int, endExclusive: Int) {
    var end = endExclusive
    // A 4-byte start code leaves one zero at the end of the previous NAL.
    while (end > start && d[end - 1].toInt() == 0) end -= 1
    if (end <= start) return
    val nal = d.copyOfRange(start, end)
    if (codec == VideoCodec.HEVC) {
      when (type(d[start])) {
        32 -> vps = nal
        33 -> sps = nal
        34 -> pps = nal
      }
    } else {
      when (type(d[start])) {
        7 -> sps = nal
        8 -> pps = nal
      }
    }
  }

  private companion object {
    val START = byteArrayOf(0, 0, 0, 1)
  }
}
