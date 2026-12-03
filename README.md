# PlayMatrix

Crash, Satranç ve Pişti oynanan, sanal **MC** (gerçek para değeri yoktur) ile çalışan oyun platformu.
Tek bir Node.js sunucusu hem web sayfalarını hem de API + gerçek zamanlı (Socket.io) bağlantıları sunar;
veriler Firebase (Firestore + Authentication) üzerinde tutulur.

- **Ana sayfa:** giriş yapan oyuncuya kişisel karşılama ve "bugün" şeridi (seviye, çark, haftalık sıra), canlı Crash önizlemesi, masalar, günlük çark, haftalık yarış, promosyon kodu, sıralama, **canlı akış** (büyük Crash çıkışları, masa galibiyetleri, seviye atlamaları; oyuncu profilinden kapatılabilir), profil, Sosyal Merkez, bildirimler, destek. Ana ekrana yüklenebilir (PWA) ve çevrimdışı sayfası vardır.
- **Oyunlar:** Crash (en fazla 100x), Satranç (saatli, tam kurallı, bot + PvP), Pişti (2 kişilik, tek deste, bot + PvP).
- **Yönetim paneli:** `/admin/` — 3 adımlı giriş, canlı metrik grafikleri (çevrimiçi, bahis hacmi, Crash kasa neti, bellek, olay döngüsü), komut paleti (`Ctrl/⌘ K`), klavye kısayolları (`?`), CSV dışa aktarma (kullanıcılar, hesap hareketleri, denetim kaydı), kullanıcılar, bakiye, seviye, yaptırımlar, Crash kontrol merkezi, bot zorlukları, ödüller, çark, promosyon kodları, ana sayfa içeriği, renk teması, sohbet moderasyonu, destek, duyurular, bakım modu, denetim kaydı.

## Hızlı başlangıç (yerel)

Gereken: Node.js 22.

```bash
npm ci
npm run dev        # http://localhost:3000 — bellek içi veritabanı + geliştirme girişi
npm test           # 77 uçtan uca test (ekonomi, oyunlar, admin)
npm run check      # sözdizimi + CSP (satır içi betik/stil yok) denetimi
```

`npm run dev` Firebase'e bağlanmaz: veriler bellektedir ve sunucu kapanınca silinir. Giriş ekranında herhangi bir
ad yazmak o adla bir geliştirme hesabı açar (şifre kontrol edilmez). Yönetim paneli için `/admin/` adresinde
`admin` adıyla giriş yapın; panel şifresi `dev-admin`, PIN `000000` olur. Bu geri dönüş **yalnızca** `NODE_ENV` production değilken ve `DEV_AUTH=1` iken çalışır;
canlıda şifre ve PIN özetleri tanımlı değilse panel hiç açılmaz.

## Canlıya alma (Render)

1. Render'da servis: **Node**, build `npm ci --omit=dev`, start `node server.js`, health check `/api/health`.
2. **Instance sayısı 1** olmalı (Crash turları, masalar ve yönetici oturumları bellekte tutulur).
3. Ücretsiz plan 15 dakika hareketsizlikte uyur; uyanırken site "Sunucu uyanıyor" gösterir. 7/24 canlı oyun için Starter planı önerilir.
4. Ortam değişkenlerini aşağıdaki tabloya göre girin. `render.yaml` aynı ayarları Blueprint olarak içerir.
5. Sunucu kapanırken (deploy/yeniden başlatma) bekleyen masalar ve süren oyunlar **iade edilerek** kapanır;
   beklenmedik bir çökme olursa açılışta yarım kalan tüm bahisler otomatik iade edilir.

### Ortam değişkenleri

| Değişken | Zorunlu | Açıklama |
|---|---|---|
| `NODE_ENV` | evet | `production` |
| `FIREBASE_SERVICE_ACCOUNT` | evet | Firebase → Proje ayarları → Hizmet hesapları → *Yeni özel anahtar oluştur*. JSON dosyasının tamamı, tek satır. |
| `ADMIN_EMAILS` | evet* | Yönetici e-postaları (virgülle). E-posta doğrulanmış olmalı. |
| `ADMIN_UIDS` | hayır* | E-posta yerine/yanında Firebase UID listesi. *İkisinden en az biri gerekli. |
| `ADMIN_PASSWORD_HASH` | evet | Panel şifresinin scrypt özeti. |
| `ADMIN_PIN_HASH` | evet | 6 haneli PIN'in scrypt özeti. |
| `PUBLIC_SITE_URL` | evet | `https://playmatrix.com.tr` |
| `PUBLIC_API_URL` | önerilir | API'nin herkese açık adresi, ör. `https://zentrastoreproyonlendirme.onrender.com` |
| `ALLOWED_ORIGINS` | hayır | Ek CORS kökenleri (virgülle). Site, www ve API adresi zaten izinlidir. |
| `TRUST_PROXY` | hayır | Render için `1` (varsayılan). |
| `LOG_LEVEL` | hayır | `info` (varsayılan), `warn`, `error`, `debug`. |
| `ADMIN_SESSION_HOURS` / `ADMIN_IDLE_MINUTES` | hayır | Yönetici oturumu süresi (8 sa) ve boşta kalma sınırı (60 dk). |
| `FIREBASE_WEB_API_KEY`, `FIREBASE_AUTH_DOMAIN`, … | hayır | Boşsa koddaki `playmatrixpro-b18b7` proje ayarları kullanılır. |
| `FIRESTORE_DATABASE_ID` | hayır | Varsayılan `(default)`. Firestore'da adlandırılmış bir veritabanı kullanıyorsanız adını yazın. |

**Canlıda asla `DEV_AUTH` tanımlamayın.**

### Yönetici şifresi ve PIN'i değiştirmek

```bash
npm run hash-secret -- --generate        # yeni güçlü şifre + PIN ve ikisinin özeti
npm run hash-secret -- "KendiŞifren123!" # kendi şifrenin özeti (en az 12 karakter)
npm run hash-secret -- --pin 482913      # kendi PIN'inin özeti
```

Çıkan `ADMIN_PASSWORD_HASH` ve `ADMIN_PIN_HASH` değerlerini Render'a birebir yapıştırıp servisi yeniden başlatın.
Sunucu açık şifreyi hiçbir yerde saklamaz. Panel girişi: önce yönetici e-postasıyla site hesabına giriş,
sonra panel şifresi, sonra PIN. 5 hatalı denemede hesap 15 dakika kilitlenir; tüm denemeler denetim kaydına yazılır.

## Alan adı

İki seçenek de desteklenir; istemci API adresini kendisi bulur (`/api/health` aynı kökende yanıt veriyorsa onu,
vermiyorsa `PUBLIC_API_URL`'yi, o da yoksa Render adresini kullanır):

- **Önerilen:** `playmatrix.com.tr` alan adını doğrudan Render servisine bağlayın (Render → Settings → Custom Domains).
  Sayfa, API ve soket aynı kökende çalışır; ek ayar gerekmez.
- **GitHub Pages + Render:** Depodaki `CNAME` ve `.nojekyll` dosyalarıyla sayfalar GitHub Pages'ten, API Render'dan sunulur.
  Bu durumda `PUBLIC_API_URL` tanımlı olmalı.

## Firebase ayarları

0. **Firestore veritabanını oluşturun (bir kez):** Firebase Console → *Build → Firestore Database → Create database*,
   **Standard / Native** mod, konum `eur3` ya da `europe-west1`, "production mode" kuralları.
   Veritabanı yoksa sunucu çökmez: loglarda `VERİTABANI HAZIR DEĞİL (missing)` yazar, `/api/health` `ready:false` döner,
   oyunculara "kısa bakım" ekranı, `/admin/` sayfasına kurulum adımları gösterilir. Sunucu 20 saniyede bir yeniden dener
   ve veritabanı oluşunca kendiliğinden açılır (yeniden dağıtım gerekmez).
1. **Authentication → Sign-in method:** E-posta/Şifre açık.
2. **Authentication → Settings → Authorized domains:** `playmatrix.com.tr`, `www.playmatrix.com.tr` ve Render adresi
   (`zentrastoreproyonlendirme.onrender.com`) ekli olmalı.
3. **Güvenlik kuralları ve dizin:** Tarayıcı veritabanına doğrudan erişmez; her şey sunucudaki Admin SDK ile yapılır.
   Bu yüzden kurallar her şeyi reddeder:

   ```bash
   npm i -g firebase-tools
   firebase login
   firebase deploy --only firestore:rules,firestore:indexes,database,storage
   ```

4. Google Cloud'da Web API anahtarına HTTP yönlendiren kısıtı koyduysanız site alan adlarını ve Render adresini ekleyin.

## Oyun ve ekonomi kuralları (varsayılanlar)

| Konu | Değer |
|---|---|
| Kayıt ödülü | 1.000 MC |
| E-posta doğrulama ödülü | 2.500 MC |
| Haftalık aktiflik (en çok harcayan 3 kişi) | 1. 2.500, 2. 1.500, 3. 500 MC — Pazartesi 00:00 TSİ otomatik |
| Crash bahis | en az 10, en çok 5.000 MC — çarpan tavanı 100x (panelden 2x–100x arası) |
| Satranç / Pişti bahis | en az 500, en çok 5.000 MC |
| Seviye | Yalnızca oyunlarda harcanan MC ile ilerler (XP yok). 1. seviyede her 1.000 MC barı %25 ilerletir; her seviye %7 daha fazla harcama ister. |
| Bot zorluğu | Seviyeye göre: 1–9 Kolay, 10–24 Orta, 25–44 Zor, 45+ Usta (eşikler arasında kademeli güçlenir). Oyuncu daha zor botu seçip daha yüksek çarpanla oynayabilir. |

Bahis limitleri panelden daraltılabilir ama yukarıdaki mutlak sınırların dışına çıkarılamaz.
Tüm değerler (ödüller, çark dilimleri, Crash oranları, bot parametreleri, seviye eğrisi, sohbet kuralları) yönetim panelinden değiştirilebilir.

## Güvenlik özeti

- Katı CSP (satır içi betik/stil yok), Helmet, CORS izin listesi, istek boyutu ve hız sınırları.
- Kimlik: Firebase ID token (çerez yok). Yasaklı hesap ve "tüm oturumları kapat" sunucuda anında uygulanır.
- Bakiye ve bahisler yalnızca Firestore işlemleriyle (transaction) değişir; her ödül/düzeltme deftere (ledger) yazılır, tekrar ödeme yapılamaz.
- Oyun sonuçları tamamen sunucuda hesaplanır; Pişti'de rakibin eli ve destenin sırası istemciye hiç gönderilmez, botlar da göremez.
- Crash noktası tur bitene kadar hiçbir istemciye gönderilmez. Rastgelelik `crypto` tabanlıdır.
- Sohbet: Türkçe küfür ve bağlantı filtresi, yavaş mod, susturma, engelleme, şikâyet.
- Yönetici paneli: 3 katmanlı giriş, kilitlenme, süreli/boşta düşen oturum, her işlemin denetim kaydı.

## Klasörler

```
server.js                 Express + Socket.io giriş noktası, statik dosyalar, kapanış/iade
server/config             ortam değişkenleri, Firebase başlatma
server/middleware         kimlik, güvenlik başlıkları, hız sınırları
server/routes             public, auth, me, rewards, social, admin API'leri
server/services           ekonomi, kullanıcılar, seviyeler, ödüller, çark, promosyon, sosyal, destek, bildirim, yönetim
server/games              crash, chess (motor + yapay zekâ işçisi), pisti (motor + bot), ortak masa altyapısı
server/realtime           soket kimliği, odalar, canlı istatistik
shared                    istemci ve sunucunun ortak kullandığı katalog ve satranç motoru
assets                    CSS, JS modülleri, yazı tipleri, ikonlar, görseller (tamamı yerel)
games/{crash,chess,pisti} oyun sayfaları
admin/                    yönetim paneli
legal/                    kullanım koşulları, gizlilik (KVKK), sorumlu oyun
firebase/                 güvenlik kuralları ve dizinler
scripts                   testler, sözdizimi denetimi, şifre özeti aracı
```
