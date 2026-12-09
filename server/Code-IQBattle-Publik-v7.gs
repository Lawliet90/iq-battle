// ============================================================================
// IQ BATTLE — SERVER AKUN PUBLIK (TERPISAH dari Cek Nilai)
// Versi 7 (9 Des 2026): + email wajib + verifikasi + reset password + ganti password.
//   - Daftar akun publik baru WAJIB email aktif: kode verifikasi 6 digit
//     dikirim ke email, baru akun dibuat. Email tersimpan terverifikasi.
//   - Lupa password: mintaReset kirim kode ke email terdaftar;
//     resetPasswordPublik setel password baru (token sesi ikut diputar).
//   - Akun lama: tambahEmail (saat login) untuk pasang/verifikasi email.
//   - Ganti password (saat login): password lama dicek, token diputar.
// ============================================================================
// Proyek Apps Script BARU, terpisah dari "Cek Nilai".
// - Sheet baru khusus IQ Battle (akun publik + profil game).
// - TIDAK menyentuh nilai, PIN, atau S-Points siswa di Cek Nilai.
// - Deploy sebagai Web App: Execute as = pemilik, Access = Anyone.
// - Setelah deploy, salin URL /exec ke konstanta PUBLIC_SERVER_URL di game.
//
// FUNGSI (dipanggil game via doPost JSON {api, ...}):
//   daftarPublik(nama, password, email, kode) -> {ok, token, profil}  // buat akun baru (email+kode wajib)
//   loginPublik(nama, password)  -> {ok, token, profil}  // login akun lama
//   getProfilPublik(nama, token) -> {ok, profil}         // muat profil
//   simpanProfilPublik(nama, token, profil) -> {ok}     // simpan Coin/Berlian/skin/level/XP
//   gantiNama(nama, token, namaBaru) -> {ok, namaTampil, renameCount, berlian, biaya}
//   getLeaderboardPublik() -> {ok, byCoin, byXp}
//   kirimKodeDaftar(email) -> {ok}                        // kode verifikasi pendaftaran
//   mintaReset(nama) -> {ok, email}                       // kirim kode reset ke email terdaftar
//   resetPasswordPublik(nama, kode, passwordBaru) -> {ok} // reset pakai kode (tanpa login)
//   gantiPassword(nama, token, passwordLama, passwordBaru) -> {ok, token} // ganti saat login
//   kirimKodeTambah(nama, token, email) -> {ok}           // kode verifikasi tambah email
//   tambahEmail(nama, token, email, kode) -> {ok, email}  // pasang/verifikasi email akun lama
//
// UID PERMANEN (v4):
//   - Setiap akun publik punya UID 6 karakter ('P' + 5 acak, mis. P7K2X9),
//     diterbitkan saat daftar; akun lama di-backfill saat login berikutnya.
//   - UID TIDAK PERNAH berubah (tidak ikut ganti nama) — dipakai Cari Teman
//     sebagai jalur kedua di samping pencarian nama.
//   - Disimpan di ProfilPublik kolom J. Akun siswa punya UID sendiri ('S...')
//     dari server Cek Nilai — awalan beda supaya tidak tabrakan.
//
// GANTI NAMA TAMPIL (v4):
//   - Nama LOGIN (Nama di AkunPublik) TIDAK PERNAH berubah — itu kunci akun.
//   - Yang diganti hanya NamaTampil (kolom K ProfilPublik, tampil di game,
//     leaderboard, dan directory teman). accountKey Firebase tetap pakai
//     nama login, jadi daftar teman tidak putus saat ganti nama.
//   - Ganti nama PERTAMA gratis, berikutnya 25 Berlian (dipotong server).
//   - RenameCount (kolom L) dihitung server — cek lokal saja bisa diakali.
//   - Nama tampil harus unik (tidak boleh sama dengan Nama login atau
//     NamaTampil akun publik lain, case-insensitive).
//
// FILTER NAMA (v5):
//   - Nama daftar + nama tampil baru ditolak bila mengandung kata jorok,
//     kasar, atau rasis (ID + EN) — penegakan server supaya tidak bisa
//     diakali dengan memanggil API langsung (filter game saja tidak cukup).
//   - Login akun lama TIDAK difilter (akun lama tetap bisa masuk, lalu
//     ganti nama akan kena filter). Nama siswa tidak lewat server ini.
//   - Pencocokan per TOKEN (kata utuh), bukan substring mentah — supaya
//     nama sah tidak ikut ke-block: "Rasul" (mengandung "asu"), "Hassan"
//     ("ass"), "Analisa" ("anal"), "Taiga" ("tai"), "Bang Satria"
//     ("bangsat") semuanya LOLOS, sementara "anjing", "k0nt0l",
//     "a n j i n g", "anjiiing" tetap ke-block (leet, spasi, huruf ulang
//     dinormalisasi dulu; rangkaian huruf tunggal digabung lalu dicek).
//
// KEAMANAN:
//   - Password TIDAK disimpan teks biasa: SHA-256 hash (seperti PIN siswa).
//   - Token sesi: random 32 hex, dibuat saat daftar/login, disimpan di Sheet.
//   - Setiap simpan profil / ganti nama wajib token cocok dengan akun itu.
//   - Nama unik (case-insensitive, spasi dilipat) — tidak boleh dobel.
//   - Batas profil: Coin/Berlian/level/XP angka wajar, skin hanya dari allowlist.
//   - Email (v7): hanya email TERVERIFIKASI yang disimpan (lewat kode 6 digit).
//     Kode disimpan sebagai hash SHA-256, berlaku 10 menit, maks. 5x salah,
//     kirim ulang dijeda 60 detik. Email dipakai HANYA untuk verifikasi +
//     reset password, tidak dibagikan. Reset memutar token sesi supaya
//     sesi lama (yang mungkin dipegang orang lain) ikut mati.
// ============================================================================

var SHEET_AKUN = 'AkunPublik';     // kolom: Nama | HashPassword | Token | Dibuat | Email
var SHEET_PROFIL = 'ProfilPublik'; // kolom: Nama | Coin | Berlian | Level | XP | SkinAktif | SkinDimiliki | Checkin | UpdateTerakhir | UID | NamaTampil | RenameCount | Hukuman
var SHEET_KODE = 'VerifikasiEmail'; // kolom: Email | KodeHash | Tujuan | DibuatEpochMs | Gagal

/** Masa berlaku kode verifikasi/reset: 10 menit. Jeda kirim ulang: 60 detik. */
var KODE_BERLAKU_MS = 10 * 60 * 1000;
var KODE_JEDA_MS = 60 * 1000;
var KODE_MAX_GAGAL = 5;

/** Sheet AkunPublik + pastikan header kolom Email (kolom 5) ada
 *  (sheet lama hanya punya 4 kolom — migrasi sekali jalan). */
function _akunSheet() {
  var sh = _sheet(SHEET_AKUN, ['Nama', 'HashPassword', 'Token', 'Dibuat', 'Email']);
  try {
    if (String(sh.getRange(1, 5).getValue() || '').trim() !== 'Email')
      sh.getRange(1, 5).setValue('Email');
  } catch (e) {}
  return sh;
}

/** Sheet kode verifikasi (dibuat bila belum ada). */
function _kodeSheet() {
  return _sheet(SHEET_KODE, ['Email', 'KodeHash', 'Tujuan', 'DibuatEpochMs', 'Gagal']);
}

var PROFIL_HEADER = ['Nama', 'Coin', 'Berlian', 'Level', 'XP', 'SkinAktif', 'SkinDimiliki', 'Checkin', 'UpdateTerakhir', 'UID', 'NamaTampil', 'RenameCount', 'Hukuman'];

/** Biaya ganti nama tampil setelah jatah gratis habis. */
var RENAME_BIAYA_BERLIAN = 25;

var SKIN_ALLOWLIST = [
  'arka-hoodie','arka-topi','bima-jaket','bima-kacamata',
  'kirana-olahraga','kirana-topi','nara-kasual','nara-bucket',
  'arka-emas','bima-neon','kirana-panggung','nara-galaxy'
];

function _ss() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function _sheet(name, header) {
  var ss = _ss();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, header.length).setValues([header]);
    sh.setFrozenRows(1);
  }
  return sh;
}

/** Sheet ProfilPublik + pastikan header UID/NamaTampil/RenameCount ada
 *  (sheet lama dari v1-v3 hanya punya 9 kolom — migrasi sekali jalan). */
function _profilSheet() {
  var sh = _sheet(SHEET_PROFIL, PROFIL_HEADER);
  var h = sh.getRange(1, 10, 1, 3).getValues()[0];
  if (String(h[0] || '').trim() !== 'UID' || String(h[1] || '').trim() !== 'NamaTampil' || String(h[2] || '').trim() !== 'RenameCount') {
    sh.getRange(1, 10, 1, 3).setValues([['UID', 'NamaTampil', 'RenameCount']]);
  }
  /* Kolom 13: Hukuman (v6) — "offenses|until". */
  try {
    if (String(sh.getRange(1, 13).getValue() || '').trim() !== 'Hukuman')
      sh.getRange(1, 13).setValue('Hukuman');
  } catch (e) {}
  return sh;
}

function _normNama(nama) {
  return String(nama || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

// --- Filter nama jorok/kasar/rasis (v5) --------------------------------------
// Kata yang dicek sebagai TOKEN utuh setelah normalisasi (lihat header).
// Daftar ID + EN: jorok, kasar, dan rasis. Bukan substring mentah.
var NAMA_BLOKIR = [
  // Indonesia — jorok/kasar
  'anjing', 'anjir', 'bangsat', 'bajingan', 'kontol', 'memek', 'ngentot',
  'pepek', 'toket', 'itil', 'jancuk', 'jancok', 'asu', 'kirik', 'goblok',
  'tolol', 'babi', 'setan', 'bego', 'dungu', 'tai', 'kampret', 'monyet',
  // Inggris — jorok/kasar
  'fuck', 'shit', 'bitch', 'bastard', 'dick', 'pussy', 'cunt', 'whore',
  'slut', 'asshole', 'ass', 'cock', 'penis', 'vagina', 'damn',
  // Rasis (ID + EN)
  'nigger', 'nigga', 'chink', 'gook', 'faggot', 'retard'
];

/** Lipat huruf berulang jadi satu ("anjiiing" -> "anjing"). Dipakai
 *  sebagai cek KEDUA — token aslinya tetap dicek dulu, supaya kata yang
 *  ejaan bakunya memang dobel ("nigger", "nigga") tidak lolos. */
function _collapse_(t) { return t.replace(/(.)\1+/g, '$1'); }

/** Daftar token dari nama. leet=true: angka/simbol leet dipetakan ke huruf
 *  dulu (0=o, 1=i, 3=e, 4=a, 5=s, 7=t, @=a, $=s) — menangkap "k0nt0l".
 *  leet=false: semua non-huruf jadi pemisah — menangkap "kontol123"
 *  (angka di belakang dibuang, token "kontol" tersisa). */
function _tokenDaftar_(nama, leet) {
  var s = String(nama || '').toLowerCase();
  if (leet) {
    s = s.replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e')
      .replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't')
      .replace(/@/g, 'a').replace(/\$/g, 's');
  }
  return s.replace(/[^a-z]+/g, ' ').split(' ').filter(function (t) { return !!t; });
}

/** Cek satu daftar token: token utuh (asli + versi lipat) lawan daftar
 *  blokir, plus gabungan rangkaian huruf tunggal ("a n j i n g"). */
function _cekTokenList_(tokens) {
  for (var i = 0; i < tokens.length; i++) {
    if (NAMA_BLOKIR.indexOf(tokens[i]) !== -1) return true;
    if (NAMA_BLOKIR.indexOf(_collapse_(tokens[i])) !== -1) return true;
  }
  var run = '';
  for (var j = 0; j < tokens.length; j++) {
    if (tokens[j].length === 1) {
      run += tokens[j];
      if (NAMA_BLOKIR.indexOf(run) !== -1 || NAMA_BLOKIR.indexOf(_collapse_(run)) !== -1) return true;
    } else {
      run = '';
    }
  }
  return false;
}

/** true bila nama mengandung kata blokir. Dicek lewat dua normalisasi
 *  (leet + buang-digit) supaya kedua jenis akal-akalan ketangkep. */
function _namaDiblokir_(nama) {
  return _cekTokenList_(_tokenDaftar_(nama, true)) || _cekTokenList_(_tokenDaftar_(nama, false));
}

function _hash(str) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(str), Utilities.Charset.UTF_8);
  var hex = '';
  for (var i = 0; i < raw.length; i++) {
    var v = raw[i] < 0 ? raw[i] + 256 : raw[i];
    hex += ('0' + v.toString(16)).slice(-2);
  }
  return hex;
}

function _token() {
  var chars = 'abcdef0123456789';
  var out = '';
  for (var i = 0; i < 32; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

// --- Email + kode verifikasi (v7) -------------------------------------------
// Kode 6 digit, disimpan sebagai hash, berlaku 10 menit, maks. 5x salah.
// Email dinormalkan (trim + huruf kecil) supaya "A@x.com" dan "a@x.com"
// dianggap sama. Kode dikirim lewat MailApp dari akun pemilik script.
function _emailValid_(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || '').trim());
}
function _normEmail_(email) {
  return String(email || '').trim().toLowerCase();
}
function _maskEmail_(email) {
  email = String(email || '');
  var at = email.indexOf('@');
  if (at <= 0) return '***';
  return email.charAt(0) + '***' + email.slice(at);
}
function _kodeBaru_() {
  return String(Math.floor(100000 + Math.random() * 900000));
}
function _cariKode_(email, tujuan) {
  var sh = _kodeSheet();
  var data = sh.getDataRange().getValues();
  for (var r = 1; r < data.length; r++) {
    if (_normEmail_(data[r][0]) === _normEmail_(email)
      && String(data[r][2] || '') === String(tujuan || '')) return r + 1;
  }
  return 0;
}
function _emailDipakai_(email, kecualiNama) {
  var sh = _akunSheet();
  var data = sh.getDataRange().getValues();
  for (var r = 1; r < data.length; r++) {
    if (_normEmail_(data[r][4]) && _normEmail_(data[r][4]) === _normEmail_(email)
      && _normNama(data[r][0]) !== _normNama(kecualiNama || '')) return true;
  }
  return false;
}
/** Kirim kode 6 digit ke email. Tujuan: 'daftar' | 'reset' | 'tambah'.
 *  Kirim ulang dijeda 60 detik; kode lama (tujuan sama) diganti. */
function _kirimKode_(email, tujuan, namaOpt) {
  email = _normEmail_(email);
  tujuan = String(tujuan || '');
  if (!_emailValid_(email)) return { ok: false, msg: 'Email tidak valid.' };
  if (tujuan !== 'daftar' && tujuan !== 'reset' && tujuan !== 'tambah')
    return { ok: false, msg: 'Server error.' };
  try {
    var sh = _kodeSheet();
    var row = _cariKode_(email, tujuan);
    var now = Date.now();
    if (row) {
      var dibuat = Number(sh.getRange(row, 4).getValue() || 0);
      if (now - dibuat < KODE_JEDA_MS)
        return { ok: false, msg: 'Kode sudah dikirim. Tunggu 1 menit sebelum minta lagi.' };
      sh.getRange(row, 1, 1, 5).setValues([[email, '', tujuan, now, 0]]);
    } else {
      sh.appendRow([email, '', tujuan, now, 0]);
      row = _cariKode_(email, tujuan);
    }
    var kode = _kodeBaru_();
    sh.getRange(row, 2).setValue(_hash(kode));
    sh.getRange(row, 4).setValue(now);
    sh.getRange(row, 5).setValue(0);
    var subject = '', body = '', html = '';
    var footTxt = '\n\nEmail ini dikirim otomatis oleh IQ Battle. Jangan dibalas.'
      + '\nMain di: https://lawliet90.github.io/iq-battle/';
    var logoHtml = '<div style="margin:0 0 16px 0;text-transform:uppercase;line-height:1.02;">'
      + '<span style="display:inline-block;background:#e63946;color:#ffffff;border:4px solid #141414;border-radius:14px;padding:2px 16px 5px;font-family:Impact,Arial,sans-serif;font-size:44px;font-weight:900;box-shadow:6px 6px 0 #141414;transform:rotate(-3deg);">IQ</span>'
      + '<span style="display:block;margin-top:10px;font-family:Impact,Arial,sans-serif;font-size:44px;font-weight:900;color:#141414;text-shadow:5px 5px 0 #ffd60a;">BATTLE</span></div>';
    var htmlHead = '<div style="font-family:Arial,sans-serif;color:#222222;max-width:480px;">' + logoHtml;
    var footHtml = '<p style="color:#888888;font-size:12px;margin:24px 0 0 0;">Email ini dikirim otomatis oleh IQ Battle. Jangan dibalas.<br>Main di: <a href="https://lawliet90.github.io/iq-battle/">lawliet90.github.io/iq-battle</a></p>';
    if (tujuan === 'daftar') {
      subject = 'Kode verifikasi IQ Battle';
      body = 'Halo!\n\nKamu mendaftar akun IQ Battle dengan email ini. Masukkan kode verifikasi di bawah ini di game untuk menyelesaikan pendaftaran.'
        + '\n\nKode verifikasi: ' + kode
        + '\n\nKode ini berlaku 10 menit. Jangan berikan kode ini ke siapa pun.'
        + '\n\nKalau kamu tidak mendaftar IQ Battle, abaikan saja email ini.' + footTxt;
      html = htmlHead
        + '<p>Halo!</p>'
        + '<p>Kamu mendaftar akun <b>IQ Battle</b> dengan email ini. Masukkan kode verifikasi di bawah ini di game untuk menyelesaikan pendaftaran.</p>'
        + '<p style="font-size:32px;font-weight:bold;letter-spacing:6px;margin:20px 0;">' + kode + '</p>'
        + '<p>Kode ini berlaku 10 menit. Jangan berikan kode ini ke siapa pun.</p>'
        + '<p>Kalau kamu tidak mendaftar IQ Battle, abaikan saja email ini.</p>' + footHtml + '</div>';
    } else if (tujuan === 'reset') {
      subject = 'Reset password IQ Battle';
      body = 'Halo ' + String(namaOpt || '') + '!\n\nKamu meminta reset password akun IQ Battle.'
        + '\n\nKode reset: ' + kode + ' (berlaku 10 menit)'
        + '\nAtau buka link ini: https://lawliet90.github.io/iq-battle/?reset=1&nama='
        + encodeURIComponent(String(namaOpt || '')) + '&kode=' + kode
        + '\n\nKalau kamu tidak meminta reset ini, abaikan saja email ini.' + footTxt;
      html = htmlHead
        + '<p>Halo ' + String(namaOpt || '') + '!</p>'
        + '<p>Kamu meminta reset password akun <b>IQ Battle</b>.</p>'
        + '<p style="font-size:32px;font-weight:bold;letter-spacing:6px;margin:20px 0;">' + kode + '</p>'
        + '<p>Kode ini berlaku 10 menit. Atau buka link ini: <a href="https://lawliet90.github.io/iq-battle/?reset=1&nama='
        + encodeURIComponent(String(namaOpt || '')) + '&kode=' + kode + '">reset password</a>.</p>'
        + '<p>Kalau kamu tidak meminta reset ini, abaikan saja email ini.</p>' + footHtml + '</div>';
    } else {
      subject = 'Kode verifikasi email IQ Battle';
      body = 'Halo!\n\nKamu menambahkan email ini ke akun IQ Battle. Masukkan kode verifikasi di bawah ini di game.'
        + '\n\nKode verifikasi: ' + kode
        + '\n\nKode ini berlaku 10 menit. Jangan berikan kode ini ke siapa pun.'
        + '\n\nKalau kamu tidak menambahkan email ini, abaikan saja email ini.' + footTxt;
      html = htmlHead
        + '<p>Halo!</p>'
        + '<p>Kamu menambahkan email ini ke akun <b>IQ Battle</b>. Masukkan kode verifikasi di bawah ini di game.</p>'
        + '<p style="font-size:32px;font-weight:bold;letter-spacing:6px;margin:20px 0;">' + kode + '</p>'
        + '<p>Kode ini berlaku 10 menit. Jangan berikan kode ini ke siapa pun.</p>'
        + '<p>Kalau kamu tidak menambahkan email ini, abaikan saja email ini.</p>' + footHtml + '</div>';
    }
    MailApp.sendEmail(email, subject, body, { name: 'IQ Battle', htmlBody: html });
    return { ok: true };
  } catch (e) { return { ok: false, msg: 'Gagal kirim email. Coba lagi sebentar lagi.' }; }
}
/** Cek kode: benar + belum kedaluwarsa + belum 5x salah. Berhasil atau
 *  gagal fatal (kedaluwarsa / 5x salah) -> baris kode dihapus. */
function _cekKode_(email, tujuan, kode) {
  email = _normEmail_(email);
  kode = String(kode || '').trim();
  try {
    var sh = _kodeSheet();
    var row = _cariKode_(email, tujuan);
    if (!row) return { ok: false, msg: 'Kode tidak ditemukan. Minta kode baru.' };
    var vals = sh.getRange(row, 1, 1, 5).getValues()[0];
    var dibuat = Number(vals[3] || 0);
    var gagal = Math.floor(Number(vals[4]) || 0);
    if (Date.now() - dibuat > KODE_BERLAKU_MS) {
      sh.deleteRow(row);
      return { ok: false, msg: 'Kode sudah kedaluwarsa. Minta kode baru.' };
    }
    if (gagal >= KODE_MAX_GAGAL) {
      sh.deleteRow(row);
      return { ok: false, msg: 'Terlalu banyak percobaan salah. Minta kode baru.' };
    }
    if (_hash(kode) !== String(vals[1] || '')) {
      sh.getRange(row, 5).setValue(gagal + 1);
      return { ok: false, msg: 'Kode salah. Coba lagi.' };
    }
    sh.deleteRow(row);
    return { ok: true };
  } catch (e) { return { ok: false, msg: 'Server error.' }; }
}

function _findRow(sh, col, value) {
  var data = sh.getDataRange().getValues();
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][col - 1]).trim().toLowerCase() === String(value).trim().toLowerCase()) return r + 1;
  }
  return 0;
}

// --- UID permanen ------------------------------------------------------------
// Format 'P' + 5 karakter acak (tanpa 0/O/1/I/L supaya gampang dibaca).
// Unik di seluruh ProfilPublik (dicek lawan kolom J).
var _UID_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function _uidAda_(uid) {
  var sh = _profilSheet();
  var data = sh.getDataRange().getValues();
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][9] || '').trim().toUpperCase() === uid) return true;
  }
  return false;
}
function _uidBaru_() {
  for (var t = 0; t < 20; t++) {
    var uid = 'P';
    for (var i = 0; i < 5; i++) uid += _UID_CHARS[Math.floor(Math.random() * _UID_CHARS.length)];
    if (!_uidAda_(uid)) return uid;
  }
  return 'P' + String(Math.floor(Math.random() * 90000) + 10000);
}

/** Hukuman keluar battle (v6): disimpan di kolom 13 sebagai "offenses|until".
 *  offenses = jumlah pelanggaran keluar battle online (0-100),
 *  until = akhir masa tahan (epoch ms, 0 = tidak ditahan).
 *  Diterima sebagai objek {offenses,until} (dari game) atau string
 *  "off|until" (dari baris sheet). Masa tahan yang sudah lewat
 *  dinormalisasi ke 0 tapi jumlah pelanggaran TETAP disimpan (untuk
 *  eskalasi 30 mnt -> 2 jam -> 24 jam). */
function _cleanPenalty_(x) {
  var off = 0, until = 0;
  if (x && typeof x === 'object') {
    off = Math.max(0, Math.min(100, Math.floor(Number(x.offenses) || 0)));
    until = Math.max(0, Math.floor(Number(x.until) || 0));
  } else if (typeof x === 'string' && x) {
    var parts = x.split('|');
    off = Math.max(0, Math.min(100, Math.floor(Number(parts[0]) || 0)));
    until = Math.max(0, Math.floor(Number(parts[1]) || 0));
  }
  if (until && until <= Date.now()) until = 0;
  if (!off) until = 0;
  return { offenses: off, until: until };
}
function _penaltyStr_(pen) {
  pen = _cleanPenalty_(pen);
  return pen.offenses + '|' + pen.until;
}

function _cleanProfil(p) {
  var coin = Math.max(0, Math.min(1000000, Math.floor(Number(p.coin) || 0)));
  var berlian = Math.max(0, Math.min(10000, Math.floor(Number(p.berlian) || 0)));
  var level = Math.max(1, Math.min(100, Math.floor(Number(p.level) || 1)));
  var xp = Math.max(0, Math.min(1000000, Math.floor(Number(p.xp) || 0)));
  var skinAktif = String(p.skinAktif || '');
  if (skinAktif && SKIN_ALLOWLIST.indexOf(skinAktif) === -1) skinAktif = '';
  var owned = [];
  (p.skinDimiliki || []).forEach(function (s) {
    if (SKIN_ALLOWLIST.indexOf(s) !== -1 && owned.indexOf(s) === -1) owned.push(s);
  });
  return {
    coin: coin, berlian: berlian, level: level, xp: xp, skinAktif: skinAktif, skinDimiliki: owned,
    checkin: _cleanCheckin(p.checkin),
    uid: String(p.uid || '').trim().toUpperCase(),
    namaTampil: String(p.namaTampil || '').trim(),
    renameCount: Math.max(0, Math.floor(Number(p.renameCount) || 0)),
    penalty: _cleanPenalty_(p.penalty)
  };
}

/** Bangun objek profil lengkap dari satu baris ProfilPublik (13 kolom). */
function _profilDariBaris_(v) {
  return _cleanProfil({
    coin: v[1], berlian: v[2], level: v[3], xp: v[4],
    skinAktif: v[5], skinDimiliki: String(v[6] || '').split(',').filter(Boolean),
    checkin: String(v[7] || ''),
    uid: String(v[9] || ''),
    namaTampil: String(v[10] || ''),
    renameCount: v[11],
    penalty: String(v[12] || '')
  });
}

// --- Check-in Login Daily: {lastDate:'yyyy-MM-dd', streak:0-7} ----------------
// Disimpan di sheet sebagai string "yyyy-MM-dd|streak". Tanggal di masa depan
// ditolak (dianggap kosong) supaya tidak bisa mengunci claim. Kalau kosong,
// streak ikut 0. Dipakai game untuk menolak claim kedua di hari yang sama
// walau akun login ulang / ganti HP/browser.
function _cleanCheckin(c) {
  var d = '', s = 0;
  if (c && typeof c === 'object') {
    d = String(c.lastDate || '');
    s = Math.floor(Number(c.streak) || 0);
  } else if (typeof c === 'string' && c) {
    var parts = c.split('|');
    d = String(parts[0] || '');
    s = Math.floor(Number(parts[1]) || 0);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) d = '';
  if (d) {
    var today = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd');
    if (d > today) d = '';
  }
  if (d === '') s = 0;
  s = Math.max(0, Math.min(7, s));
  return { lastDate: d, streak: s };
}
function _checkinStr(ci) {
  ci = _cleanCheckin(ci);
  return ci.lastDate ? ci.lastDate + '|' + ci.streak : '';
}

// --- Daftar akun publik baru (v7: email aktif + kode verifikasi wajib) -------
function daftarPublik(nama, password, email, kode) {
  try {
    nama = String(nama || '').trim();
    password = String(password || '');
    email = _normEmail_(email);
    if (nama.length < 3 || nama.length > 20) return { ok: false, msg: 'Nama 3-20 karakter.' };
    if (_namaDiblokir_(nama)) return { ok: false, msg: 'Nama mengandung kata yang tidak boleh dipakai.' };
    if (password.length < 4 || password.length > 30) return { ok: false, msg: 'Password 4-30 karakter.' };
    if (!_emailValid_(email)) return { ok: false, msg: 'Email tidak valid.' };
    var cek = _cekKode_(email, 'daftar', kode);
    if (!cek.ok) return cek;
    var akun = _akunSheet();
    if (_findRow(akun, 1, _normNama(nama))) return { ok: false, msg: 'Nama sudah dipakai.' };
    if (_emailDipakai_(email, '')) return { ok: false, msg: 'Email ini sudah dipakai akun lain.' };
    var token = _token();
    akun.appendRow([nama, _hash(password), token, new Date(), email]);
    var uid = _uidBaru_();
    var profil = _profilSheet();
    profil.appendRow([nama, 0, 0, 1, 0, '', '', '', new Date(), uid, nama, 0]);
    return { ok: true, token: token, profil: { coin: 0, berlian: 0, level: 1, xp: 0, skinAktif: '', skinDimiliki: [], checkin: { lastDate: '', streak: 0 }, uid: uid, namaTampil: nama, renameCount: 0, email: email, emailTerverifikasi: true } };
  } catch (e) { return { ok: false, msg: 'Server error.' }; }
}

// --- Login akun publik ------------------------------------------------------
// Akun lama yang belum punya UID di-backfill di sini (sekali, lalu menetap).
function loginPublik(nama, password) {
  try {
    var akun = _akunSheet();
    var row = _findRow(akun, 1, _normNama(nama));
    if (!row) return { ok: false, msg: 'Nama atau password salah.' };
    var vals = akun.getRange(row, 1, 1, 5).getValues()[0];
    if (vals[1] !== _hash(password)) return { ok: false, msg: 'Nama atau password salah.' };
    var token = _token();
    akun.getRange(row, 3).setValue(token);
    var email = String(vals[4] || '').trim();
    var profil = _profilSheet();
    var prow = _findRow(profil, 1, _normNama(nama));
    var p = { coin: 0, berlian: 0, level: 1, xp: 0, skinAktif: '', skinDimiliki: [], checkin: { lastDate: '', streak: 0 }, uid: '', namaTampil: String(vals[0] || '').trim(), renameCount: 0, email: email, emailTerverifikasi: !!email };
    if (prow) {
      var pv = profil.getRange(prow, 1, 1, 13).getValues()[0];
      p = _profilDariBaris_(pv);
      if (!p.uid) {
        p.uid = _uidBaru_();
        profil.getRange(prow, 10).setValue(p.uid);
      }
      if (!p.namaTampil) {
        p.namaTampil = String(pv[0] || '').trim();
        profil.getRange(prow, 11).setValue(p.namaTampil);
      }
    }
    /* Email ikut pulang di profil (ProfilPublik tidak punya kolom email). */
    p.email = email;
    p.emailTerverifikasi = !!email;
    return { ok: true, token: token, profil: p };
  } catch (e) { return { ok: false, msg: 'Server error.' }; }
}

// --- Cek token ---------------------------------------------------------------
function _cekToken(nama, token) {
  var akun = _akunSheet();
  var row = _findRow(akun, 1, _normNama(nama));
  if (!row) return false;
  return akun.getRange(row, 3).getValue() === String(token || '');
}

// --- Muat profil -------------------------------------------------------------
function getProfilPublik(nama, token) {
  try {
    if (!_cekToken(nama, token)) return { ok: false, msg: 'Sesi tidak valid, login ulang.' };
    var profil = _profilSheet();
    var row = _findRow(profil, 1, _normNama(nama));
    if (!row) return { ok: false, msg: 'Profil tidak ditemukan.' };
    var v = profil.getRange(row, 1, 1, 13).getValues()[0];
    var p = _profilDariBaris_(v);
    /* Email tinggal di AkunPublik (kolom 5), bukan ProfilPublik. */
    var akunRow = _findRow(_akunSheet(), 1, _normNama(nama));
    var em = akunRow ? String(_akunSheet().getRange(akunRow, 5).getValue() || '').trim() : '';
    p.email = em;
    p.emailTerverifikasi = !!em;
    if (!p.uid) {
      p.uid = _uidBaru_();
      profil.getRange(row, 10).setValue(p.uid);
    }
    if (!p.namaTampil) {
      p.namaTampil = String(v[0] || '').trim();
      profil.getRange(row, 11).setValue(p.namaTampil);
    }
    return { ok: true, profil: p };
  } catch (e) { return { ok: false, msg: 'Server error.' }; }
}

// --- Simpan profil -----------------------------------------------------------
// UID / NamaTampil / RenameCount TIDAK PERNAH diambil dari kiriman klien —
// selalu dipertahankan dari baris server (ganti nama hanya lewat gantiNama).
function simpanProfilPublik(nama, token, profil) {
  try {
    if (!_cekToken(nama, token)) return { ok: false, msg: 'Sesi tidak valid, login ulang.' };
    var p = _cleanProfil(profil || {});
    var sh = _profilSheet();
    var row = _findRow(sh, 1, _normNama(nama));
    if (!row) {
      var uid = _uidBaru_();
      sh.appendRow([nama, p.coin, p.berlian, p.level, p.xp, p.skinAktif, p.skinDimiliki.join(','), _checkinStr(p.checkin), new Date(), uid, String(nama || '').trim(), 0, _penaltyStr_(p.penalty)]);
    } else {
      var cur = sh.getRange(row, 1, 1, 12).getValues()[0];
      var uidKeep = String(cur[9] || '').trim() || _uidBaru_();
      var tampilKeep = String(cur[10] || '').trim() || String(cur[0] || '').trim();
      var countKeep = Math.max(0, Math.floor(Number(cur[11]) || 0));
      sh.getRange(row, 2, 1, 8).setValues([[p.coin, p.berlian, p.level, p.xp, p.skinAktif, p.skinDimiliki.join(','), _checkinStr(p.checkin), new Date()]]);
      sh.getRange(row, 10, 1, 4).setValues([[uidKeep, tampilKeep, countKeep, _penaltyStr_(p.penalty)]]);
    }
    return { ok: true };
  } catch (e) { return { ok: false, msg: 'Server error.' }; }
}

// --- Ganti nama tampil (publik) ----------------------------------------------
// Pertama gratis (renameCount 0), berikutnya 25 Berlian. Nama login tidak
// berubah; accountKey Firebase tetap pakai nama login. Nama tampil harus
// unik lawan Nama login + NamaTampil akun lain.
function gantiNama(nama, token, namaBaru) {
  try {
    if (!_cekToken(nama, token)) return { ok: false, msg: 'Sesi tidak valid, login ulang.' };
    namaBaru = String(namaBaru || '').trim().replace(/\s+/g, ' ');
    if (namaBaru.length < 2 || namaBaru.length > 16) return { ok: false, msg: 'Nama baru 2-16 karakter.' };
    if (_namaDiblokir_(namaBaru)) return { ok: false, msg: 'Nama mengandung kata yang tidak boleh dipakai.' };
    var sh = _profilSheet();
    var row = _findRow(sh, 1, _normNama(nama));
    if (!row) return { ok: false, msg: 'Profil tidak ditemukan.' };
    var v = sh.getRange(row, 1, 1, 12).getValues()[0];
    var tampilLama = String(v[10] || '').trim() || String(v[0] || '').trim();
    if (_normNama(namaBaru) === _normNama(tampilLama)) {
      return { ok: true, namaTampil: tampilLama, renameCount: Math.max(0, Math.floor(Number(v[11]) || 0)), berlian: Math.floor(Number(v[2]) || 0), biaya: 0 };
    }
    var data = sh.getDataRange().getValues();
    for (var r = 1; r < data.length; r++) {
      if ((r + 1) === row) continue;
      if (_normNama(data[r][0]) === _normNama(namaBaru)) return { ok: false, msg: 'Nama itu sudah dipakai akun lain.' };
      if (String(data[r][10] || '').trim() && _normNama(data[r][10]) === _normNama(namaBaru)) return { ok: false, msg: 'Nama itu sudah dipakai akun lain.' };
    }
    var count = Math.max(0, Math.floor(Number(v[11]) || 0));
    var berlian = Math.floor(Number(v[2]) || 0);
    var biaya = count === 0 ? 0 : RENAME_BIAYA_BERLIAN;
    if (biaya > 0 && berlian < biaya) return { ok: false, msg: 'Berlian tidak cukup. Ganti nama butuh ' + biaya + ' Berlian, punyamu ' + berlian + '.' };
    sh.getRange(row, 3).setValue(berlian - biaya);
    sh.getRange(row, 11).setValue(namaBaru);
    sh.getRange(row, 12).setValue(count + 1);
    return { ok: true, namaTampil: namaBaru, renameCount: count + 1, berlian: berlian - biaya, biaya: biaya };
  } catch (e) { return { ok: false, msg: 'Server error.' }; }
}

// --- Leaderboard publik (top global akun publik beneran) ---------------------
// Mengembalikan top 20 akun publik berdasarkan Coin dan berdasarkan XP.
// Dipakai Papan Peringkat game untuk akun publik (menggantikan nama bot).
// S-Points TIDAK ada di sini: akun publik tidak punya S-Points.
// Nama yang tampil = NamaTampil (kalau ada), supaya leaderboard ikut ganti
// nama; UID disertakan supaya bisa dicari / ditambah dari leaderboard.
function getLeaderboardPublik() {
  try {
    var sh = _profilSheet();
    var data = sh.getDataRange().getValues();
    var rows = [];
    for (var r = 1; r < data.length; r++) {
      var nama = String(data[r][0] || '').trim();
      if (!nama) continue;
      var tampil = String(data[r][10] || '').trim() || nama;
      rows.push({ nama: tampil, uid: String(data[r][9] || '').trim(), coin: Math.floor(Number(data[r][1]) || 0), xp: Math.floor(Number(data[r][4]) || 0), level: Math.floor(Number(data[r][3]) || 1) });
    }
    var byCoin = rows.slice().sort(function (a, b) { return b.coin - a.coin; }).slice(0, 20);
    var byXp = rows.slice().sort(function (a, b) { return b.xp - a.xp; }).slice(0, 20);
    return { ok: true, byCoin: byCoin, byXp: byXp };
  } catch (e) { return { ok: false, msg: 'Server error.' }; }
}

// --- Email + reset password (v7) -------------------------------------------
// Kode reset dikirim ke email TERDAFTAR akun itu (bukan ke email yang
// diketik bebas) supaya orang lain tidak bisa membajak akun lewat
// reset. Reset + ganti password memutar token sesi: sesi lama mati.
function kirimKodeDaftar(email) {
  try {
    email = _normEmail_(email);
    if (!_emailValid_(email)) return { ok: false, msg: 'Email tidak valid.' };
    if (_emailDipakai_(email, '')) return { ok: false, msg: 'Email ini sudah dipakai akun lain.' };
    return _kirimKode_(email, 'daftar', '');
  } catch (e) { return { ok: false, msg: 'Server error.' }; }
}
function mintaReset(nama) {
  try {
    nama = String(nama || '').trim();
    if (!nama) return { ok: false, msg: 'Isi nama akun dulu.' };
    var akun = _akunSheet();
    var row = _findRow(akun, 1, _normNama(nama));
    if (!row) return { ok: false, msg: 'Nama tidak ditemukan.' };
    var vals = akun.getRange(row, 1, 1, 5).getValues()[0];
    var email = String(vals[4] || '').trim();
    if (!email) return { ok: false, msg: 'Akun ini belum punya email terdaftar. Login dulu, lalu tambah email di menu Akun.' };
    var sent = _kirimKode_(email, 'reset', String(vals[0] || '').trim());
    if (!sent.ok) return sent;
    return { ok: true, email: _maskEmail_(email) };
  } catch (e) { return { ok: false, msg: 'Server error.' }; }
}
function resetPasswordPublik(nama, kode, passwordBaru) {
  try {
    nama = String(nama || '').trim();
    passwordBaru = String(passwordBaru || '');
    if (!nama) return { ok: false, msg: 'Isi nama akun dulu.' };
    if (passwordBaru.length < 4 || passwordBaru.length > 30) return { ok: false, msg: 'Password baru 4-30 karakter.' };
    var akun = _akunSheet();
    var row = _findRow(akun, 1, _normNama(nama));
    if (!row) return { ok: false, msg: 'Nama tidak ditemukan.' };
    var vals = akun.getRange(row, 1, 1, 5).getValues()[0];
    var email = String(vals[4] || '').trim();
    if (!email) return { ok: false, msg: 'Akun ini belum punya email terdaftar.' };
    var cek = _cekKode_(email, 'reset', kode);
    if (!cek.ok) return cek;
    akun.getRange(row, 2).setValue(_hash(passwordBaru));
    akun.getRange(row, 3).setValue(_token());
    return { ok: true };
  } catch (e) { return { ok: false, msg: 'Server error.' }; }
}
function gantiPassword(nama, token, passwordLama, passwordBaru) {
  try {
    if (!_cekToken(nama, token)) return { ok: false, msg: 'Sesi tidak valid, login ulang.' };
    passwordLama = String(passwordLama || '');
    passwordBaru = String(passwordBaru || '');
    if (passwordBaru.length < 4 || passwordBaru.length > 30) return { ok: false, msg: 'Password baru 4-30 karakter.' };
    if (passwordBaru === passwordLama) return { ok: false, msg: 'Password baru harus beda dari password lama.' };
    var akun = _akunSheet();
    var row = _findRow(akun, 1, _normNama(nama));
    if (!row) return { ok: false, msg: 'Nama atau password salah.' };
    var vals = akun.getRange(row, 1, 1, 5).getValues()[0];
    if (vals[1] !== _hash(passwordLama)) return { ok: false, msg: 'Password lama salah.' };
    akun.getRange(row, 2).setValue(_hash(passwordBaru));
    var newToken = _token();
    akun.getRange(row, 3).setValue(newToken);
    return { ok: true, token: newToken };
  } catch (e) { return { ok: false, msg: 'Server error.' }; }
}
function kirimKodeTambah(nama, token, email) {
  try {
    if (!_cekToken(nama, token)) return { ok: false, msg: 'Sesi tidak valid, login ulang.' };
    email = _normEmail_(email);
    if (!_emailValid_(email)) return { ok: false, msg: 'Email tidak valid.' };
    if (_emailDipakai_(email, nama)) return { ok: false, msg: 'Email ini sudah dipakai akun lain.' };
    return _kirimKode_(email, 'tambah', '');
  } catch (e) { return { ok: false, msg: 'Server error.' }; }
}
function tambahEmail(nama, token, email, kode) {
  try {
    if (!_cekToken(nama, token)) return { ok: false, msg: 'Sesi tidak valid, login ulang.' };
    email = _normEmail_(email);
    if (!_emailValid_(email)) return { ok: false, msg: 'Email tidak valid.' };
    if (_emailDipakai_(email, nama)) return { ok: false, msg: 'Email ini sudah dipakai akun lain.' };
    var cek = _cekKode_(email, 'tambah', kode);
    if (!cek.ok) return cek;
    var akun = _akunSheet();
    var row = _findRow(akun, 1, _normNama(nama));
    if (!row) return { ok: false, msg: 'Nama tidak ditemukan.' };
    akun.getRange(row, 5).setValue(email);
    return { ok: true, email: email, emailTerverifikasi: true };
  } catch (e) { return { ok: false, msg: 'Server error.' }; }
}

// --- HTTP endpoint -----------------------------------------------------------
function doPost(e) {
  var out = { ok: false, msg: 'api tidak dikenal' };
  try {
    var body = JSON.parse(e.postData.contents || '{}');
    // Terima 'api' (protokol publik) maupun 'fn' (dipakai beberapa klien) —
    // keduanya memanggil fungsi yang sama.
    var api = String(body.api || body.fn || '');
    if (api === 'daftarPublik') out = daftarPublik(body.nama, body.password, body.email, body.kode);
    else if (api === 'loginPublik') out = loginPublik(body.nama, body.password);
    else if (api === 'getProfilPublik') out = getProfilPublik(body.nama, body.token);
    else if (api === 'simpanProfilPublik') out = simpanProfilPublik(body.nama, body.token, body.profil);
    else if (api === 'gantiNama') out = gantiNama(body.nama, body.token, body.namaBaru);
    else if (api === 'getLeaderboardPublik') out = getLeaderboardPublik();
    else if (api === 'kirimKodeDaftar') out = kirimKodeDaftar(body.email);
    else if (api === 'mintaReset') out = mintaReset(body.nama);
    else if (api === 'resetPasswordPublik') out = resetPasswordPublik(body.nama, body.kode, body.passwordBaru);
    else if (api === 'gantiPassword') out = gantiPassword(body.nama, body.token, body.passwordLama, body.passwordBaru);
    else if (api === 'kirimKodeTambah') out = kirimKodeTambah(body.nama, body.token, body.email);
    else if (api === 'tambahEmail') out = tambahEmail(body.nama, body.token, body.email, body.kode);
  } catch (err) { out = { ok: false, msg: 'Server error.' }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, service: 'iq-battle-publik' }))
    .setMimeType(ContentService.MimeType.JSON);
}
