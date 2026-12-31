<p align="center">
  <a href="https://hordecode.com"><img src="assets/logo.svg" alt="Hordecode" width="96" height="96"></a>
</p>
<h1 align="center">Hordecode</h1>
<p align="center">Tek bir turda bitmeyen işler için yapay zeka kodlama ajanı.</p>
<p align="center">
  <a href="https://hordecode.com">Web sitesi</a> |
  <a href="https://hordecode.com/docs/">Belgeler</a> |
  <a href="CHANGELOG.md">Değişiklik günlüğü</a>
</p>
<p align="center">
  <a href="https://www.npmjs.com/package/hordecode"><img alt="npm" src="https://img.shields.io/npm/v/hordecode?style=flat-square" /></a>
  <a href="https://github.com/siliconstencil/hordecode/actions/workflows/fork-typecheck.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/siliconstencil/hordecode/fork-typecheck.yml?style=flat-square&branch=main" /></a>
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> |
  <a href="README.zh.md">简体中文</a> |
  <a href="README.zht.md">繁體中文</a> |
  <a href="README.ko.md">한국어</a> |
  <a href="README.de.md">Deutsch</a> |
  <a href="README.es.md">Español</a> |
  <a href="README.fr.md">Français</a> |
  <a href="README.it.md">Italiano</a> |
  <a href="README.da.md">Dansk</a> |
  <a href="README.ja.md">日本語</a> |
  <a href="README.pl.md">Polski</a> |
  <a href="README.ru.md">Русский</a> |
  <a href="README.bs.md">Bosanski</a> |
  <a href="README.ar.md">العربية</a> |
  <a href="README.no.md">Norsk</a> |
  <a href="README.br.md">Português (Brasil)</a> |
  <a href="README.th.md">ไทย</a> |
  <a href="README.tr.md">Türkçe</a> |
  <a href="README.uk.md">Українська</a> |
  <a href="README.bn.md">বাংলা</a> |
  <a href="README.gr.md">Ελληνικά</a> |
  <a href="README.vi.md">Tiếng Việt</a>
</p>
<p align="center">Bu bir çeviridir; referans İngilizce <a href="README.md">README</a> dosyasıdır.</p>

<p align="center"><img src="assets/screenshot.png" alt="Hordecode bir git push öncesinde soruyor"></p>

## Hordecode nedir?

Hordecode, yapay zeka kodlama ajanları için açık kaynaklı bir platformdur ve terminalinizde çalışır. Ne istediğinizi
sade bir dille söylersiniz. Projenizi okur, dosyaları değiştirir, komutları ve testleri çalıştırır ve size her adımı gösterir.

Hordecode, tek bir isteğin etrafındaki işler için tasarlanmıştır: günler süren işler, unutulmaması gereken kararlar,
yan yana çalışabilecek parçalar ve sizin onayınızı gerektiren işlemler. Bir dil modeli her oturuma sıfırdan başlar.
Hordecode, modelin etrafındaki parçadır: hatırlar, planlar, iş dağıtır, denetler ve size sorar.

Adı, nasıl çalıştığını söyler: birlikte çalışan bir ajan sürüsü ve hepsini takip eden bir supervisor.

| İhtiyacınız | Hordecode size şunu sunar |
| --- | --- |
| Günler süren işler | Kontrol noktaları, dolu bağlamdan sonra yeniden kurma, durma veya çökme sonrası kurtarma |
| Projenizi tanıyan bir ajan | Proje belleği, önceki tüm oturumlarda arama, `/dream` ve `/distill` |
| Aynı anda birçok şey | Alt ajanlar, kendi git worktree'sinde çalışan alt oturumlar, hepsinin canlı görünümü |
| Belirli bir standarda göre yapılan iş | Harness ve research pipeline'ları, workflow'lar, `/goal`, `/contract` |
| Yinelenen işler | Zamanlanmış işler ve döngüler |
| Kontrol | İzin soruları, proje güveni, verdiğiniz yanıtların kaydı |
| Öngörülebilir maliyetler | Harcama sınırları, canlı maliyet, sağlayıcı kullanım göstergeleri |
| Kendi araçlarınız | 200'den fazla sağlayıcı, yerel modeller, MCP sunucuları, eklentiler, skill'ler |

Hordecode'u birçok oturuma veya birçok ajana yayılan işler için ve aradaki küçük değişiklikler için kullanın.

## Kurulum

```bash
# macOS, Linux, Windows
npm install -g hordecode

# macOS, Linux
curl -fsSL https://hordecode.com/install | bash
```

Ardından proje klasörünüzü açın ve başlatın:

```bash
cd my-project
horde
```

İlk açılışta `/connect` yazın ve bir sağlayıcı seçin: bir API anahtarı, ChatGPT Plus/Pro, GitHub Copilot, bir OpenCode
planı veya yerel bir model. Katalogda 200'den fazla sağlayıcı bulunur. Hordecode ücretsizdir; yalnızca model sağlayıcınıza ödeme yaparsınız.

## Neler yapabilir

### Uzun süren işler

- **Kontrol noktaları.** Siz çalışırken Hordecode oturumun durumunu kaydeder: hedef, kararlar, kurallar, dosyalar ve sonraki adım.
- **Yeniden kurma.** Bağlam dolduğunda oturum kontrol noktasından devam eder. `/rebuild` bunu istediğiniz anda yapar.
- **Kurtarma.** Bir çökmeden sonra oturumu yeniden açın ve devam edin; `/recover` yarıda kalmış bir turu sürdürür. Bir
  yanıtın ortasında bağlantı koparsa, yanıt kaldığı yerden devam eder.
- **Hedefler ve sözleşmeler.** `/goal`, bir hakem model hedefe ulaşıldığını söyleyene kadar ajanın çalışmasını sağlar. `/contract`, işi
  yalnızca kontrol komutlarınız geçtiğinde kabul eder.
- **Dönüş özeti.** Bir aradan sonra geri döndüğünüzde kısa bir not işlerin durumunu anlatır.

Daha fazlası: [uzun iş sürekliliği](docs/FEATURE-REFERENCE.md#2-long-work-continuity).

### Bellek

- **Proje belleği.** "Bunu hatırla ..." dediğinizde daha sonraki bir oturum bunu bilir. En önemli kurallar ve kararlar
  oturum başladığında yüklenir.
- **Kelimeye ve anlama göre arama.** Kelime araması hemen çalışır. Anlama göre arama ve ikinci bir sıralama adımı kendi
  bilgisayarınızda çalışır; bunları istediğinizde açarsınız.
- **Tam geçmiş.** Ajan, önceki oturumların tam sözlerini, komutlarını ve sonuçlarını bulabilir.
- **Gelişen bellek.** `/dream` dağınık notları bir araya getirir. `/distill` tekrar ettiğiniz işleri skill'lere, ajanlara veya
  komutlara dönüştürür.

Bellek bilgisayarınızda düz Markdown dosyaları olarak saklanır. Bir kaydı silmek her zaman sizin onayınızı gerektirir.

Daha fazlası: [bellek ve hatırlama](docs/FEATURE-REFERENCE.md#1-memory-and-recall).

### Bir ajan sürüsü

- **Alt ajanlar.** Ana ajan araştırma, inceleme veya uygulama işlerini alt ajanlara verir ve çalışmaya devam eder. Varsayılan olarak aynı anda
  en fazla 8 tanesi çalışır ve bir alt ajanın kendi yardımcıları olabilir.
- **Her ajan için herhangi bir model.** Güçlü bir model planlama yaparken daha ucuz veya yerel bir model basit kısımları halledebilir.
- **Alt oturumlar.** Bağımsız görevler, isterseniz her biri kendi git worktree'sinde olmak üzere tam oturumlar olarak çalışır ve
  siz onayladığınızda birleştirilir.
- **Canlı görünüm.** Kenar çubuğu her ajanı, ne yaptığını ve ne kadar süredir çalıştığını gösterir. Oturumunu açmak için birine tıklayın.
- **Mesajlar.** Ajanlar ve oturumlar birbirine mesaj gönderir. Aynı bilgisayardaki Hordecode pencereleri de, siz açtığınızda,
  bunu yapabilir.
- **Ortak görev panosu.** Görevler kapatılana kadar tüm ajanlar için görünür kalır.
- **Advisor.** İkinci bir model riskli işleri gözden geçirip kısa notlar ekleyebilir. Bunu `/advisor` ile açarsınız.

Daha fazlası: [ajanlar ve görev dağıtımı](docs/FEATURE-REFERENCE.md#3-agents-and-delegation).

### Pipeline'lar ve otomasyon

- **Harness.** Dikkatli geliştirme için 16 skill içeren bir mod: beyin fırtınası, planlama, önce test, hata ayıklama, inceleme, doğrulama ve daha fazlası.
- **Research.** Sorudan yazılı bir karara uzanan dokuz adımlı bir mod. `/deep-research` arama yapmak için birkaç ajan gönderir
  ve tek bir rapor yazar.
- **Workflow'lar.** Birçok ajanı sabit bir sırada, paralel veya art arda çalıştıran betikler. Dört tanesi hazır gelir ve
  kendinizinkini de yazabilirsiniz. Yarıda kalmış bir workflow sürdürülebilir.
- **Zamanlanmış işler.** "Her hafta içi saat 9'da derlemeyi kontrol et." İşler Hordecode açıkken çalışır ve kaçırılan tek bir çalıştırma
  sonradan telafi edilir. İçlerindeki kabuk komutları sizin onayınızı gerektirir.
- **Skill'ler.** Örneğin PDF dosyaları ve bilimsel makaleler için 23 skill dahildir. Tek bir Markdown dosyasıyla kendinizinkini ekleyin.

Daha fazlası: [pipeline'lar ve otomasyon](docs/FEATURE-REFERENCE.md#4-pipelines-and-automation), [skill'ler](docs/FEATURE-REFERENCE.md#5-skills).

### Kontrol ve güvenlik

- **Riskli eylemlerden önce sorular.** Silme, sisteminizi değiştirme ve `git push` veya
  `npm publish` gibi komutlarla yayınlama işlemleri, otomatik modda bile her seferinde sorulur.
- **Üç seviye.** `careful` her değişiklikten önce sorar, `normal` kurallarınızı izler, `auto` kendi başına çalışır ve yine de
  yukarıdaki eylemler için sorar.
- **Proje güveni.** Tanımadığınız bir proje kendi kodunu çalıştıramaz, kurallarınızı gevşetemez veya anahtarlarınızı başka bir
  adrese gönderemez.
- **Kayıt.** `/approvals` neyin sorulduğunu ve ne yanıt verdiğinizi gösterir ve bir izni geri alır.
- **Güvenli düzenlemeler.** Ajan bir dosyayı değiştirmeden önce onu okumak zorundadır ve dosyanın başkası tarafından değiştirildiğini fark eder.
- **Gerektiğinde daha fazlası.** Linux için deneysel bir kabuk sandbox'ı ve sonradan değiştirilirse belli olan bir izin günlüğü
  açılabilir.

Daha fazlası: [advisor ve korumalar](docs/FEATURE-REFERENCE.md#8-guardrails-and-safety), [izinler, güven ve onaylar](docs/FEATURE-REFERENCE.md#85-permissions-trust-and-approvals).

### Maliyet

- **Canlı maliyet.** Kenar çubuğu maliyeti, token'ları ve bağlamı, tüm alt ajanlar dahil olacak şekilde gösterir.
- **Harcama sınırları.** Tüm alt ajanlarıyla birlikte bir oturum için veya bir gün için sınır belirleyin. Sınıra gelindiğinde açık bir oturum size sorar
  ve arka plandaki işler durur.
- **Kullanım göstergeleri.** Bunu bildiren aboneliklerde, kotanızın ne kadarının kaldığını ve ne zaman sıfırlanacağını görürsünüz.

Daha fazlası: [bütçe ve kullanım](docs/FEATURE-REFERENCE.md#6-budget-usage-and-notices).

### Verileriniz

- **Her şey yerel.** Oturumlar ve bellek, bilgisayarınızdaki bir veritabanında ve dosyalarda kalır.
- **Düzenli tutulur.** Eski oturumlar, doğrulanmış yedeklerle birlikte sıkıştırılmış aylık arşivlere taşınır ve ihtiyaç duyduğunuzda
  yeniden açılır. Kaç gün sonra taşınacaklarını `db.cold_after_days` ile ayarlayın.
- **Oturumlarınızı getirin.** Daha önceki Claude Code, Codex ve opencode oturumlarını `horde session import-claude`,
  `import-codex` ve `import-opencode` ile içe aktarın.

Daha fazlası: [depolama ve arşivler](docs/FEATURE-REFERENCE.md#10-storage-and-operations).

## İlk adımlar

Bunları normal mesajlar olarak yazın:

| Bunu söyleyin | Ne olur |
| --- | --- |
| "Bu projeyi bana açıkla." | Kodu okur ve yanıt verir. |
| "Bu projenin Bun kullandığını hatırla." | Daha sonraki bir oturum bunu bilir. |
| "Açık değişiklikleri arka planda gözden geçir." | Bir alt ajan kendi oturumunda çalışır ve geri bildirir. |
| "Her hafta içi saat 9'da derlemeyi kontrol et." | Zamanlanmış bir iş oluşturulur; Hordecode açıkken çalışır. |

Komutlar `/` ile başlar. Hepsini kısa bir açıklamayla görmek için `/` yazın. Önce bilmeniz gerekenler:

| Amaç | Komutlar |
| --- | --- |
| Uzun süren işler | `/goal`, `/contract`, `/rebuild`, `/recover` |
| Ajanlar ve arka plan işleri | `/btw`, `/workflows`, `/loops`, `/peers`, `/advisor` |
| Araştırma ve inceleme | `/deep-research`, `/review`, `/diff` |
| Bellek | `/dream`, `/distill` |
| Kontrol | `/approvals`, `/usage`, `/undo`, `/connect`, `/models` |

Her birinin ne yaptığı: [Rehber](docs/GUIDE.md#commands).

## Modlar

Geçiş yapmak için `Tab` tuşuna basın.

- **build**: varsayılan mod, doğrudan değişiklikler içindir.
- **plan**: kodunuzu değiştirmeden inceler ve planlar.
- **harness**: sabit adımlarla geliştirme: planla, önce test et, uygula, incele, doğrula.
- **research**: kaynak, kanıt ve karar gerektiren sorular.

İki deneysel mod, yapılandırmada siz açana kadar kapalıdır; bkz. [özellik referansı](docs/FEATURE-REFERENCE.md#31-modes-tab-switches):

- **max**: her adım için birkaç aday yanıt üretilir, bir hakem birini seçer ve yalnızca o çalıştırılır. Daha fazla
  model çağrısı kullandığı için maliyeti daha yüksektir.
- **orchestrator**: tüm işi alt oturumlara verir ve onları, birden fazla proje arasında bile, koordine eder.

## Güvenlik ve gizlilik

- Hordecode dosyaları silmeden, bir şeyi yayınlamadan veya sisteminizi değiştirmeden önce sorar ve güvenmediğiniz bir proje kuralları gevşetemez.
- Oturumlar ve bellek bilgisayarınızda saklanır. Bir modelin yanıt vermek için ihtiyaç duyduğu şeyler, seçtiğiniz sağlayıcıya gönderilir.
- Ürün telemetrisi yoktur. [Her ağ bağlantısı](docs/NETWORK.md) listelenmiştir ve nasıl kapatılacağı belirtilmiştir.
- İzin soruları bir sandbox değildir. Tam yalıtım için bir konteyner veya sanal makine kullanın; bkz.
  [SECURITY.md](SECURITY.md).

> [!WARNING]
> Hordecode aktif geliştirme aşamasındadır (0.1.x). Yükseltmeden önce veri klasörünüzü yedekleyin; `horde debug paths` konumunu gösterir (`data`).

## Daha fazla bilgi

- [Belgeler](https://hordecode.com/docs/)
- [Rehber](docs/GUIDE.md): her şeyin nasıl çalıştığı, kullanım senaryoları, tüm araçlar, ölçümlerimiz
- [Yapılandırma](docs/CONFIGURATION.md) ve [özellik referansı](docs/FEATURE-REFERENCE.md)
- [Sorun giderme](https://hordecode.com/docs/troubleshooting/)
- [Bilinen sınırlamalar](CHANGELOG.md#known-limitations) ve [güvenlik politikası](SECURITY.md)
- [Katkıda bulunma](CONTRIBUTING.md) ve [yol haritası](ROADMAP.md)

## Köken ve lisans

Hordecode, [Silicon Stencil](https://siliconstencil.com) tarafından [MIT lisansı](LICENSE) altında geliştirilmekte ve sürdürülmektedir.
[opencode](https://github.com/anomalyco/opencode) projesinden doğmuştur; supervisor ve harness bileşenleri
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code) tasarımlarına dayanır. Bugün bağımsız olarak geliştirilmektedir ve
her iki projeyle de bağlantılı değildir ya da onlar tarafından onaylanmamıştır. Mevcut opencode yapılandırma dosyaları, eklentiler ve MCP sunucuları çalışmaya devam eder.

MiMo Code, MIT lisansı altında Xiaomi'nin [Use Restrictions](USE_RESTRICTIONS.md) belgesiyle birlikte yayımlanmıştır; bu kısıtlamalar
MiMo Code ve türevleri için geçerlidir ve söz konusu dosya değiştirilmeden eklenmiştir.

<!-- translated from README.md 6b581d71e468 -->
