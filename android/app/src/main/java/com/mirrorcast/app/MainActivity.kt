package com.mirrorcast.app

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.view.View
import android.widget.*

class MainActivity : Activity() {
    private lateinit var rg: RadioGroup
    private lateinit var rq: RadioGroup
    private lateinit var cbAudio: CheckBox
    private lateinit var host: EditText
    private lateinit var btn: Button
    private lateinit var status: TextView
    private val prefs by lazy { getSharedPreferences("mc", MODE_PRIVATE) }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun label(t: String, sp: Float, c: String) = TextView(this).apply {
        text = t; textSize = sp; setTextColor(Color.parseColor(c))
    }

    override fun onCreate(b: Bundle?) {
        super.onCreate(b)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(56), dp(24), dp(24))
            setBackgroundColor(Color.parseColor("#181B22"))
        }
        root.addView(label("MirrorCast", 28f, "#FFFFFF"))
        root.addView(label("Cerminkan layar dan audio HP ke laptop", 14f, "#98A1B3"))

        host = EditText(this).apply {
            hint = "IP laptop, mis. 192.168.1.10"
            setText(prefs.getString("host", ""))
            setTextColor(Color.WHITE); setHintTextColor(Color.GRAY)
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
        }
        rg = RadioGroup(this).apply {
            setPadding(0, dp(24), 0, dp(8))
            for ((rid, t) in listOf(1 to "Kabel (USB)", 2 to "Wireless (Wi-Fi)"))
                addView(RadioButton(context).apply { id = rid; text = t; setTextColor(Color.WHITE) })
            check(if (prefs.getString("mode", "usb") == "usb") 1 else 2)
        }
        rg.setOnCheckedChangeListener { _, id -> host.visibility = if (id == 2) View.VISIBLE else View.GONE }
        host.visibility = if (rg.checkedRadioButtonId == 2) View.VISIBLE else View.GONE

        rq = RadioGroup(this).apply {
            setPadding(0, dp(4), 0, dp(8))
            for ((rid, t) in listOf(11 to "Hemat (540p, 3 Mbps)", 12 to "Lancar (720p, 6 Mbps)", 13 to "Tajam (1080p, 12 Mbps)"))
                addView(RadioButton(context).apply { id = rid; text = t; setTextColor(Color.WHITE) })
            check(prefs.getInt("q", 12))
        }
        cbAudio = CheckBox(this).apply {
            text = "Kirim audio"; setTextColor(Color.WHITE)
            isChecked = prefs.getBoolean("audio", true)
        }

        btn = Button(this).apply { setOnClickListener { toggle() } }
        status = label("", 14f, "#6CB6FF").apply { setPadding(0, dp(16), 0, dp(16)) }

        root.addView(rg); root.addView(host)
        root.addView(label("Kualitas (turunkan jika lemot)", 13f, "#98A1B3")); root.addView(rq); root.addView(cbAudio)
        root.addView(btn); root.addView(status)
        root.addView(label(
            "Kabel: colok USB, aktifkan USB debugging, buka MirrorCast Desktop, lalu Mulai.\n\n" +
            "Wireless: HP dan laptop harus satu Wi-Fi. Isi IP yang tampil di MirrorCast Desktop.",
            13f, "#98A1B3"))
        setContentView(root)
    }

    private fun toggle() {
        if (MirrorService.running) { stopService(Intent(this, MirrorService::class.java)); return }
        val wifi = rg.checkedRadioButtonId == 2
        val h = host.text.toString().trim()
        if (wifi && h.isEmpty()) { Toast.makeText(this, "Isi IP laptop dulu", Toast.LENGTH_SHORT).show(); return }
        prefs.edit().putString("mode", if (wifi) "wifi" else "usb").putString("host", h).putInt("q", rq.checkedRadioButtonId).putBoolean("audio", cbAudio.isChecked).apply()

        val need = mutableListOf(Manifest.permission.RECORD_AUDIO)
        if (Build.VERSION.SDK_INT >= 33) need += Manifest.permission.POST_NOTIFICATIONS
        if (need.any { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED })
            requestPermissions(need.toTypedArray(), 1)
        else askCapture()
    }

    override fun onRequestPermissionsResult(code: Int, p: Array<out String>, r: IntArray) = askCapture()

    private fun askCapture() {
        val m = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        startActivityForResult(m.createScreenCaptureIntent(), 100)
    }

    override fun onActivityResult(req: Int, res: Int, data: Intent?) {
        super.onActivityResult(req, res, data)
        if (req != 100 || res != RESULT_OK || data == null) { MirrorService.post("Izin rekam layar ditolak"); return }
        val h = if (rg.checkedRadioButtonId == 2) host.text.toString().trim() else "127.0.0.1"
        startForegroundService(
            Intent(this, MirrorService::class.java)
                .putExtra("code", res).putExtra("data", data).putExtra("host", h).putExtra("q", rq.checkedRadioButtonId).putExtra("audio", cbAudio.isChecked)
        )
    }

    override fun onResume() {
        super.onResume()
        MirrorService.onStatus = { s -> runOnUiThread { render(s) } }
        render(MirrorService.lastStatus)
    }

    override fun onPause() { super.onPause(); MirrorService.onStatus = null }

    private fun render(s: String) {
        status.text = s
        btn.text = if (MirrorService.running) "Hentikan mirroring" else "Mulai mirroring"
    }
}
