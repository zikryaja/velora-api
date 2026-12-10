# QA fondasi

## Perapian UI dan seed kosong — 2026-12-09

- `velora-dashboard` build produksi lulus; tema dashboard default dark, login memakai layout ivory split-screen.
- `velora-landingpage` build produksi lulus; halaman memakai layout hero editorial dan empty state katalog saat API mengembalikan daftar kamar kosong.
- `velora-api` typecheck lulus. Seeder sekarang hanya menyiapkan hotel demo, pengaturan, dan tiga akun staf.
- Pemeriksaan browser desktop melihat login dan hero landing. Tampilan dashboard sesudah login dan breakpoint mobile belum dapat diverifikasi.
- Setelah koneksi MySQL diaktifkan, `npm.cmd run db:clear-demo-content` menghapus 5 reservasi, 48 kamar, 3 tipe kamar, 3 fasilitas, dan 14 revisi CMS fixture. Verifikasi menunjukkan tidak ada tipe kamar, kamar, tamu, reservasi, assignment/malam, inventory, room block/status log, event, payment, invoice, token publik, notifikasi, fasilitas, atau revisi CMS tersisa. Tiga akun staf dan satu pengaturan hotel tetap ada; hitungan tabel legacy tetap 140/208/2/28/7.
- Landing page sesudah reload membaca DB yang sudah bersih dan menampilkan empty state “Kamar akan tampil di sini”. API health HTTP 200. Dashboard sesudah autentikasi dan breakpoint mobile masih perlu QA visual.

## QA lokal — 2026-12-07

- Login Admin, Manager, dan Resepsionis pada DB Laragon masing-masing HTTP 200. Endpoint sesuai role HTTP 200, endpoint lintas role HTTP 403, dan logout HTTP 204. Sesi uji langsung dicabut lewat logout; tabel sesi menyimpan riwayat revokasi.
- Dashboard `/login` dan landing `/` terbuka di browser lokal. Landing memuat 3 tipe kamar, 3 fasilitas, dan 14 revisi CMS terbit. Pada pencarian 10–12 Desember, ketersediaan tampil 20 Superior, 18 Deluxe, dan 9 Suite; ringkasan dua malam Superior Rp1.100.000 dan pembayaran online tetap nonaktif.
- Reservasi tidak dikirim dari QA ini. CRUD akun dari UI Admin, tampilan dashboard terautentikasi untuk tiap role, alur pembayaran sampai checkout, upload, dan QA visual seluruh breakpoint masih perlu ditinjau sebelum menyatakan PRD tuntas.

## Koneksi DB Laragon — terverifikasi 2026-12-04

- API memakai MySQL Laragon 8.0.30 di `127.0.0.1:3306/velora_demo`. Akun runtime `velora_app` dibatasi ke DML schema ini; akun `velora_migrator` digunakan untuk operasi migrasi. Secret lokal berada di `velora-api/.env` yang diabaikan Git.
- Rekonsiliasi schema hanya menambahkan tabel `media_assets` dan dua foreign key yang belum ada. Tabel serta data CMS legacy tidak dihapus. Database berisi 33 tabel setelah penambahan; `prisma migrate status` melaporkan tiga migrasi ditemukan dan schema up to date.
- Seed lokal berhasil dan idempoten: 3 akun staf, 3 tipe kamar, 48 kamar, 5 tamu sintetis, 5 reservasi dengan status berbeda, 3 catatan pembayaran, 1 invoice final, 5 malam inventory, 3 fasilitas, 14 revisi CMS terbit, dan 2 notifikasi.
- Jumlah tabel legacy setelah seed tetap: `content_entries` 140, `content_taxonomies` 208, `migration_runs` 2, `navigation_items` 28, dan `taxonomies` 7. Tidak ada operasi penghapusan data.
- `ALLOW_DEMO_SEED` sudah dikembalikan ke `false`; online payment tetap nonaktif. API lokal merespons `GET /api/v1/health` dengan HTTP 200.
- Dashboard Vite pada `localhost:5173` dan landing page pada `localhost:5174` aktif. Kedua halaman memberi HTTP 200; proxy health dari dashboard dan CMS/katalog dari landing berhasil membaca API.
- Backup SQL penuh dibuat sebelum rekonsiliasi DDL. Backup berada di folder temp lokal, tidak berada di repo dan tidak boleh ikut di-commit.
- Belum diverifikasi: interaksi browser penuh pada tiga role, perubahan data lewat UI, laporan terhadap data latihan, upload multipart, dan alur booking–pembayaran–check-in/out end-to-end. Pemeriksaan HTTP server bukan QA visual. R01 asli serta QA visual tetap terbuka.

## Checkpoint workflow reservasi staf

- Dashboard `src/WalkInBooking.tsx` membaca tipe kamar aktif/terbit dari API, meminta quote server, lalu membuat walk-in dengan `Idempotency-Key` UUID. Hasil menegaskan pembayaran belum dicatat.
- `src/Reservations.tsx` menghubungkan filter tanggal/status/kode, detail, ledger, pembayaran manual, verifikasi/penolakan transfer, check-in/out, cancel/no-show, dan PDF invoice. Backend detail reservasi kini menyertakan nomor serta kondisi kamar untuk Admin/Resepsionis; relasi tamu dan kamar tetap dikecualikan dari detail Manager.
- Dashboard `src/Reports.tsx` menghubungkan lima endpoint laporan, filter rentang tanggal, total, dan link ekspor PDF/XLSX untuk jenis laporan yang diterima endpoint export.
- Ringkasan dashboard API menambahkan kedatangan/keberangkatan dan aktivitas reservasi tanpa data kontak. Dashboard menampilkan periode bulanan untuk Admin, ringkasan dan tren tujuh hari untuk Manager, serta operasi hari ini untuk Resepsionis.
- Verifikasi terakhir: `npm.cmd run typecheck` dan `npm.cmd run build` pada `velora-dashboard`, serta perintah yang sama pada `velora-api`; keempatnya exit 0. `git diff --check` pada kedua repo juga exit 0.
- Belum diverifikasi: interaksi browser, API terhadap MySQL Laragon, retry setelah koneksi terputus, dan siklus pembayaran/check-in/check-out end-to-end.
- Catatan lama: preflight ini mendahului koneksi Laragon yang terverifikasi pada checkpoint di bagian atas.

## Checkpoint pengelolaan tamu

- `velora-dashboard/src/Guests.tsx` menghubungkan daftar/pencarian awalan, detail dan histori, edit kontak dengan optimistic version, dan pembuatan data tamu. Menu hanya tampil untuk Admin/Resepsionis; Manager tidak mendapat PII.
- Admin mendapat aksi anonimisasi dengan konfirmasi. UI menjelaskan batasnya dan menampilkan penolakan 409 bila ada histori; API hanya mengubah nama/kontak untuk tamu tanpa reservasi.
- `npm.cmd run typecheck`, `npm.cmd run build`, dan `git diff --check` dashboard berhasil setelah checkpoint ini. Browser, konflik versi nyata, izin per role melalui sesi, serta anonimisasi pada database masih belum diverifikasi.

## Checkpoint Pengaturan dan Audit Log

- `velora-dashboard/src/Settings.tsx` menghubungkan baca profil hotel dan kebijakan, ubah nama hotel, serta perubahan waktu check-in/out, hold, batas inap, cutoff pembatalan, dan persentase DP menggunakan `policyVersion`. Status payment gateway hanya ditampilkan; UI tidak mengaktifkannya.
- `velora-dashboard/src/AuditLogs.tsx` menampilkan daftar berpaginasi dan filter tanggal/aksi/entitas. UI tidak membaca metadata audit yang dapat memuat data sensitif.
- Admin-only menu cocok dengan izin tulis API. `npm.cmd run typecheck`, `npm.cmd run build`, dan `git diff --check` dashboard berhasil setelah penambahan layar. Browser, role session, perubahan nyata, audit dan bentrok versi masih terbuka.

## Checkpoint galeri foto dan CMS

- Admin dapat mengunggah foto dari Master Kamar dan menautkannya ke galeri tipe kamar (maksimal 12), mengatur posisi, alt text ID/EN, dan melepas foto. API memvalidasi ownership hotel, mencatat audit, memproses raster ke WebP, dan memberi MD5 checksum untuk integritas file.
- Admin dapat membuat, mengedit, mengurutkan, menerbitkan, dan menonaktifkan fasilitas serta menautkan foto; nama terjemahan fasilitas digunakan sebagai alt text. Landing publik hanya menampilkan fasilitas aktif yang diterbitkan.
- CMS menerima foto per bagian dan alt text untuk kedua bahasa. Image ID dicek scope hotel saat menyimpan dan menerbitkan; media yang dipakai draf/publik ditolak saat dihapus.
- API publik mengirim WebP hanya ketika dirujuk oleh tipe kamar/fasilitas yang terbit atau CMS yang terbit. Katalog menyediakan URL dan alt text; landing menampilkan foto kamar, section, atau hero dengan fallback ilustrasi.
- Model `RoomImage` dan `MediaAsset` sudah ada, sehingga checkpoint tidak menambah migrasi. `npm.cmd run typecheck` dan `npm.cmd run build` pada API, dashboard, serta landing page berhasil setelah perubahan (exit 0).
- Belum diuji: upload multipart melalui browser, output WebP/checksum pada file synthetic, attach/detach bersamaan, pembatasan media lintas hotel, headers/body endpoint publik, dan visual responsif dengan gambar. MySQL/API lokal dan browser belum aktif.

## Checkpoint landing publik

- Skill `marketing-portfolio-ui-ux` dibaca dari `C:/Users/Zikry/.agents/skills/marketing-portfolio-ui-ux/SKILL.md`; referensi `creative-public-experiences.md` dan `marketing-patterns.md` dipakai untuk menyusun jalur landing → katalog/detail → pencarian/booking → konfirmasi dan pelacakan.
- `velora-landingpage/src/main.tsx` dan `src/PublicContent.tsx` kini memberi navigasi responsif, hero CMS/fallback, pencarian tanggal, katalog dinamis, detail kamar, booking, fasilitas, dan halaman lacak. `src/public.css` menata desktop/mobile, tema, fokus dan reduced motion.
- `src/Booking.tsx` memakai endpoint invoice publik setelah reservasi berstatus CHECKED_OUT. UI menampilkan snapshot minimum tanpa PII tamu dan menyediakan dialog cetak browser; styling print A4 disiapkan.
- `public/velora-dusk.jpg` disalin dari ilustrasi project di dashboard; README menandainya sebagai gambar ilustrasi, bukan foto hotel sebenarnya.
- `npm.cmd run typecheck` dan `npm.cmd run build` pada `velora-landingpage` berhasil (exit 0). Browser Codex gagal membuka `localhost`, `127.0.0.1`, dan IP LAN dengan timeout; screenshot dan interaksi halaman belum terverifikasi.
- R01 asli belum tersedia. Tampilan landing ini tidak diklaim cocok persis dengan referensi tersebut.

- Skill `developer-environment` dan `backend-feature-engineering` dibaca dari `C:/Users/Zikry/.agents/skills/`. Baseline dan task map DevBrain lokal dipakai untuk preflight dan antrean fase. Workflow sinkronisasi eksternal tidak dijalankan.
- `node --version` menghasilkan v26.5.0 dan `npm.cmd --version` menghasilkan 11.17.0.
- Pemeriksaan proses tidak menemukan MySQL aktif saat preflight. Migrasi belum dijalankan pada database.
- R02 dashboard dark dan R03 login light telah diberikan di percakapan dan menjadi acuan foundation. File gambar referensi tidak tersedia sebagai file repo; R01 landing page masih belum tersedia. Screenshot browser pada kedua tema dan keyboard QA belum dijalankan.
- `npm.cmd install --no-audit --no-fund --fetch-retries=0 --fetch-timeout=15000` berhasil (exit 0) setelah akses registry di luar sandbox. Percobaan awal `npm.cmd ping` gagal dengan ENOTFOUND. npm memberi peringatan tentang lifecycle script Prisma/esbuild, tetapi perintah verifikasi berikut berhasil tanpa mengubah konfigurasi global.
- `npm.cmd run db:validate`, `npm.cmd run db:generate`, dan `prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script` berhasil. Migrasi SQL dihasilkan tanpa membuka koneksi ke MySQL.
- `npm.cmd run typecheck` dan `npm.cmd run build` berhasil (exit 0). Build ulang backend setelah penyesuaian timeout juga berhasil.
- Smoke test API hasil build dengan port database lokal yang tidak mendengarkan: request awal timeout setelah 20 detik. Setelah timeout pool diatur, endpoint `GET /api/v1/health` mengembalikan HTTP 503 dengan kode `DATABASE_UNAVAILABLE`. Jalur HTTP 200 menunggu MySQL demo.
- Gate F0 untuk koneksi database, migrasi, seed lokal, dan health API kini lulus. Gate visual R01, QA browser, dan uji alur bisnis tetap terbuka.

## Verifikasi setelah pemisahan repositori

- Build API dan landing page lulus. Uji controller fasilitas dan invoice publik dengan Prisma stub lulus untuk izin Admin, validasi bilingual, publikasi dan penonaktifan, audit, kecocokan kode dengan token, serta penyaringan snapshot invoice. Browser dan MySQL belum diuji untuk batch ini.

- Build dan uji controller lima endpoint tamu/audit dengan Prisma stub lulus. Uji meliputi validasi kontak, daftar ringkas, histori, penolakan edit usang dan akses Manager, pembatasan audit untuk Admin, sanitasi respons audit, serta rentang hari Jakarta. MySQL dan UI belum diuji.

- Build dan uji controller untuk detail reservasi, cancel, no-show, baca pengaturan, dan ubah pengaturan lulus. Prisma stub memeriksa saldo dan pembatasan kontak Manager, batas waktu no-show, pelepasan alokasi, flag review refund, izin Admin, larangan mengaktifkan gateway, dan konflik versi kebijakan. MySQL dan UI belum diuji.

- Build API dan uji controller lima endpoint laporan lulus. Fixture Prisma stub menguji batas rentang Jakarta, izin Manager/Admin, penolakan Resepsionis, total okupansi tertimbang, kas setelah refund, pendapatan kamar setelah diskon, struktur PDF, serta membuka kembali XLSX dan membandingkan totalnya dengan JSON. MySQL, tampilan PDF di pembaca dokumen, serta UI laporan belum diuji.

- Build API, dashboard, dan landing page lulus untuk ringkasan dan checkout online nonaktif. Uji controller dengan Prisma stub memeriksa batas hari Jakarta, okupansi, ledger netto, penolakan akun wajib ganti kata sandi, dan respons 503 tanpa akses database pada handler pembayaran online. Browser dan agregasi MySQL belum diuji.

- Build dan uji controller invoice serta kesiapan kamar lulus. Uji memeriksa cakupan hotel, pembatasan snapshot Manager, 404 invoice, penolakan mutasi Manager, versi bentrok, kamar berpenghuni, serta perubahan ke READY dengan log dan audit. Uji berlangsung dengan Prisma stub. MySQL dan dashboard belum diuji.

- Build dan uji controller pembayaran manual dengan Prisma stub lulus. Cakupan meliputi DP, pelunasan, penolakan overpayment dan metode online, idempotensi, audit, serta akses baca Manager dan penolakan mutasinya. Transaksi pembayaran dan check-out belum diuji bersama pada MySQL.

- Build API dan pengujian controller front desk dengan Prisma stub lulus. Skenario meliputi Manager dilarang, versi usang, konflik okupansi, check-in berhasil, saldo belum lunas, serta check-out yang menghasilkan invoice, log kondisi, pelepasan alokasi, dan status CLEANING. Transaksi dan konflik concurrent pada MySQL belum diuji untuk endpoint baru.

- Dua endpoint reservasi staf lulus build dan uji controller dengan Prisma stub. Uji mencakup scope hotel, pagination, filter tanggal/source/kode, penolakan status tidak valid, pembatasan akun yang harus mengganti kata sandi, dan penolakan POST oleh Manager. Jalur sukses walk-in pada MySQL belum diuji.

- Build API dan landing page lulus. Pada MySQL 8 sementara, assertion integrasi controller lulus untuk harga server, dua transaksi paralel memperebutkan satu kamar, rollback tanpa tamu yatim, retry idempoten, konflik payload, token pelacakan salah, dan booking bersebelahan. Harness keluar dengan kode 1 karena Windows menolak penghapusan direktori sementara setelah proses dihentikan. Uji browser belum dijalankan.

- Build API dan landing page lulus untuk CMS publik, katalog, dan pencarian tanggal (exit 0). Uji controller availability memakai Prisma stub untuk penolakan tanggal tidak valid, batas check-out eksklusif, dan minimum jumlah kamar. Query inventory di MySQL dan interaksi browser belum diuji.

- Build API dan dashboard lulus setelah perubahan alur kata sandi (exit 0). Uji controller dengan Prisma stub lulus untuk hash kata sandi sementara, penolakan kata sandi lama yang salah, penggantian kata sandi, perubahan versi sesi, audit, dan penghapusan cookie. Pengujian reset melalui browser dan MySQL masih tertunda.

- API dan dashboard lulus build setelah penambahan CMS. Uji controller dengan Prisma stub mencakup larangan mutasi Manager, validasi dua bahasa, pemisahan draft dan versi publik, penerbitan ulang, penolakan revisi lama, dan audit. Publikasi atomik masih perlu diuji di MySQL.

- Build API dan dashboard untuk pengelolaan akun lulus. Uji controller akun dengan Prisma stub memeriksa 403 untuk Manager, Argon2id, 409 untuk Admin terakhir, penggantian role, penonaktifan, dan permintaan pencabutan sesi. MySQL dan browser belum diuji untuk perubahan akun ini.

- Master kamar dan tipe kamar lulus pengujian API pada MySQL 8 sementara (exit 0). Cakupan meliputi data seed dan pagination, create/edit/nonaktif Admin, audit transaksi, tarif string, publikasi katalog, konflik duplikat, larangan menonaktifkan kamar beralokasi atau tipe yang masih dipakai, serta akses baca dan penolakan mutasi Manager/Resepsionis. Percobaan awal memakai ekspektasi 48 untuk semua role, kemudian diperbaiki menjadi 49 setelah Admin membuat satu kamar dan menonaktifkannya tanpa menghapus riwayat.
- Build API dan dashboard berhasil (exit 0). Pengujian interaksi Master Kamar melalui browser belum dijalankan. `velora-api/.env` untuk Laragon belum tersedia saat verifikasi.

- HeidiSQL terhubung ke MySQL 8.0.30. Skema `velora_demo` kosong diverifikasi sebelum impor tiga migrasi SQL. Setelah impor, HeidiSQL menunjukkan 25 tabel, 53 foreign key, dan indeks unik inventory `hotelId,roomId,stayDate`. Database lain tidak ditulis. Riwayat Prisma Laragon perlu dibuat dengan `migrate resolve` setelah pengecekan drift.
- Uji pada MySQL sementara lulus untuk migrasi, seed ulang, build API, katalog publik, dan autentikasi tiga role (exit 0). API katalog mengembalikan tiga tipe kamar, string tarif, detail, 404 untuk slug yang tidak ada, dan 400 untuk limit di luar rentang. Uji booking paralel masih menunggu service reservasi.

- Uji autentikasi pada instance MySQL 8.0.30 sementara di loopback port 13309 berhasil (exit 0). Migrasi diterapkan, seed berhasil dua kali, dan API health mengembalikan HTTP 200. Login ketiga role, kredensial salah, origin salah, akses anonim, akses lintas role, cookie HttpOnly, rotasi refresh, penolakan reuse dan pemutusan sesi saat logout lulus. Database Laragon utama tidak dipakai.
- Build API dan dashboard berhasil. Uji Argon2id memeriksa prefix encoded hash, salt berbeda, dan verifikasi kata sandi benar/salah. Login di browser dan screenshot responsif masih belum diuji.

- Fondasi tema dan locale mengikuti palet PRD dan memakai preferensi browser per origin. Skill `design-system-architect` dan `internationalization-localization` dibaca dari `C:/Users/Zikry/.agents/skills/`. Build kedua frontend, termasuk typecheck, berhasil (exit 0). Persistensi dan tampilan aktual masih perlu QA browser.

- Instalasi mandiri berhasil di ketiga repo dan menghasilkan tiga `package-lock.json`.
- `npm.cmd run typecheck` dan `npm.cmd run build` berhasil di ketiga repo (exit 0).
- `npm.cmd run db:validate` dan `npm.cmd run db:generate` berhasil di `velora-api` (exit 0).
- Setelah salinan checkpoint di root dihapus, smoke test menjalankan API dan dua server Vite secara bersamaan. Port 5173 dan 5174 menyajikan HTML dan meneruskan `GET /api/v1/health` ke API dengan respons 503 `DATABASE_UNAVAILABLE` dari koneksi uji tanpa MySQL (exit 0). Percobaan pertama memanggil proxy sebelum API siap. Uji ulang menunggu server siap sebelum mengirim request.

## Verifikasi batch 22 endpoint

Build API lulus. Smoke test HTTP anonim menerima 401 pada 22 route baru. Uji controller dengan Prisma stub lulus untuk konversi PNG ke WebP, penolakan SVG, checksum dan penghapusan file, extend dengan tarif snapshot, transfer sebelum check-in, dan struktur PDF. MySQL, browser, dan multipart HTTP terautentikasi belum diuji.
