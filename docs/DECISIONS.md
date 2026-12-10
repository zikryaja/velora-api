# Keputusan implementasi

- Arahan terbaru pemilik proyek menggantikan ketentuan monorepo di PRD. Sumber aktif berada di `velora-dashboard`, `velora-landingpage`, dan `velora-api`. Masing-masing mempunyai lockfile dan remote Git tersendiri. Kedua frontend memakai satu API dan satu database.
- Node lokal terdeteksi v26.5.0 dan npm 11.17.0. Runbook memilih Node 24 LTS sebagai baseline. Laragon memiliki MySQL 5.7 dan 8.0. Fondasi menargetkan MySQL 8 dengan database demo baru.
- Dashboard memakai port 5173 dan landing page memakai port 5174. Keduanya memakai proxy Vite ke Nest pada port 3000. Health check menguji database lewat kueri baca.
- R02 dashboard dark dan R03 login light tersedia sebagai gambar dalam percakapan pengguna dan menjadi acuan foundation; belum ada screenshot QA browser. R01 landing asli belum tersedia, sehingga landing dibentuk dari brand/tokens PRD dan harus dibandingkan ulang bila acuan dikirim.
- Skema awal mencakup hotel, kebijakan hotel, pengguna, dan sesi. Penyimpanan password serta rotasi sesi baru dipakai setelah F1 terimplementasi.
