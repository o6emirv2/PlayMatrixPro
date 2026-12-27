# PlayMatrix

BlackJack, Crash, Satranç ve Pişti oynanan, sanal **MC** (gerçek para değeri yoktur) ile çalışan oyun platformu.
Tek bir Node.js sunucusu hem web sayfalarını hem de API + gerçek zamanlı (Socket.io) bağlantıları sunar;
veriler Firebase (Firestore + Authentication) üzerinde tutulur. Firestore veritabanı yoksa sunucu onu kendisi
oluşturmayı dener; oluşturamazsa verileri Firebase Realtime Database'de kalıcı olarak tutar (bkz. *Veri deposu*).

Arayüz (v5) bir mobil uygulama gibi çalışır: üstte uygulama çubuğu, mobilde alt sekme çubuğu,
masaüstünde yan menü, aşağı kaydırarak kapatılan alt sayfalar (giriş, kayıt, şifremi unuttum, kullanıcı adımı unuttum,
profil, bildirimler), kaydırarak kapatılan bildirim baloncukları ve ipuçları. Ses ve titreşim yalnızca oyuncu
sayfayla etkileşime geçtikten sonra çalışır (tarayıcı uyarısı oluşmaz). Sayfalarda çift dokunma/kıstırma ile
yakınlaştırma ve basılı tutarak metin seçme kapalıdır; yazı alanlarında ve kopyalanabilir kodlarda seçim çalışır.

- **Ana sayfa:** giriş yapan oyuncuya kişisel karşılama ve "bugün" şeridi (seviye, çark, haftalık sıra), canlı Crash önizlemesi, masalar, günlük çark, haftalık yarış, promosyon kodu, sıralama, **canlı akış** (büyük Crash çıkışları, masa galibiyetleri, seviye atlamaları; oyuncu profilinden kapatılabilir), profil, Sosyal Merkez, bildirimler, destek. Ana ekrana yüklenebilir (PWA) ve çevrimdışı sayfası vardır.
- **Oyunlar:** ONE BlackJack (canlı krupiyeli tek masa, oyuncu sınırı yok, dört yan bahis), Crash (en fazla 100x, yan yana iki bahis paneli), Satranç (saatli, tam kurallı, bot + PvP), Pişti (2 kişi ya da takımlı 4 kişi, 52 ya da 104 kart, 50–500 arası puan hedefi, bot + PvP).
  - **Giriş zorunlu:** hesaba girmeden oyuna geçilmez; giriş ekranı kendiliğinden açılır, girişten sonra seçilen oyun (ya da davet edilen oda) açılır.
  - **İntro:** her oyunun kendi açılış sahnesi vardır. Çubuk gerçek adımlara bağlıdır: dosyalar, ayarlar, hesap, soket, oyunun sunucudaki durumu, görseller.
  - **BlackJack akışı:** masa sunucuda kesintisiz döner: bahis → kapanış → dağıtım → (açık kart as ise sigorta) → karar adımları → krupiye → sonuç. Herkes aynı iki kartla başlar ve kararını kendi verir; her adımda tek kart çekilir ve o adımda kart isteyen herkese gelir. Masada kimse yokken eller durur.
  - **BlackJack'te bölme:** eller sırayla oynanır. Birinci el bitene kadar ikinci ele kart gelmez ve karar sorulmaz; her adımda masadaki öteki oyuncuların kararı beklenir.
  - **Krupiye:** önceden çizilmiş kısa sahnelerden oynar, kartlar sahnenin üstüne sunucudan gelen elle yerleşir. Masanın durumuna göre yaklaşık 440 sözden birini seçer ve aynı sözü art arda söylemez; söz uzunsa ona yeten sahne oynar.
  - **Satranç ve Pişti akışı:** İntro → Lobi (oda kur, açık odalar, kodla katıl) → Oda (kod, davet, koltuk ya da takım seçimi, oyuncu bekleme) → Oyun (tam ekran, yalnızca tahta ya da masa).
- **Yönetim paneli:** `/admin/` — 3 adımlı giriş, canlı metrik grafikleri (çevrimiçi, bahis hacmi, Crash kasa neti, bellek, olay döngüsü), komut paleti (`Ctrl/⌘ K`), klavye kısayolları (`?`), CSV dışa aktarma (kullanıcılar, hesap hareketleri, denetim kaydı), kullanıcılar, bakiye, seviye, yaptırımlar, Crash kontrol merkezi, canlı BlackJack masası (durdurma, bahis türüne göre istatistik, süre ve sınırlar), bot zorlukları, ödüller, çark, promosyon kodları, ana sayfa içeriği, renk teması, sohbet moderasyonu, destek, duyurular, bakım modu, denetim kaydı.

## Hızlı başlangıç (yerel)

Gereken: Node.js 22.

```bash
npm ci
npm run dev        # http://localhost:3000 — bellek içi veritabanı + geliştirme girişi
npm test           # 181 test: 11 veri deposu + 170 uçtan uca (canlı bağlantı, ekonomi, oyunlar, sosyal, admin); bölümler aynı anda koşar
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
| `FIREBASE_SERVICE_ACCOUNT` | evet | Firebase → Proje ayarları → Hizmet hesapları → *Yeni özel anahtar oluştur*. JSON dosyasının tamamı, tek satır. Eski adı `FIREBASE_KEY` de okunur. |
| `ADMIN_EMAILS` | evet* | Yönetici e-postaları (virgülle). E-posta doğrulanmış olmalı. |
| `ADMIN_UIDS` | hayır* | E-posta yerine/yanında Firebase UID listesi. *İkisinden en az biri gerekli. |
| `ADMIN_PASSWORD_HASH` | evet | Panel şifresinin scrypt özeti. |
| `ADMIN_PIN_HASH` | evet | 6 haneli PIN'in scrypt özeti. |
| `NODE_VERSION` | önerilir | `22` |
| `PUBLIC_SITE_URL` | evet | `https://playmatrix.com.tr` |
| `PUBLIC_API_URL` | önerilir | API'nin herkese açık adresi, ör. `https://zentrastoreproyonlendirme.onrender.com` |
| `ALLOWED_ORIGINS` | hayır | Ek CORS kökenleri (virgülle). Site, www ve API adresi zaten izinlidir. |
| `FIREBASE_DATABASE_URL` | önerilir | Realtime Database adresi (yedek veri deposu). Boşsa `playmatrixpro-b18b7` adresi kullanılır. |
| `TRUST_PROXY` | hayır | Render için `1` (varsayılan). |
| `LOG_LEVEL` | hayır | `info` (varsayılan), `warn`, `error`, `debug`. |
| `ADMIN_SESSION_HOURS` / `ADMIN_IDLE_MINUTES` | hayır | Yönetici oturumu süresi (8 sa) ve boşta kalma sınırı (60 dk). |
| `FIREBASE_PROJECT_ID`, `FIREBASE_WEB_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_STORAGE_BUCKET`, `FIREBASE_MESSAGING_SENDER_ID`, `FIREBASE_APP_ID`, `FIREBASE_MEASUREMENT_ID` | hayır | Boşsa koddaki `playmatrixpro-b18b7` proje ayarları kullanılır. |
| `FIRESTORE_DATABASE_ID` | hayır | Varsayılan `(default)`. Firestore'da adlandırılmış bir veritabanı kullanıyorsanız adını yazın. |

`PORT` ve `RENDER_EXTERNAL_URL` değerlerini Render kendisi verir; tanımlamayın. **Canlıda asla `DEV_AUTH` tanımlamayın.**
Hazır liste `.env.example` dosyasındadır (Render → Environment → *Add from .env*); boş gizli satırları yapıştırmayın,
aksi hâlde Render'daki mevcut değerin üzerine boş değer yazılır.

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

0. **Firestore veritabanı (önerilir, bir kez):** Firebase Console → *Build → Firestore Database → Create database*,
   **Standard / Native** mod, konum `eur3` ya da `europe-west1`, "production mode" kuralları.
   Zorunlu değildir; aşağıdaki *Veri deposu* bölümüne bakın.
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

## Veri deposu

Sunucu açılışta veri deposunu şu sırayla hazırlar; hiçbir adımda site "bakım" ekranında kalmaz:

1. **Firestore** erişilebilirse doğrudan onu kullanır.
2. Projede Firestore veritabanı yoksa (`5 NOT_FOUND`), hizmet hesabı yetkiliyse veritabanını **otomatik oluşturur**
   (Standard/Native, `eur3` → `europe-west1` → `europe-west3`) ve hazır olmasını bekler.
3. Oluşturulamazsa (ör. hizmet hesabının yetkisi yoksa) verileri **Firebase Realtime Database**'de kalıcı olarak tutar
   (`FIREBASE_DATABASE_URL`, kök `pmstore/`). Yazımlar toplu ve sıralı gönderilir; kapanışta bekleyenler boşaltılır,
   yeniden açılışta tüm veriler geri yüklenir.
4. Daha sonra Firestore oluşturulursa bir sonraki açılışta (deploy/yeniden başlatma) yedek depodaki tüm veriler
   **otomatik olarak Firestore'a taşınır**, bileşik dizinler kurulur ve yedek depo emekliye ayrılır.

Durum `/api/health` (`storage`) ve yönetim panelinde görünür. Bu akışın hiçbir adımı `error` logu üretmez;
yalnızca gerçekten müdahale gereken durumlarda (ör. hizmet hesabı geçersiz) hata yazılır.

## Oyun ve ekonomi kuralları (varsayılanlar)

| Konu | Değer |
|---|---|
| Kayıt ödülü | 1.000 MC |
| E-posta doğrulama ödülü | 2.500 MC |
| Haftalık aktiflik (en çok harcayan 3 kişi) | 1. 2.500, 2. 1.500, 3. 500 MC — Pazartesi 00:00 TSİ otomatik |
| Crash bahis | en az 10, en çok 5.000 MC — çarpan tavanı 100x (panelden 2x–100x arası) |
| BlackJack bahis | ana bahis 20 – 100.000 MC; 21+3 20 – 5.000, Kusursuz Çiftler 20 – 10.000, Eliniz Yandı Bonusu 20 – 2.000, Crazy 7 20 – 500 MC |
| BlackJack kuralları | 8 deste her elde yeniden karılır. Krupiye 16'ya kadar çeker, bütün 17'lerde kalır. BlackJack 3'e 2, sigorta 2'ye 1, kazanan öteki eller 1'e 1 öder. Batmadan altı kart kazanır. Krupiye yalnızca açık kartı as ise BlackJack'e bakar; açık kartı onluksa BlackJack'i herkes oynadıktan sonra açılır. Aynı değerdeki iki kart bir kez bölünür, bölünen ellerde ikiye katlanabilir, bölünen aslara birer kart gelir ve bölünmüş eldeki 21 BlackJack sayılmaz. Temel stratejiyle geri ödeme oranı %99,59'dur. |
| BlackJack yan bahisleri | 21+3: 100, 40, 30, 10, 5 · Kusursuz Çiftler: 25, 12, 6 · Eliniz Yandı Bonusu (krupiye 8+, 7, 6, 5, 4, 3 kartla batarsa): 250, 100, 50, 9, 2, 1 · Crazy 7: 2000, 500, 150, 25, 5 (hepsi 1'e). Oyuncunun BlackJack'inde Yandı Bonusu iade edilir. |
| Satranç / Pişti bahis | en az 500, en çok 5.000 MC |
| Pişti puan hedefi | Zorunludur: masayı kuran 50–500 arasında bir sayı yazar, katılan bu hedefi görüp onaylar. Kartlar bitince puanlar havuzda birikir ve yeni deste dağıtılır; hedefe ilk ulaşan ya da onu ilk geçen oyuncu (4 kişilik masada takım) kazanır. |
| Pişti masası | 2 kişi (52 ya da 104 kart) ya da 2'şer kişilik iki takım. Takımlar odada seçilir: boş yere geçilir ya da bir oyuncuya yer değiştirme isteği gönderilir. Takımlı masada kazanan iki oyuncunun her biri bahsinin iki katını alır; oda sahibi boş koltuklara bot ekleyebilir. Oyundan ayrılanın yerine bot geçer. 4 kişi ve 104 kart seçenekleri panelden kapatılabilir. |
| Seviye | Yalnızca oyunlarda harcanan MC ile ilerler (XP yok). 1. seviyede her 1.000 MC barı %25 ilerletir; her seviye %7 daha fazla harcama ister. |
| Bot zorluğu | Seviyeye göre: 1–9 Kolay, 10–24 Orta, 25–44 Zor, 45+ Usta (eşikler arasında kademeli güçlenir). Oyuncu daha zor botu seçip daha yüksek çarpanla oynayabilir. |

Bahis limitleri panelden daraltılabilir ama yukarıdaki mutlak sınırların dışına çıkarılamaz.
Tüm değerler (ödüller, çark dilimleri, Crash oranları, bot parametreleri, seviye eğrisi, sohbet kuralları) yönetim panelinden değiştirilebilir.

## Güvenlik özeti

- Katı CSP (satır içi betik/stil yok), Helmet, CORS izin listesi, istek boyutu ve hız sınırları.
- Kimlik: Firebase ID token (çerez yok). Yasaklı hesap ve "tüm oturumları kapat" sunucuda anında uygulanır.
- Bakiye ve bahisler yalnızca veritabanı işlemleriyle (transaction) değişir; her ödül/düzeltme deftere (ledger) yazılır, tekrar ödeme yapılamaz.
- Oyun sonuçları tamamen sunucuda hesaplanır; Pişti'de diğer oyuncuların eli ve destenin sırası istemciye hiç gönderilmez, botlar da göremez.
- Crash noktası tur bitene kadar, BlackJack'te krupiyenin kapalı kartı ve sıradaki kartlar açılana kadar hiçbir istemciye gönderilmez; yönetici paneli de kartları göremez ve değiştiremez. Rastgelelik `crypto` tabanlıdır.
- Sohbet: Türkçe küfür ve bağlantı filtresi, yavaş mod, susturma, engelleme, şikâyet.
- Yönetici paneli: 3 katmanlı giriş, kilitlenme, süreli/boşta düşen oturum, her işlemin denetim kaydı.

## Klasörler

```
server.js                 Express + Socket.io giriş noktası, statik dosyalar, kapanış/iade
server/config             ortam değişkenleri, Firebase başlatma, veri deposu seçimi (Firestore / RTDB yedeği)
server/lib                günlük, bellek içi Firestore, RTDB REST istemcisi, kalıcılık, Firestore Admin REST
server/middleware         kimlik, güvenlik başlıkları, hız sınırları
server/routes             public, auth, me, rewards, social, admin API'leri
server/services           ekonomi, kullanıcılar, seviyeler, ödüller, çark, promosyon, sosyal, destek, bildirim, yönetim
server/games              blackjack (kurallar + canlı masa), crash, chess (motor + yapay zekâ işçisi), pisti (motor + bot), ortak masa altyapısı
server/realtime           soket kimliği, odalar, canlı istatistik
shared                    istemci ve sunucunun ortak kullandığı katalog ve satranç motoru
assets                    CSS, JS modülleri, yazı tipleri, ikonlar, görseller (tamamı yerel)
assets/js/games           oyun istemcileri; dealer.js (krupiye sahneleri ve sesi), dealer-lines.js (söz tablosu, üretilmiş dosya), ortak parçalar: intro.js, shell.js, tables.js (lobi/oda/oyun), cards.js
assets/img/{games,tables,cards}  3B oyun görselleri, tahta/masa dokuları, iskambil resimleri
assets/media/blackjack    krupiyenin sahneleri (mp4 + webm) ve sözleri (lines.mp3: temel, lines-more.mp3: ötekiler)
games/{blackjack,crash,chess,pisti} oyun sayfaları
admin/                    yönetim paneli
legal/                    kullanım koşulları, gizlilik (KVKK), sorumlu oyun
firebase/                 güvenlik kuralları ve dizinler
scripts                   testler, sözdizimi denetimi, şifre özeti aracı
```

## Görsellerin ve sesin kaynağı

- 3B oyun görselleri (roket, satranç taşları, fişler, kupa, çark, ikonlar) ile tahta ve masa dokuları bu proje için üretilmiştir.
- BlackJack krupiyesi gerçek bir kişi değil, bilgisayarda hazırlanmış bir insandır: vücut modeli Microsoft'un MIT lisanslı *Rocketbox* arşivinden
  (<https://github.com/microsoft/microsoft-rocketbox>), sesi CC0 veriyle eğitilmiş açık kaynaklı *Piper* Türkçe sesinden üretilmiştir. Stüdyo, masa, giysi
  düzeni ve hareketler projeye özeldir. Lisans metni: `assets/media/blackjack/LICENSE.txt`.
- İskambil kâğıtlarındaki vale, kız ve papaz çizimleri Byron Knoll'un kamu malı *Vector Playing Cards* çalışmasından uyarlanmıştır
  (<https://github.com/notpeter/Vector-Playing-Cards>). Sayı kartları, kart arkası ve satrancın klasik taş çizimleri projeye özeldir.
