# Kertas Keluh

Papan cerita/keluh berbentuk terowongan 3D. Saat ini cerita **disimpan di database
Supabase**, jadi semua pengunjung melihat papan yang sama — cerita yang ditempel
seseorang langsung muncul untuk orang lain, meskipun situs hanya di-deploy statis
di Vercel.

- Situs: HTML + CSS + JavaScript murni (tanpa build step).
- Database: **Supabase** (PostgreSQL + PostgREST/RPC).
- Deploy: **Vercel** (static).

---

## 1. Jalankan database (sekali saja)

Skema database ada di [`supabase/kertaskeluh.sql`](supabase/kertaskeluh.sql).

1. Buka [Supabase Dashboard](https://supabase.com/dashboard) → pilih project.
2. Masuk ke **SQL Editor** → **New query**.
3. Tempel seluruh isi `supabase/kertaskeluh.sql`, lalu klik **Run**.

File itu membuat tabel `kk_notes`, `kk_users`, `kk_tokens`, plus fungsi RPC untuk
menulis cerita. Aman dijalankan berulang kali.

> Project yang dipakai saat ini:
> `https://wbojllekxkfedxkwfiym.supabase.co`.
> Kalau ingin database terpisah lagi, buat project Supabase baru, jalankan file
> SQL yang sama di sana, lalu ganti `SUPABASE.url` dan `SUPABASE.anonKey` di
> `js/modules/config.js`.
> Kunci yang dipakai adalah **publishable key** — memang aman berada di browser;
> keamanan dijaga oleh RLS + fungsi RPC, bukan oleh kerahasiaan kunci.

---

## 2. Jalankan di laptop

Karena memakai ES module + import map, situs perlu disajikan lewat HTTP
(bukan dibuka langsung sebagai `file://`).

```bash
cd kertaskeluh
python3 -m http.server 3000
```

Lalu buka <http://localhost:3000>. (Bisa juga `python3 server.py`.)

---

## 3. Deploy ke Vercel

### Cara A — lewat dashboard (paling mudah)

1. Push folder ini ke GitHub.
2. Buka <https://vercel.com/new> → **Import** repo tersebut.
3. **Framework Preset**: `Other`.
4. **Root Directory**: pilih folder `kertaskeluh` (kalau repo-nya berisi
   beberapa project).
5. **Build Command**: kosongkan. **Output Directory**: kosongkan (atau `.`).
6. Klik **Deploy**. Selesai — situs langsung online dan memakai database yang sama.

### Cara B — lewat CLI

```bash
npm i -g vercel
cd kertaskeluh
vercel
vercel --prod
```

`vercel.json` sudah berisi header keamanan dasar dan cache untuk aset.

---

## 4. Cara kerja sinkronisasi

- Saat halaman dibuka, situs menampilkan cache lokal lalu mengambil cerita
  terbaru dari Supabase.
- Setiap **15 detik** (dan saat tab kembali aktif / koneksi pulih) situs mengecek
  apakah papan berubah. Kalau ada cerita baru/terhapus, tampilan diperbarui tanpa
  reload.
- Setelah seseorang menempel cerita, cerita itu langsung muncul di semua
  pengunjung lain pada pengecekan berikutnya.

Berkas penting:

| Berkas | Fungsi |
| --- | --- |
| `js/modules/api.js` | Klien Supabase (fetch + RPC) |
| `js/modules/notes.js` | Daftar cerita, sinkronisasi, tambah/ubah/hapus |
| `js/modules/storage.js` | Cache lokal, draf, sesi login |
| `js/modules/auth.js` | Masuk/buat akun, token perangkat |
| `js/modules/config.js` | URL + publishable key Supabase |
| `supabase/kertaskeluh.sql` | Skema database |

---

## 5. Keamanan & batasan

- Tabel cerita **publik dibaca** (memang papan publik). Siapa pun yang punya
  alamat database bisa membaca isinya, bukan hanya lewat situs. Jangan menulis
  hal yang benar-benar rahasia.
- Menulis/ubah/hapus hanya lewat fungsi RPC yang memeriksa **token rahasia**
  perangkat. Token dibuat acak di browser dan disimpan sebagai hash di database,
  jadi orang lain tidak bisa menghapus cerita yang bukan miliknya.
- PIN akun disimpan sebagai hash + salt, tidak pernah dikirim balik ke browser.
- Batas anti-spam: maksimal 12 cerita per jam per akun.
- Gambar dikompres di browser (maks. 800 px, JPEG) lalu disimpan sebagai data URL
  di database. Ini menjaga situs tetap satu file statis tanpa bucket storage.
- Halaman mengambil maksimal 150 cerita terbaru. Kalau papan sudah sangat ramai,
  angka ini bisa diubah di `js/modules/api.js`.

---

## 6. Kalau ada masalah

| Gejala | Penyebab / solusi |
| --- | --- |
| Papan kosong / "salinan terakhir" | SQL belum dijalankan, atau `SUPABASE.url`/`anonKey` salah. Cek **Console** browser. |
| `function kk_publish_note does not exist` | Skema SQL belum dijalankan di project Supabase yang dipakai. |
| Cerita tidak muncul untuk orang lain | Buka dua jendela berbeda; tunggu ±15 detik atau refresh. |
| Tidak bisa edit/hapus cerita sendiri | Sesi lama sebelum ada database. Klik **Keluar**, lalu masuk lagi. |
| Muncul `PIN_SALAH` | Nama itu sudah terdaftar dengan PIN. Masukkan PIN yang sama. |
| Gambar tidak muncul | Ukuran gambar terlalu besar; kompres ulang (maks. 2 MB sebelum dikompres). |
