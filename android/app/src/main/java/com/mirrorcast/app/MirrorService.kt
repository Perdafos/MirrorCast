package com.mirrorcast.app

import android.app.*
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.*
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.*
import android.util.DisplayMetrics
import android.view.Display
import android.view.Surface
import java.io.BufferedOutputStream
import java.io.DataOutputStream
import java.net.InetSocketAddress
import java.net.Socket

/**
 * Protokol (big-endian), tiap paket: [type:1][flags:1][pts_us:8][len:4][payload]
 *   type 1 = konfigurasi video (SPS/PPS, Annex-B)   type 2 = frame video H.264 (flags bit0 = keyframe)
 *   type 3 = konfigurasi audio (AudioSpecificConfig) type 4 = frame audio AAC-LC 48 kHz stereo
 */
class MirrorService : Service() {
    companion object {
        const val PORT = 27183
        @Volatile var running = false
        @Volatile var lastStatus = "Siap"
        @Volatile var onStatus: ((String) -> Unit)? = null
        fun post(s: String) { lastStatus = s; onStatus?.invoke(s) }
    }

    private val lock = Any()
    @Volatile private var alive = false
    @Volatile private var resized = false
    private var out: DataOutputStream? = null
    private var socket: Socket? = null
    private var proj: MediaProjection? = null
    private var dpi = 320
    private var maxSide = 1280
    private var bitrate = 6_000_000
    private var wantAudio = true
    private var failMsg: String? = null
    private lateinit var dm: DisplayManager
    private val listener = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(id: Int) {}
        override fun onDisplayRemoved(id: Int) {}
        override fun onDisplayChanged(id: Int) { resized = true }
    }

    override fun onBind(i: Intent?): IBinder? = null

    override fun onStartCommand(i: Intent?, flags: Int, startId: Int): Int {
        if (i == null || running) return START_NOT_STICKY
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel("mc", "Mirroring", NotificationManager.IMPORTANCE_LOW))
        val n = Notification.Builder(this, "mc")
            .setContentTitle("MirrorCast").setContentText("Layar sedang dikirim ke laptop")
            .setSmallIcon(android.R.drawable.ic_menu_share).build()
        startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)

        running = true; alive = true; failMsg = null
        @Suppress("DEPRECATION") val data = i.getParcelableExtra<Intent>("data")!!
        val code = i.getIntExtra("code", 0)
        val host = i.getStringExtra("host") ?: "127.0.0.1"
        wantAudio = i.getBooleanExtra("audio", true)
        when (i.getIntExtra("q", 12)) {
            11 -> { maxSide = 960; bitrate = 3_000_000 }
            13 -> { maxSide = 1920; bitrate = 12_000_000 }
            else -> { maxSide = 1280; bitrate = 6_000_000 }
        }
        dm = getSystemService(DISPLAY_SERVICE) as DisplayManager
        Thread { session(code, data, host) }.start()
        return START_NOT_STICKY
    }

    private fun session(code: Int, data: Intent, host: String) {
        try {
            post("Menghubungkan ke $host …")
            val s = Socket()
            s.tcpNoDelay = true
            s.sendBufferSize = 128 * 1024 // buffer kecil: data tidak menumpuk saat koneksi tersendat
            s.trafficClass = 0x10
            s.connect(InetSocketAddress(host, PORT), 5000)
            socket = s
            out = DataOutputStream(BufferedOutputStream(s.getOutputStream(), 1 shl 16))

            val p = (getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager).getMediaProjection(code, data)
            proj = p
            val main = Handler(Looper.getMainLooper())
            p.registerCallback(object : MediaProjection.Callback() { override fun onStop() { stopSelf() } }, main)
            dm.registerDisplayListener(listener, main)

            val granted = checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
            val audio = wantAudio && granted
            if (audio) Thread { audioLoop(p) }.start()
            post(when {
                audio -> "Mirroring aktif (layar + audio)"
                !wantAudio -> "Mirroring aktif (layar saja)"
                else -> "Mirroring aktif (tanpa audio: izin ditolak)"
            })
            videoLoop(p)
        } catch (e: Exception) {
            if (alive) {
                failMsg = if (host == "127.0.0.1")
                    "Gagal terhubung. Pastikan MirrorCast Desktop terbuka dan kabel USB terdeteksi di sana."
                else "Gagal/terputus (${e.message}). Cek IP dan pastikan MirrorCast Desktop terbuka."
                stopSelf()
            }
        }
    }

    private fun send(type: Int, flags: Int, pts: Long, d: ByteArray) {
        synchronized(lock) {
            val o = out ?: return
            o.writeByte(type); o.writeByte(flags); o.writeLong(pts); o.writeInt(d.size); o.write(d); o.flush()
        }
    }

    private fun captureSize(): Pair<Int, Int> {
        val m = DisplayMetrics()
        @Suppress("DEPRECATION") dm.getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(m)
        dpi = m.densityDpi
        val s = minOf(1f, maxSide.toFloat() / maxOf(m.widthPixels, m.heightPixels))
        return ((m.widthPixels * s).toInt() and 7.inv()) to ((m.heightPixels * s).toInt() and 7.inv())
    }

    private fun newEncoder(w: Int, h: Int): Pair<MediaCodec, Surface> {
        val f = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, w, h).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
            setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
            setInteger(MediaFormat.KEY_FRAME_RATE, 60)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2)
            setInteger(MediaFormat.KEY_PRIORITY, 0)
            // Baseline = tanpa B-frame, sehingga decoder di laptop menampilkan frame tanpa menunda
            setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline)
            setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0)
            setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 100_000L) // layar diam tetap mengirim frame
            if (Build.VERSION.SDK_INT >= 30) setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
        }
        val c = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
        val cbr = MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR
        if (c.codecInfo.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC).encoderCapabilities.isBitrateModeSupported(cbr))
            f.setInteger(MediaFormat.KEY_BITRATE_MODE, cbr) // bitrate stabil = latensi stabil
        c.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        val sf = c.createInputSurface()
        c.start()
        return c to sf
    }

    private fun videoLoop(p: MediaProjection) {
        var (w, h) = captureSize()
        var enc = newEncoder(w, h)
        val vd: VirtualDisplay = p.createVirtualDisplay(
            "MirrorCast", w, h, dpi, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, enc.second, null, null)
        val info = MediaCodec.BufferInfo()
        try {
            while (alive) {
                if (resized) { // rotasi layar -> encoder baru dengan ukuran baru
                    resized = false
                    val (nw, nh) = captureSize()
                    if (nw != w || nh != h) {
                        w = nw; h = nh
                        val ne = newEncoder(w, h)
                        vd.resize(w, h, dpi)
                        vd.surface = ne.second
                        runCatching { enc.first.stop(); enc.first.release() }
                        enc = ne
                    }
                }
                val i = enc.first.dequeueOutputBuffer(info, 10_000)
                if (i < 0) continue
                val buf = enc.first.getOutputBuffer(i)!!
                val b = ByteArray(info.size)
                buf.position(info.offset); buf.get(b)
                enc.first.releaseOutputBuffer(i, false)
                if ((info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) send(1, 0, 0, b)
                else send(2, if ((info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0) 1 else 0, info.presentationTimeUs, b)
            }
        } finally {
            runCatching { enc.first.stop(); enc.first.release() }
            runCatching { vd.release() }
        }
    }

    private fun audioLoop(p: MediaProjection) {
        var rec: AudioRecord? = null
        var enc: MediaCodec? = null
        try {
            val cfg = AudioPlaybackCaptureConfiguration.Builder(p)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUsage(AudioAttributes.USAGE_GAME)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .build()
            val fmt = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(48000).setChannelMask(AudioFormat.CHANNEL_IN_STEREO).build()
            val min = AudioRecord.getMinBufferSize(48000, AudioFormat.CHANNEL_IN_STEREO, AudioFormat.ENCODING_PCM_16BIT)
            val r = AudioRecord.Builder().setAudioFormat(fmt)
                .setBufferSizeInBytes(maxOf(min, 8192)).setAudioPlaybackCaptureConfig(cfg).build()
            rec = r

            val af = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, 48000, 2).apply {
                setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
                setInteger(MediaFormat.KEY_BIT_RATE, 128_000)
            }
            val e = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
            e.configure(af, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            e.start()
            enc = e
            r.startRecording()

            val pcm = ByteArray(4096) // 1024 sampel stereo 16-bit = 1 frame AAC
            val info = MediaCodec.BufferInfo()
            var pts = 0L
            while (alive) {
                var n = 0
                while (n < pcm.size && alive) {
                    val got = r.read(pcm, n, pcm.size - n)
                    if (got < 0) return
                    n += got
                }
                val ii = e.dequeueInputBuffer(10_000)
                if (ii >= 0) {
                    val ib = e.getInputBuffer(ii)!!
                    ib.clear(); ib.put(pcm, 0, n)
                    e.queueInputBuffer(ii, 0, n, pts, 0)
                    pts += 1024L * 1_000_000L / 48000L
                }
                while (true) {
                    val oi = e.dequeueOutputBuffer(info, 0)
                    if (oi == MediaCodec.INFO_TRY_AGAIN_LATER) break
                    if (oi < 0) continue
                    val ob = e.getOutputBuffer(oi)!!
                    val b = ByteArray(info.size)
                    ob.position(info.offset); ob.get(b)
                    e.releaseOutputBuffer(oi, false)
                    val cfgFrame = (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0
                    send(if (cfgFrame) 3 else 4, 0, info.presentationTimeUs, b)
                }
            }
        } catch (e: Exception) {
            if (alive) post("Mirroring aktif (audio gagal: ${e.message})")
        } finally {
            runCatching { rec?.stop(); rec?.release() }
            runCatching { enc?.stop(); enc?.release() }
        }
    }

    override fun onDestroy() {
        alive = false
        runCatching { dm.unregisterDisplayListener(listener) }
        runCatching { socket?.close() }
        runCatching { proj?.stop() }
        running = false
        post(failMsg ?: "Berhenti")
        super.onDestroy()
    }
}
