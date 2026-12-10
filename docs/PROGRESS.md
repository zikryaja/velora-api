# Antrean Velora

| Fase | Prioritas | Ketergantungan | Gate |
|---|---|---|---|
| F0 | P0 | Instalasi npm, MySQL demo, R01–R03 | Build, koneksi nyata, referensi dianalisis, token/tema/locale |
| F1 | P0 | Fondasi F0 | Landing/login, tiga role, hashing Argon2id, sesi dan RBAC teruji |
| F2 | P0 | Auth dan role | CRUD admin, CMS publish, master kamar dan upload |
| F3 | P0 | Master kamar dan kebijakan | Booking publik, quote, tracking, konflik paralel pada MySQL |
| F4 | P0 | Reservasi | Siklus stay, ledger manual, invoice cetak, online disabled |
| F5 | P0 | Data operasional | Dashboard aktual, laporan harian dan ekspor PDF/XLSX |
| F6 | P1 | P0 stabil | Kalender, pencarian, notifikasi sesuai cakupan |
| F7–F8 | P0 | Seluruh P0 | QA visual, keamanan, backup demo dan rehearsal |
| F9 | P2 | Otorisasi, kontrak Matik | Sandbox tervalidasi sebelum produksi |

Checkpoint F0 mencakup tiga repo aktif, konfigurasi contoh, bootstrap dua frontend/API, schema Prisma, migrasi Laragon, seed demo lokal, dan koneksi health API. Gate F0 database lulus; QA browser dan referensi R01 tetap terbuka.

Kedua frontend menyediakan token warna dan kontrol tema serta bahasa. Dashboard/login mengikuti dua referensi yang diterima. Login, rotasi sesi, logout, seed staf demo, dan isolasi tiga role pada endpoint verifikasi sudah teruji dengan MySQL sementara. Alur kata sandi, modul operasional, dan landing publik telah terhubung; R01 asli, QA browser dan integrasi pada database Laragon tetap tertunda.

Fondasi skema operasional telah diimpor ke `velora_demo` melalui HeidiSQL. Schema Prisma kini cocok untuk tabel yang dimodelkan; tabel CMS legacy dipertahankan. Seed Laragon memakai akun DB khusus dan menghasilkan data sintetis untuk tiga role, kamar, reservasi, ledger, invoice, fasilitas, dan CMS bilingual. F2 mencakup katalog publik, master kamar/tipe kamar, pengguna, CMS, foto kamar/fasilitas, serta pengaturan dan audit Admin. Alur booking berada di F3/F4.

Menu Pengguna tersedia untuk Admin dengan daftar, pembuatan akun, penggantian role, dan penonaktifan. Backend membatasi akses per hotel, mencabut sesi saat akses berubah, dan melindungi Admin aktif terakhir.

Admin dapat menyimpan dan menerbitkan draf teks bilingual di Kelola Website. API publik hanya membaca revisi yang sudah terbit.

Akun baru dan akun yang direset harus mengganti kata sandi saat login sebelum mengakses modul staf. Reset dan penggantian kata sandi mencabut sesi lama.

Landing page sekarang membaca CMS publik, katalog, galeri foto, detail kamar dan pencarian ketersediaan dari REST API. Desain final R01 masih tertunda. Pencarian ketersediaan merupakan fondasi F3 sebelum pembuatan reservasi.

F3 menambahkan quote, reservasi publik bayar di hotel, dan pelacakan menggunakan kode dan token. Alokasi kamar dan malam, histori, dan idempotensi dicatat dalam satu transaksi. Dashboard Admin dan Resepsionis memiliki form walk-in yang mengambil harga dari API dan membuat reservasi dengan idempotency key. Menu Booking sekarang menghubungkan daftar/detail reservasi, ledger manual, review transfer, check-in/out, cancel/no-show, serta PDF invoice. Manager hanya dapat membaca daftar dan detail yang disamarkan. Verifikasi browser dan transaksi MySQL untuk form baru masih tertunda; checkout tetap bergantung pada saldo lunas dan aturan jendela waktu API.

## Checkpoint koneksi Laragon — 2026-12-04

Koneksi API ke MySQL Laragon 8.0.30 (`127.0.0.1:3306/velora_demo`) aktif dan health API HTTP 200. Akun aplikasi dibatasi per schema: `velora_app` untuk runtime dan `velora_migrator` untuk migrasi. Rekonsiliasi menambah `media_assets` dan dua foreign key tanpa menghapus tabel/data lama; tiga migrasi Prisma tercatat up to date. Seed lokal menghasilkan 3 staf, 48 kamar, 5 reservasi sintetis lintas status, ledger, invoice, inventory, fasilitas dan CMS bilingual. Baris legacy tetap: `content_entries` 140, `content_taxonomies` 208, `migration_runs` 2, `navigation_items` 28, `taxonomies` 7. Secret berada di `.env` terabaikan Git dan `ALLOW_DEMO_SEED=false`. Dashboard dan landing page lokal aktif di port 5173/5174 serta proxy health/public content berhasil. Browser QA visual dan alur pengguna menyeluruh belum dilakukan.

## QA alur lokal — 2026-12-07

Autentikasi tiga role dan pemeriksaan RBAC pada DB Laragon lulus melalui HTTP; landing menampilkan CMS, fasilitas, tipe kamar, ketersediaan, dan harga. Reservasi tidak dibuat. Halaman dashboard terautentikasi per role, mutasi akun Admin melalui UI, alur booking sampai checkout, upload, dan visual lintas ukuran masih terbuka. Tidak ada commit atau push.

F5 memiliki halaman Laporan Admin/Manager untuk lima jenis laporan, filter tanggal, ringkasan total, dan unduhan PDF/XLSX untuk empat jenis yang didukung endpoint export. Dashboard Admin kini memakai ringkasan bulan berjalan, Manager menampilkan KPI harian plus tren 7 hari, dan Resepsionis mendapat daftar kedatangan/keberangkatan serta aksi cepat. Tren, okupansi, aktivitas, dan metrik berasal dari API. Verifikasi browser, filter historis dengan data nyata, akurasi ekspor pada MySQL Laragon, dan review visual masih terbuka.

Menu Tamu pada dashboard tersedia untuk Admin/Resepsionis dengan daftar berpaginasi, pencarian awalan nama, detail kontak dan histori, serta edit optimistis. Admin dapat meminta anonimisasi hanya untuk tamu tanpa reservasi; server menolak bila ada histori. Manager tidak melihat PII. Build lolos; interaksi browser dan DB tetap menjadi gate.

Admin kini memiliki layar Pengaturan untuk nama hotel, kebijakan operasional berversi, dan status payment gateway read-only. Audit log tersedia dengan filter tanggal/aksi/entitas dan pagination. API tetap membatasi perubahan ke Admin serta mencatat mutasi kebijakan; validasi browser/DB dan bentrok versi tetap menunggu.

Galeri tipe kamar, fasilitas, dan bagian CMS mendukung upload gambar raster yang diolah menjadi WebP, teks alternatif bilingual (nama fasilitas dipakai sebagai alt), posisi gambar tipe kamar, MD5 checksum integritas file, dan penghapusan media yang tidak digunakan. API publik hanya menyajikan file yang dirujuk konten terbit.

Landing publik kini memiliki hero CMS, navigasi responsif, katalog/detail, pencarian ketersediaan, booking publik, pelacakan, dan invoice final publik dengan cetak/Simpan PDF. Invoice memakai kode/token dan tidak menampilkan kontak tamu. Hero memakai ilustrasi hotel yang ditandai dengan jelas. R01 asli dan QA browser belum tersedia.

## Checkpoint endpoint bagian 14

Seluruh 22 route dari inventaris sisa telah ditambahkan. Profil hotel saat ini hanya mengubah nama dan profil staf hanya mengubah display name. Transfer tersedia sebelum check-in untuk tipe kamar yang sama. Anonimisasi dibatasi pada tamu tanpa riwayat reservasi. Notifikasi diproduksi saat booking dibuat. API foto terhubung ke galeri tipe kamar dan CMS; file publik hanya dikirim saat dirujuk konten terbit. UI dan gate verifikasi menyeluruh masih terbuka.

## Perapian desain dan data kosong — 2026-12-09

Dashboard disetel ke tampilan charcoal/gold sebagai default, dengan navigasi berkelompok dan layout responsif. Login memakai split screen hotel-gelap dan form ivory, terpisah dari tema dashboard. Landing page dirapikan dengan tipografi dan ruang yang konsisten; katalog kamar menampilkan empty state saat belum ada data. Seeder baru hanya menyiapkan hotel, pengaturan, dan akun demo staf. Pembersihan fixture lama berhasil dijalankan dalam satu transaksi: 48 kamar, 3 tipe kamar, 5 reservasi, 3 fasilitas, dan 14 revisi website dihapus. Verifikasi pasca-pembersihan menunjukkan tabel kamar, tamu, reservasi, pembayaran, inventory, fasilitas, dan CMS kosong; 3 akun staf, pengaturan hotel, serta hitungan tabel legacy tetap sama. API health HTTP 200 dan landing page menampilkan empty state kamar. Build dashboard/landing dan build/typecheck API lulus. QA mobile dan dashboard setelah autentikasi masih terbuka.
