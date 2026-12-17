# Velora API

### Email konfirmasi booking publik

Setelah reservasi publik baru tersimpan, API dapat mengirim tautan pribadi otomatis lewat Resend.
Isi `RESEND_API_KEY`, `BOOKING_EMAIL_FROM` (alamat dari domain pengirim yang sudah diverifikasi), dan
`BOOKING_PUBLIC_ORIGIN` (origin HTTPS landing page yang bisa dibuka tamu) di `.env`, lalu restart API.
Matikan click tracking pada domain pengirim karena tautan mengandung akses pribadi.
Jika pengiriman tidak tersedia atau belum terkonfirmasi, booking tetap sah dan tamu dapat menyalin tautan dari layar konfirmasi.
Pengiriman dicoba sekali untuk reservasi baru, setelah transaksi database berhasil. Pengulangan request booking dengan idempotency key yang sama tidak mengirim ulang.

REST API NestJS dan Prisma/MySQL untuk Velora Dashboard dan Velora Landing Page. Gunakan Node.js 24 LTS dan MySQL 8 di Laragon.

Jalankan dari folder repo ini. Siapkan database demo `velora_demo` dengan charset `utf8mb4`, lalu gunakan dua akun lokal yang dibatasi ke schema tersebut: `velora_app` untuk akses runtime (SELECT/INSERT/UPDATE/DELETE) dan `velora_migrator` untuk migrasi (hak DDL dan DML pada `velora_demo` saja). Jangan memakai root sebagai akun aplikasi. Salin `.env.example` menjadi `.env`, isi kedua URL dengan password acak yang berbeda, dan isi `JWT_SECRET` dengan nilai acak minimal 32 byte. Untuk membuat secret lokal, jalankan `node -p "require('node:crypto').randomBytes(32).toString('hex')"`. Simpan hasilnya di `.env`.

Untuk seed login demo lokal, isi tiga variabel `DEMO_*_PASSWORD` dengan kata sandi berbeda (8–128 karakter), lalu aktifkan `ALLOW_DEMO_SEED=true`. Seed dibatasi ke `velora_demo` di localhost, membuat hotel/pengaturan dan akun staf saja, serta tidak mengisi kamar, booking, fasilitas, atau konten website. Setelah selesai, nonaktifkan kembali flag seed. Untuk menghapus data sintetis yang pernah dibuat seed lama, aktifkan database lokal lalu jalankan di PowerShell:

```powershell
$env:ALLOW_DEMO_SEED='true'; npm.cmd run db:clear-demo-content; Remove-Item Env:ALLOW_DEMO_SEED -ErrorAction SilentlyContinue
```

Pembersihan hanya menghapus fixture yang dikenali dan berhenti bila menemukan relasi operasional atau gambar lain; akun staf, pengaturan hotel, tabel legacy, dan data lain dipertahankan.

### Database yang sudah dibuat lewat HeidiSQL

Database impor dapat menyimpan tabel CMS lama yang tidak dimodelkan oleh Prisma. `prisma migrate diff` dapat melaporkan tabel itu sebagai penghapusan; jangan jalankan hasil diff mentah. Pertahankan tabel legacy dan datanya. Pada database impor ini, cocokkan schema tabel yang dimodelkan API dan backup penuh sebelum rekonsiliasi. Daftarkan migrasi sebagai applied hanya setelah schema aktual telah sesuai.

```powershell
npm.cmd exec -- prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code
# Lanjut jika tidak ada perbedaan (exit 0).
npm.cmd exec -- prisma migrate resolve --applied 20261203000100_foundation
npm.cmd exec -- prisma migrate resolve --applied 20261203000200_session_remember
npm.cmd exec -- prisma migrate resolve --applied 20261203000300_operations
```

### Instalasi aplikasi

```powershell
npm.cmd ci
npm.cmd run db:validate
npm.cmd run db:generate
npm.cmd run db:migrate
npm.cmd run db:seed
npm.cmd run typecheck
npm.cmd run build
npm.cmd run dev
```

API lokal berjalan di `http://127.0.0.1:3000`. Cek `GET /api/v1/health`. HTTP 200 menunjukkan koneksi database berhasil. HTTP 503 dengan `DATABASE_UNAVAILABLE` menunjukkan database belum terjangkau.

- Dashboard staf berjalan di port 5173.
- Landing page berjalan di port 5174.
- Kedua frontend meneruskan `/api` ke port 3000 lewat proxy Vite.

Buka dashboard di `http://localhost:5173/login`, lalu uji `demo.admin`, `demo.manager`, dan `demo.reception` dengan kata sandi yang kamu isi. Gunakan hostname dan port yang sama dengan `APP_ORIGIN`. Dashboard menentukan route dari role yang dikirim API. API memeriksa sesi dan role pada `/api/v1/staff/admin`, `/api/v1/staff/manager`, dan `/api/v1/staff/reception`.

Seed hanya membuat hotel demo, pengaturan, dan akun staf. Kamar, booking, fasilitas, dan konten website disiapkan lewat CRUD Admin. Katalog publik tersedia pada `GET /api/v1/public/room-types` dan `GET /api/v1/public/room-types/:slug`. Untuk menghapus fixture lama yang pernah dibuat seed sebelumnya, aktifkan DB Laragon lalu jalankan `npm.cmd run db:clear-demo-content`.

Staf memakai `GET /api/v1/reservations` dengan filter opsional `page`, `limit`, `status`, `source`, `search` (awalan kode booking), dan `date` (malam inap). Admin dan Resepsionis dapat membuat walk-in lewat `POST /api/v1/reservations` dengan cookie sesi, origin dashboard, serta `Idempotency-Key` UUID v4. Ambil `quoteId` dari `POST /api/v1/public/booking/quote`, lalu kirim `quoteId`, `guest` (nama, email, telepon), `paymentChoice: "PAY_AT_HOTEL"`, dan `policyConsent: true`. Quote ini menggunakan tipe kamar yang aktif dan dipublikasikan.

Admin dan Resepsionis dapat memakai dua endpoint front desk dengan cookie sesi, origin dashboard, dan versi reservasi terbaru:

- `POST /api/v1/reservations/:id/check-in` menerima `{ "version": 0, "guestVerified": true }`. Check-in berjalan pada tanggal kedatangan di zona hotel, mulai dari jam check-in pada snapshot booking. Semua kamar harus siap, dialokasikan, dan kosong.
- `POST /api/v1/reservations/:id/check-out` menerima `{ "version": 1, "settlementConfirmed": true }`. Check-out membutuhkan saldo lunas berdasarkan ledger, menandai kamar `CLEANING`, dan membuat snapshot invoice final. Check-out lebih awal melepaskan malam yang belum terpakai. Tagihan tetap mengikuti total reservasi karena alur penyesuaian tarif belum tersedia.

Ledger staf dibaca melalui `GET /api/v1/payments` dengan filter opsional `reservationId`, `page`, dan `limit`. Admin dan Resepsionis mencatat pembayaran yang sudah diterima melalui `POST /api/v1/payments` dengan `Idempotency-Key` UUID v4 dan body `{ "reservationId": "<uuid>", "amount": "150000.00", "method": "CASH", "received": true }`. Metode `TRANSFER` juga didukung. Reservasi harus berstatus `CONFIRMED` atau `CHECKED_IN`. Saldo dihitung dari ledger dan pembayaran lebih ditolak. Setelah pembayaran, muat ulang reservasi untuk mendapatkan versi terbaru sebelum check-out.

- `GET /api/v1/invoices/:id` membaca invoice final. Gunakan `invoiceId` dari respons check-out. Admin dan Resepsionis mendapat snapshot invoice, sementara Manager mendapat metadata dan total tanpa nama tamu atau nomor kamar.
- `PATCH /api/v1/rooms/:id/condition` menerima `{ "physicalStatus": "READY", "version": 2, "reason": "Pembersihan selesai" }`. Admin dan Resepsionis memakai versi terbaru dari detail kamar. Endpoint ini menangani transisi `CLEANING` ke `READY` setelah kamar kosong.

- `GET /api/v1/dashboard/summary?date=YYYY-MM-DD` memberi ringkasan hari hotel, kedatangan/keberangkatan, dan enam aktivitas terbaru tanpa data kontak tamu. Jika tanggal kosong, API memilih hari ini di zona hotel. Penerimaan bersih memakai ledger posted, dan okupansi hanya mencakup malam yang tercatat terjual. Pada alur saat ini, malam terjual dicatat ketika checkout selesai.
- `POST /api/v1/payments/online/checkout` selalu memberi 503 dengan kode `ONLINE_PAYMENT_DISABLED` sampai integrasi Matik disetujui.

Admin dan Manager dapat membaca `GET /api/v1/reports/daily`, `/revenue`, `/occupancy`, dan `/bookings`. Gunakan `start` dan `end` berformat `YYYY-MM-DD` untuk rentang inklusif hingga 366 hari, atau kosongkan keduanya untuk hari hotel saat ini. Respons mencakup data per hari dan total periode. Penerimaan kas dipisah dari pendapatan kamar berdasarkan malam yang tercatat terjual.

`GET /api/v1/reports/export` memakai filter yang sama, dengan tambahan `report=daily|revenue|occupancy|bookings`, `format=pdf|xlsx`, dan `locale=id|en`.

- `GET /api/v1/reservations/:id` menampilkan detail, saldo ledger, versi terbaru, ID invoice, dan untuk Admin/Resepsionis nomor serta kondisi kamar yang dialokasikan. Kontak tamu dan assignment tidak dikirim kepada Manager.
- `POST /api/v1/reservations/:id/cancel` dan `POST /api/v1/reservations/:id/no-show` menerima `{ "version": 0, "reason": "Alasan operasional" }` dari Admin atau Resepsionis. Keduanya mempertahankan histori dan melepaskan alokasi mulai hari ini. No-show hanya untuk reservasi terkonfirmasi setelah tanggal kedatangan berakhir dalam zona hotel. Uang yang sudah diterima ditandai untuk review refund manual.
- `GET /api/v1/hotel/settings` memberi staf pengaturan operasional. Admin dapat mengirim `PATCH /api/v1/hotel/settings` dengan versi kebijakan terbaru, misalnya `{ "policyVersion": 1, "checkInTime": "15:00" }`. Perubahan berlaku untuk quote baru.

- Admin dan Resepsionis memakai `GET /api/v1/guests` untuk daftar ringkas dan pencarian awalan nama, `GET /api/v1/guests/:id` untuk kontak dan 10 reservasi terbaru, `POST /api/v1/guests` untuk menambah tamu, serta `PATCH /api/v1/guests/:id` untuk mengubah nama atau kontak dengan `updatedAt` dari detail terbaru. Kirim `null` untuk mengosongkan email atau nomor telepon.
- Admin memakai `GET /api/v1/audit-logs` untuk daftar audit ringkas dengan filter `action`, `entityType`, `actorId`, `start`, dan `end`. Rentang tanggal menggunakan zona hotel. Daftar audit menyajikan metadata operasional yang diizinkan seperti ID referensi, waktu, dan hasil.

- Admin memakai `GET /api/v1/facilities`, `POST /api/v1/facilities`, `PATCH /api/v1/facilities/:id`, dan `DELETE /api/v1/facilities/:id`. Buat fasilitas dengan `nameId`, `nameEn`, `descriptionId`, dan `descriptionEn`, serta opsi `position` dan `published`. Fasilitas aktif yang terbit ikut dikirim oleh `GET /api/v1/public/site`.
- Tamu memakai `POST /api/v1/public/bookings/invoice` dengan body `{ "bookingCode": "<kode>", "trackingToken": "<token>" }`. Respons 200 memberi versi ringkas invoice final. Token atau kode yang salah, token kedaluwarsa, serta invoice yang belum tersedia memberi respons 404 yang sama.

Master kamar staf tersedia di `/api/v1/rooms` dan `/api/v1/room-types`. Tiga role dapat membaca daftar. Admin dapat membuat, mengedit, dan menonaktifkan data. Penonaktifan mempertahankan riwayat dan ditolak bila kamar masih ada dalam alokasi aktif atau mendatang, atau bila tipe masih dipakai kamar aktif. Tipe hanya muncul di katalog publik saat aktif dan berstatus published.

Baca [keputusan](docs/DECISIONS.md), [antrean fase](docs/PROGRESS.md), dan [bukti QA](docs/QA.md).

## Endpoint tambahan

Semua path berikut memakai prefix `/api/v1`.

- PATCH /auth/profile menerima displayName. GET /users/:id tersedia untuk Admin. GET /hotel/profile membaca profil, dan PATCH /hotel/profile mengubah name.
- GET /rooms/availability dan GET /rooms/calendar memakai start inklusif dan end eksklusif. POST /rooms/:id/blocks menerima start, end, dan reason.
- PATCH /reservations/:id menerima version dan guestCount. POST /reservations/:id/extend menerima version, reason, checkOutDate, dan expectedDelta. POST /reservations/:id/transfer menerima version, reason, assignmentId, dan roomId untuk transfer dalam tipe yang sama sebelum check-in.
- DELETE /guests/:id menganonimkan tamu tanpa histori reservasi. PATCH /cms/sections/:id menerima pasangan konten id dan en dan membuat revisi draf.
- Catat transfer dengan received: false untuk membuat pembayaran pending. POST /payments/:id/verify dan /reject menerima versi reservasi melalui version dan reason. POST /payments/:id/reverse juga menerima amount dan kind REFUND atau VOID. Reversal mencatat koreksi ledger pembayaran manual.
- GET /invoices/:id/pdf mengunduh invoice final. GET /reports/room-performance membaca ADR dan RevPAR per tipe.
- POST /media menerima multipart field file berupa PNG, JPEG, atau WebP maksimum 5 MB. File diolah menjadi WebP dan disimpan di local-storage/media secara default. DELETE /media/:id menghapus media tanpa referensi aktif.
- Admin mengelola galeri melalui GET/POST `/room-types/:roomTypeId/images`, PATCH/DELETE `/room-types/:roomTypeId/images/:imageId`. Maksimal 12 gambar per tipe kamar; alt text Indonesia/Inggris dan posisi disimpan.
- GET `/public/media/:id` mengirim WebP hanya bila gambar terhubung ke tipe kamar/fasilitas terbit atau CMS terbit. CMS dapat menyimpan `imageId` dan teks alternatif per bahasa di JSON terstruktur; draf tetap privat sampai diterbitkan.
- GET /search menggunakan q. GET /notifications dan PATCH /notifications/:id/read memakai scope penerima.
