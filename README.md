# MirrorCast

Mirroring layar + audio HP Android ke laptop Windows. Dua mode: **Kabel (USB)** dan **Wireless (Wi-Fi)**.

- `android/` : aplikasi HP (`MirrorCast.apk`), Android 10+
- `desktop/` : aplikasi laptop (`MirrorCast-Desktop.exe`, portable, adb sudah disertakan)

## Build dan rilis otomatis

Setiap **push ke branch `main`** (selain perubahan file `.md`), GitHub Actions akan:
1. membangun APK dan EXE,
2. membuat **tag baru** `v1.0.<nomor run>` (naik sendiri: v1.0.1, v1.0.2, ...),
3. membuat **Release** berisi `MirrorCast.apk` dan `MirrorCast-Desktop.exe`.

Unduh dari halaman **Releases** di repo. Build juga bisa dijalankan manual lewat tab Actions > Run workflow.
Jika langkah release gagal dengan error 403: Settings > Actions > General > Workflow permissions > pilih
**Read and write permissions**.

APK memakai kunci tanda tangan tetap (`android/app/mirrorcast.p12`), jadi versi baru bisa langsung di-install
menimpa versi lama tanpa uninstall. Kunci ini ada di repo, jadi hanya cocok untuk pemakaian pribadi (bukan Play Store).

## Cara pakai

**Kabel (USB)**
1. HP: aktifkan Opsi Developer > USB debugging, colok kabel, ketuk Izinkan.
2. Laptop: buka MirrorCast Desktop (tab Kabel menampilkan "HP terdeteksi").
3. HP: buka MirrorCast > Kabel (USB) > pilih Kualitas > Mulai mirroring > izinkan rekam layar.

**Wireless**
1. HP dan laptop di Wi-Fi yang sama.
2. Laptop: buka MirrorCast Desktop, lihat IP di tab Wireless (izinkan firewall Windows).
3. HP: pilih Wireless, isi IP, Mulai mirroring.

**Mode jendela (hanya layar HP)**: klik tombol Mode jendela, atau klik dua kali di area layar.
Di mode ini: klik dua kali / F11 = layar penuh, klik kanan = menu (selalu di atas, suara), Esc = kembali ke panel.

**Kualitas** (di HP): Hemat 540p, Lancar 720p (default), Tajam 1080p. Turunkan jika terasa lemot, terutama saat game berat.

**Kirim audio** (di HP): matikan untuk mengirim layar saja (lebih ringan, berguna untuk menguji sumber delay).
Panel di laptop menampilkan `dekode` (waktu decoder memproses frame) dan `suara` (antrean audio) dalam ms.

## Cara kerja

HP meng-encode layar (H.264 Baseline) dan audio internal (AAC) lalu mengirim lewat TCP port 27183 ke laptop.
Mode kabel memakai `adb reverse` (HP menyambung ke `127.0.0.1:27183` yang diteruskan lewat USB);
mode wireless menyambung langsung ke IP laptop. Laptop men-decode dengan WebCodecs (Electron).

## Batasan

- Hanya tampilan (belum bisa mengontrol HP dari laptop).
- Audio internal butuh Android 10+. Aplikasi tertentu (streaming/DRM) memblokir perekaman audio.
- Suara tetap diputar di HP; gunakan tombol Matikan suara di laptop bila terdengar dobel.
- Windows SmartScreen mungkin memperingatkan karena EXE belum bertanda tangan digital: More info > Run anyway.

## Build lokal (opsional)

- APK: `cd android && gradle assembleRelease` (JDK 17, Android SDK 34, Gradle 8.9).
- EXE: taruh `adb.exe`, `AdbWinApi.dll`, `AdbWinUsbApi.dll` di `desktop/adb/`, lalu `cd desktop && npm install && npm run dist`.
- Coba tanpa build: `cd desktop && npm install && npm start`.
