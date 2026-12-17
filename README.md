# ShidoChess — HTML & JS Chess Arena

Game catur berbasis **HTML, CSS, dan JavaScript murni** (tanpa framework & tanpa backend server) dengan 3 mode utama:

1. **vs Komputer (AI)** *(Tanpa Shido)* — AI Alpha-Beta Pruning + Piece-Square Tables + Quiescence Search (3 tingkat kesulitan).
2. **vs Manusia (Kasual)** *(Tanpa Shido)*:
   - **Lokal (Pass & Play):** Main berdua di 1 perangkat, opsi *Auto-Flip Board* & jam catur lokal.
   - **Online P2P (Invite Link):** Menggunakan **Trystero (WebRTC serverless via Nostr relays)** — buat room, salin link, kirim ke teman, langsung main tanpa daftar akun/server.
3. **Pertandingan / Kejuaraan (Shido Network)** *(Dengan Shido Chain)*:
   - Koneksi wallet Web3 (`ethers.js` v6) & auto-switch ke **Shido Testnet (`9007`)** atau **Shido Mainnet (`9008`)**.
   - Kontrak `contracts/ShidoChessTournament.sol` untuk escrow `SHIDO`, pendaftaran peserta, penyelesaian hasil **EIP-712 Dual-Signature**, jalur sengketa/Arbiter, **Audit Window**, dan klaim hadiah (*Pull Pattern*).
   - Tersedia juga **Mode Simulasi Lokal** agar seluruh alur turnamen, penandatanganan hasil, dan anti-cheat dapat langsung dicoba meskipun kontrak belum di-deploy.
4. **Sistem Anti-Cheat Terintegrasi**:
   - Validasi langkah independen (`chess.js`), jam berbasis timestamp server/event, pencatatan waktu berpikir per langkah (`moveTimeMs`), deteksi perpindahan tab (`visibilitychange` / `blur`), penguncian tombol salin PGN/FEN saat kejuaraan berlangsung, serta panel **Audit PGN & Skor Kecurigaan**.

## Cara Menjalankan

### Cara Paling Praktis (Direkomendasikan — Wajib untuk MetaMask & WebRTC)
Klik dua kali file **`jalankan-server.bat`** (menggunakan PowerShell bawaan Windows, tanpa perlu Node.js/Python), lalu browser akan otomatis membuka:
`http://localhost:8787/index.html`

> Catatan: Membuka `index.html` langsung via `file://` tetap bisa dipakai untuk mode *vs Komputer* dan *vs Manusia Lokal*, tetapi browser memblokir injeksi `window.ethereum` (MetaMask) pada protokol `file://`. Gunakan `jalankan-server.bat` atau Live Server / GitHub Pages / Vercel untuk fitur online & Shido.

## Cara Deploy Smart Contract ke Shido Testnet (`9007`)
1. Tambahkan jaringan **Shido Testnet** di MetaMask:
   - Network Name: `Shido Testnet`
   - RPC URL: `https://rpc-testnet-nodes.shidoscan.com`
   - Chain ID: `9007`
   - Currency Symbol: `SHIDO`
   - Block Explorer: `https://testnet.shidoscan.com`
2. Ambil `SHIDO` testnet dari faucet di [docs.shido.io](https://docs.shido.io/).
3. Buka [Remix IDE](https://remix.ethereum.org), buat file `ShidoChessTournament.sol`, salin isi dari `contracts/ShidoChessTournament.sol`.
4. Compile dengan Solidity `0.8.20` (atau lebih baru).
5. Pada tab *Deploy & Run Transactions*, pilih Environment **Injected Provider - MetaMask** (pastikan MetaMask di Shido Testnet `9007`), lalu klik **Deploy**.
6. Salin alamat kontrak hasil deploy, lalu tempelkan ke menu **Kejuaraan Shido → Pengaturan Kontrak** di aplikasi.
