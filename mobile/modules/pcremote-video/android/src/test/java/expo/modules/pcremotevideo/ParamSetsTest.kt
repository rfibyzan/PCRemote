package expo.modules.pcremotevideo

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** cd mobile/android && ./gradlew :pcremote-video:testDebugUnitTest */
class ParamSetsTest {
  private fun bytes(vararg v: Int) = ByteArray(v.size) { v[it].toByte() }
  private val long = bytes(0, 0, 0, 1)
  private val short = bytes(0, 0, 1)

  private val sps = bytes(0x67, 0x64, 0, 0x28)
  private val pps = bytes(0x68, 0xee, 0x3c)
  private val idr = bytes(0x65, 0x88, 0x84)

  private val vps5 = bytes(0x40, 1, 0x0c)
  private val sps5 = bytes(0x42, 1, 1, 0x60)
  private val pps5 = bytes(0x44, 1, 0xc1)
  private val idr5 = bytes(0x26, 1, 0xaf)

  @Test
  fun h264KeepsSpsAndPpsInTheirOwnBuffers() {
    val p = ParamSets(VideoCodec.H264)
    assertFalse(p.complete)
    p.scan(long + sps + short + pps + long + idr)
    assertTrue(p.complete)
    val csd = p.codecSpecificData()
    assertEquals(2, csd.size)
    assertArrayEquals(long + sps, csd[0])
    assertArrayEquals(long + pps, csd[1])
    assertArrayEquals(sps, p.sps)
  }

  @Test
  fun hevcPutsVpsSpsPpsInOneBuffer() {
    val p = ParamSets(VideoCodec.HEVC)
    p.scan(long + vps5 + long + sps5)
    assertFalse("PPS still missing", p.complete)
    p.scan(long + vps5 + long + sps5 + long + pps5 + long + idr5)
    assertTrue(p.complete)
    val csd = p.codecSpecificData()
    assertEquals(1, csd.size)
    assertArrayEquals(long + vps5 + long + sps5 + long + pps5, csd[0])
    assertArrayEquals(sps5, p.sps)
  }

  @Test
  fun stopsAtTheFirstSlice() {
    val p = ParamSets(VideoCodec.HEVC)
    p.scan(long + vps5 + long + sps5 + long + idr5 + long + pps5)
    assertFalse(p.complete)
  }

  @Test
  fun aNewSpsReplacesTheOldOne() {
    val p = ParamSets(VideoCodec.HEVC)
    p.scan(long + vps5 + long + sps5 + long + pps5 + long + idr5)
    val other = bytes(0x42, 1, 1, 0x61, 7)
    p.scan(long + vps5 + long + other + long + pps5 + long + idr5)
    assertArrayEquals(other, p.sps)
  }
}
