const { ipcRenderer } = require('electron');
const { patchConfig } = require('./h264.js');
const $ = s => document.querySelector(s);
const canvas = $('#screen'), g = canvas.getContext('2d', { alpha: false, desynchronized: true });
let clean = false, isFs = false, muted = false;

let vdec = null, adec = null, actx = null, gain = null;
let cfg = new Uint8Array(0), gotKey = false, nextT = 0, frames = 0, decMs = 0;
const sent = new Map();

const cat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };

// Ambil profile/level dari SPS (Annex-B) untuk string codec "avc1.PPCCLL"
function codecFromSps(d) {
  for (let i = 0; i + 6 < d.length; i++) {
    if (d[i] === 0 && d[i + 1] === 0 && (d[i + 2] === 1 || (d[i + 2] === 0 && d[i + 3] === 1))) {
      const s = i + (d[i + 2] === 1 ? 3 : 4);
      if ((d[s] & 0x1f) === 7)
        return 'avc1.' + [d[s + 1], d[s + 2], d[s + 3]].map(b => b.toString(16).padStart(2, '0')).join('');
    }
  }
  return 'avc1.42e01f';
}

function videoConfig(d) {
  cfg = patchConfig(d); gotKey = false; sent.clear();
  if (vdec && vdec.state !== 'closed') vdec.close();
  vdec = new VideoDecoder({
    output: show,
    error: e => note('Decoder video error: ' + e.message)
  });
  vdec.configure({ codec: codecFromSps(d), optimizeForLatency: true });
}

function videoFrame(flags, pts, d) {
  if (!vdec || vdec.state !== 'configured') return;
  const key = (flags & 1) === 1;
  if (!gotKey && !key) return;
  gotKey = true;
  if (sent.size > 300) sent.clear();
  sent.set(pts, performance.now());
  vdec.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: pts, data: key ? cat(cfg, d) : d }));
}

function audioConfig(d) {
  if (!actx) {
    actx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
    gain = actx.createGain(); gain.connect(actx.destination); gain.gain.value = muted ? 0 : 1;
  }
  actx.resume(); nextT = 0;
  if (adec && adec.state !== 'closed') adec.close();
  adec = new AudioDecoder({ output: playAudio, error: e => note('Decoder audio error: ' + e.message) });
  adec.configure({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, description: d });
}

function audioFrame(pts, d) {
  if (adec && adec.state === 'configured')
    adec.decode(new EncodedAudioChunk({ type: 'key', timestamp: pts, data: d }));
}

function playAudio(ad) {
  const n = ad.numberOfFrames, buf = actx.createBuffer(ad.numberOfChannels, n, ad.sampleRate);
  for (let c = 0; c < ad.numberOfChannels; c++) {
    const a = new Float32Array(n);
    ad.copyTo(a, { planeIndex: c, format: 'f32-planar' });
    buf.copyToChannel(a, c);
  }
  ad.close();
  const src = actx.createBufferSource(); src.buffer = buf; src.connect(gain);
  const now = actx.currentTime;
  if (nextT < now + 0.01 || nextT > now + 0.15) nextT = now + 0.04; // jaga latensi audio tetap rendah
  src.start(nextT); nextT += buf.duration;
}

function show(f) { // tampilkan frame segera setelah di-decode (tanpa menunggu refresh)
  const t = sent.get(f.timestamp);
  if (t !== undefined) { decMs = decMs * 0.9 + (performance.now() - t) * 0.1; sent.delete(f.timestamp); }
  if (canvas.width !== f.displayWidth || canvas.height !== f.displayHeight) {
    canvas.width = f.displayWidth; canvas.height = f.displayHeight;
    if (clean) ipcRenderer.send('clean', { w: canvas.width, h: canvas.height }); // HP diputar
  }
  g.drawImage(f, 0, 0); f.close(); frames++;
}
setInterval(() => {
  if (!$('#wait').hidden) { $('#stats').innerHTML = '&nbsp;'; frames = 0; return; }
  const snd = actx && nextT ? ` · suara ${Math.max(0, Math.round((nextT - actx.currentTime) * 1000))} ms` : '';
  $('#stats').textContent = `${canvas.width}×${canvas.height} · ${frames} fps · dekode ${Math.round(decMs)} ms${snd}`; frames = 0;
}, 1000);

ipcRenderer.on('packet', (_e, p) => {
  try {
    if (p.type === 1) videoConfig(p.data);
    else if (p.type === 2) videoFrame(p.flags, p.pts, p.data);
    else if (p.type === 3) audioConfig(p.data);
    else if (p.type === 4) audioFrame(p.pts, p.data);
  } catch (e) { note(e.message); }
});

function note(t) { $('#conn').textContent = t; }

ipcRenderer.on('state', (_e, s) => {
  $('#wait').hidden = s.connected;
  $('#dot').classList.toggle('on', s.connected);
  note(s.connected ? 'HP terhubung' : 'Menunggu HP…');
  if (!s.connected) {
    if (vdec && vdec.state !== 'closed') vdec.close();
    if (adec && adec.state !== 'closed') adec.close();
    g.clearRect(0, 0, canvas.width, canvas.height);
  }
});
ipcRenderer.on('fatal', (_e, m) => note(m));

// ---- Antarmuka ----
let usbTimer = null;
async function pollUsb(force) {
  const r = await ipcRenderer.invoke('usb', force);
  $('#usbMsg').textContent = r.msg; $('#usbMsg').classList.toggle('ok', r.ok);
}
function setMode(m) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.dataset.mode === m));
  $('#usb').hidden = m !== 'usb'; $('#wifi').hidden = m !== 'wifi';
  clearInterval(usbTimer);
  if (m === 'usb') { pollUsb(true); usbTimer = setInterval(() => pollUsb(false), 3000); }
}
document.querySelectorAll('.tab').forEach(t => t.onclick = () => setMode(t.dataset.mode));
$('#usbBtn').onclick = () => pollUsb(true);

function toggleMute() {
  muted = !muted;
  if (gain) gain.gain.value = muted ? 0 : 1;
  $('#mute').textContent = muted ? 'Nyalakan suara' : 'Matikan suara';
}
function layout() { document.body.classList.toggle('clean', clean || isFs); }
function toggleClean() {
  clean = !clean; layout();
  ipcRenderer.send('clean', clean ? { w: canvas.width, h: canvas.height } : null);
}
$('#mute').onclick = toggleMute;
$('#full').onclick = () => ipcRenderer.send('fullscreen');
$('#win').onclick = toggleClean;
$('#stage').ondblclick = () => (clean || isFs) ? ipcRenderer.send('fullscreen') : toggleClean();
document.addEventListener('contextmenu', e => { e.preventDefault(); ipcRenderer.send('menu', { clean, muted }); });
document.addEventListener('keydown', e => {
  if (e.key === 'F11') ipcRenderer.send('fullscreen');
  else if (e.key === 'Escape') { if (isFs) ipcRenderer.send('fullscreen'); else if (clean) toggleClean(); }
});
ipcRenderer.on('fs', (_e, on) => { isFs = on; layout(); });
ipcRenderer.on('act', (_e, a) => { if (a === 'clean') toggleClean(); else if (a === 'mute') toggleMute(); });

ipcRenderer.invoke('info').then(i => {
  $('#ips').innerHTML = i.ips.length
    ? i.ips.map(ip => `<code>${ip}</code>`).join('')
    : '<span class="sub">Tidak ada jaringan aktif.</span>';
});
setMode('usb');
