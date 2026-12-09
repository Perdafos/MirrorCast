const { app, BrowserWindow, ipcMain, Menu, screen } = require('electron');
const net = require('net');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const PORT = 27183;
let win = null, client = null, buf = Buffer.alloc(0);

const adbPath = app.isPackaged ? path.join(process.resourcesPath, 'adb', 'adb.exe') : 'adb';
const send = (ch, payload) => { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); };

function adb(args) {
  return new Promise(res => execFile(adbPath, args, { windowsHide: true, timeout: 15000 },
    (err, out, errout) => res({ ok: !err, out: out || '', err: errout || '', code: err && err.code })));
}

// ---- Server TCP: HP (klien) -> laptop. Dipakai untuk mode kabel (adb reverse) maupun Wi-Fi. ----
const server = net.createServer(sock => {
  if (client) client.destroy();
  client = sock; buf = Buffer.alloc(0);
  sock.setNoDelay(true);
  send('state', { connected: true });
  sock.on('data', d => {
    buf = buf.length ? Buffer.concat([buf, d]) : d;
    while (buf.length >= 14) {
      const len = buf.readUInt32BE(10);
      if (buf.length < 14 + len) break;
      send('packet', {
        type: buf[0], flags: buf[1], pts: Number(buf.readBigUInt64BE(2)),
        data: new Uint8Array(buf.subarray(14, 14 + len)) // salin agar IPC tidak membawa seluruh buffer
      });
      buf = buf.subarray(14 + len);
    }
  });
  sock.on('close', () => { if (client === sock) { client = null; send('state', { connected: false }); } });
  sock.on('error', () => {});
});
server.on('error', e => send('fatal', e.code === 'EADDRINUSE'
  ? `Port ${PORT} sudah dipakai. Tutup instance MirrorCast lain.` : e.message));

// ---- Mode kabel: deteksi HP lewat adb dan pasang adb reverse ----
const configured = new Set();
ipcMain.handle('usb', async (_e, force) => {
  const d = await adb(['devices']);
  if (d.code === 'ENOENT') return { ok: false, msg: 'adb tidak ditemukan di aplikasi ini.' };
  const rows = d.out.split(/\r?\n/).map(l => l.trim().match(/^(\S+)\s+(device|unauthorized|offline)$/)).filter(Boolean);
  const ready = rows.filter(r => r[2] === 'device').map(r => r[1]);
  for (const s of [...configured]) if (!ready.includes(s)) configured.delete(s);
  if (!ready.length) {
    return { ok: false, msg: rows.some(r => r[2] === 'unauthorized')
      ? 'HP belum diizinkan. Ketuk "Izinkan" pada dialog USB debugging di layar HP.'
      : 'HP belum terdeteksi. Colokkan kabel USB dan aktifkan USB debugging di Opsi Developer.' };
  }
  for (const s of ready) if (force || !configured.has(s)) {
    await adb(['-s', s, 'reverse', '--remove', `tcp:${PORT}`]);
    const r = await adb(['-s', s, 'reverse', `tcp:${PORT}`, `tcp:${PORT}`]);
    if (!r.ok) return { ok: false, msg: 'adb reverse gagal: ' + (r.err || r.out) };
    configured.add(s);
  }
  return { ok: true, msg: `HP terdeteksi (${ready[0]}). Buka MirrorCast di HP, pilih Kabel (USB), lalu Mulai.` };
});

ipcMain.handle('info', () => ({
  port: PORT,
  ips: Object.values(os.networkInterfaces()).flat()
    .filter(i => i.family === 'IPv4' && !i.internal).map(i => i.address)
}));

// ---- Mode jendela: hanya layar HP, ukuran jendela mengikuti rasio layar ----
let saved = null, ratio = 0;
ipcMain.on('clean', (_e, d) => {
  if (!d) { // kembali ke tampilan dengan panel
    ratio = 0; win.setAspectRatio(0); win.setMinimumSize(780, 540);
    if (saved && !win.isFullScreen()) win.setBounds(saved);
    saved = null; return;
  }
  ratio = d.w > 16 ? d.w / d.h : 9 / 19.5;
  if (win.isFullScreen()) return;
  if (win.isMaximized()) win.unmaximize();
  if (!saved) saved = win.getBounds();
  const wa = screen.getDisplayMatching(win.getBounds()).workArea;
  let h = Math.round(wa.height * 0.82), w = Math.round(h * ratio);
  if (w > wa.width * 0.9) { w = Math.round(wa.width * 0.9); h = Math.round(w / ratio); }
  win.setAspectRatio(0); win.setMinimumSize(160, 160);
  win.setContentSize(w, h);
  win.setAspectRatio(ratio);
});

function toggleFullscreen() {
  const on = !win.isFullScreen();
  if (on) win.setAspectRatio(0);
  win.setFullScreen(on);
}
ipcMain.on('fullscreen', toggleFullscreen);
ipcMain.on('menu', (_e, s) => {
  Menu.buildFromTemplate([
    { label: s.clean ? 'Tampilkan panel' : 'Mode jendela (hanya layar HP)', click: () => send('act', 'clean') },
    { label: 'Layar penuh', click: toggleFullscreen },
    { label: 'Selalu di atas', type: 'checkbox', checked: win.isAlwaysOnTop(), click: m => win.setAlwaysOnTop(m.checked) },
    { label: s.muted ? 'Nyalakan suara' : 'Matikan suara', click: () => send('act', 'mute') }
  ]).popup({ window: win });
});

app.whenReady().then(() => {
  win = new BrowserWindow({
    width: 1120, height: 740, minWidth: 780, minHeight: 540, backgroundColor: '#181b22',
    autoHideMenuBar: true, title: 'MirrorCast',
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false,
                      autoplayPolicy: 'no-user-gesture-required' }
  });
  win.loadFile('index.html'); // hanya memuat berkas lokal
  win.on('enter-full-screen', () => send('fs', true));
  win.on('leave-full-screen', () => { if (ratio) win.setAspectRatio(ratio); send('fs', false); });
  server.listen(PORT, '0.0.0.0');
});
app.on('window-all-closed', () => app.quit());
