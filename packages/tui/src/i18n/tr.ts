import { dict as en } from "./en"

type Keys = keyof typeof en

export const dict = {
  // Language names
  "language.en": "English",
  "language.zh": "简体中文",
  "language.zht": "繁體中文",
  "language.ko": "한국어",
  "language.de": "Deutsch",
  "language.es": "Español",
  "language.fr": "Français",
  "language.da": "Dansk",
  "language.ja": "日本語",
  "language.pl": "Polski",
  "language.ru": "Русский",
  "language.ar": "العربية",
  "language.no": "Norsk",
  "language.br": "Português (Brasil)",
  "language.bs": "Bosanski",
  "language.th": "ไทย",
  "language.tr": "Türkçe",

  // Prompt placeholders
  "tui.home.agreement.prefix": "Hordecode'yi kullanarak su kosullari kabul ediyorsunuz: ",
  "tui.home.agreement.terms": "Hizmet Kosullari",
  "tui.home.agreement.separator": " ve ",
  "tui.home.agreement.privacy": "Gizlilik Politikasi",
  "tui.home.agreement.suffix": "",

  // Prompt bottom hints (trigger characters)

  // Tips

  // Command palette UI
  "tui.command.palette.title": "Komutlar",
  "tui.command.palette.suggested": "Onerilen",

  // Command categories
  "tui.command.category.session": "Oturum",
  "tui.command.category.agent": "Ajan",
  "tui.command.category.provider": "Saglayici",
  "tui.command.category.system": "Sistem",
  "tui.command.category.prompt": "Istek",
  "tui.command.category.internal": "Dahili",
  "tui.command.category.external": "Harici",

  // Built-in slash command descriptions

  // Language switching
  "tui.command.language.switch.title": "Dil degistir",
  "tui.command.language.switch.description": "Goruntuleme dilini degistir",

  // App-level commands
  "tui.command.session.list.title": "Oturum degistir",
  "tui.command.session.new.title": "Yeni oturum",
  "tui.command.workflow.list.title": "Is akislari",
  "tui.command.model.list.title": "Model degistir",
  "tui.command.model.cycle_recent.title": "Model dongusu",
  "tui.command.model.cycle_recent_reverse.title": "Model dongusu tersi",
  "tui.command.model.cycle_favorite.title": "Favori dongusu",
  "tui.command.model.cycle_favorite_reverse.title": "Favori dongusu tersi",
  "tui.command.agent.list.title": "Ajan degistir",
  "tui.command.mcp.list.title": "MCP'leri ac/kapat",
  "tui.command.agent.cycle.title": "Ajan dongusu",
  "tui.command.variant.cycle.title": "Varyant dongusu",
  "tui.command.variant.list.title": "Model varyantini degistir",
  "tui.command.agent.cycle.reverse.title": "Ajan dongusu tersi",
  "tui.command.provider.connect.title": "Saglayici bagla",
  "tui.command.console.org.switch.title": "Organizasyon degistir",
  "tui.command.opencode.status.title": "Durumu goruntule",
  "tui.command.worktree.list.title": "Calisma agaclari",
  "tui.command.theme.switch.title": "Temayi degistir",
  "tui.dialog.image.title": "Arka plan resimleri",
  "tui.dialog.image.import.option": "Yeni resim sec…",
  "tui.dialog.image.import.title": "Arka plan resmini iceri aktar",
  "tui.dialog.image.import.placeholder": "/dosya/yolu/resim.png veya .jpg",
  "tui.dialog.image.import.invalid": "Yalnizca .png, .jpg ve .jpeg dosyalari desteklenir",
  "tui.dialog.image.import.not_found": "Dosya bulunamadi",
  "tui.dialog.image.import.success": "Arka plan resmi iceri aktarildi",
  "tui.dialog.image.none": "Hicbiri (yildizli arka plan kullan)",
  "tui.command.help.show.title": "Yardim",
  "tui.dialog.help.close_hint": "esc/enter",
  "tui.dialog.help.command_list": "Herhangi bir baglamda mevcut tum eylemleri ve komutlari gormek icin {{keybind}} tuslayin.",
  "tui.dialog.help.ok": "tamam",
  "tui.dialog.close_hint": "esc",
  "tui.dialog.ok": "tamam",
  "tui.dialog.confirm.cancel": "Iptal",
  "tui.dialog.agreement.title": "Kosullar ve Gizlilik",
  "tui.dialog.agreement.message": "Devam etmek icin gozden gecirin ve kabul edin.",
  "tui.dialog.agreement.confirm": "Kabul Et ve Devam Et",
  "tui.dialog.export.title": "Disa Aktarma Secenekleri",
  "tui.dialog.export.filename": "Dosya adi:",
  "tui.dialog.export.filename_placeholder": "Dosya adini girin",
  "tui.dialog.export.include_thinking": "Dusunmeyi dahil et",
  "tui.dialog.export.include_tool_details": "Arac detaylarini dahil et",
  "tui.dialog.export.include_assistant_metadata": "Asistan meta verilerini dahil et",
  "tui.dialog.export.open_without_saving": "Kaydetmeden ac",
  "tui.dialog.export.hint.toggle_prefix": "Tusla",
  "tui.dialog.export.hint.toggle_action": "acmak/kapatmak icin",
  "tui.dialog.export.hint.confirm_action": "onaylamak icin",
  "tui.dialog.export.hint.options_action": "secenekler icin",
  "tui.toast.unknown_error": "Bilinmeyen bir hata olustu",
  "tui.command.docs.open.title": "Dokumanlari ac",
  "tui.command.app.exit.title": "Uygulamadan cik",
  "tui.command.app.debug.title": "Hata ayiklama panelini ac/kapat",
  "tui.command.app.console.title": "Konsolu ac/kapat",
  "tui.command.app.heap_snapshot.title": "Yigin goruntusu yaz",
  "tui.command.terminal.suspend.title": "Terminali askiya al",

  // Session-level commands
  "tui.command.session.rename.title": "Oturumu yeniden adlandir",
  "tui.command.session.timeline.title": "Mesaja git",
  "tui.command.session.fork.title": "Oturumu dallandir",
  "tui.command.session.compact.title": "Oturumu sikistir",
  "tui.command.session.undo.title": "Onceki mesaji geri al",
  "tui.command.session.redo.title": "Yinele",
  "tui.command.session.first.title": "Ilk mesaj",
  "tui.command.session.last.title": "Son mesaj",
  "tui.command.messages.copy.title": "Son asistan mesajini kopyala",
  "tui.command.session.copy.title": "Oturum transkriptini kopyala",
  "tui.command.session.export.title": "Oturum transkriptini disa aktar",
  "tui.command.session.parent.title": "Ebeveyn oturuma git",

  // Prompt commands
  "tui.command.prompt.clear.title": "Istemi temizle",
  "tui.command.prompt.submit.title": "Istemi gonder",
  "tui.command.prompt.paste.title": "Yapistir",
  "tui.command.session.interrupt.title": "Oturumu kesintiye ugrat",
  "tui.command.prompt.editor.title": "Editoru ac",
  "tui.command.prompt.skills.title": "Beceriler",
  "tui.command.prompt.stash.title": "Istemi sakla",
  "tui.command.prompt.stash.pop.title": "Saklanani cikar",
  "tui.command.prompt.stash.list.title": "Saklanan listesi",

  // Tips toggle / Plugins
  "tui.command.plugins.list.title": "Eklentiler",
  "tui.command.plugins.install.title": "Eklenti yukle",

  // Question i18n -- plan_enter

  // Question i18n -- plan_exit

  // Session badges

  // Workspace trust

  // Advisor dialog
  "tui.advisor.title": "Advisor",
  "tui.advisor.model_title": "Advisor modeli",
  "tui.advisor.sensitivity_title": "Advisor hassasiyeti",
  "tui.advisor.enabled.on": "Advisor: Acik",
  "tui.advisor.enabled.off": "Advisor: Kapali",
  "tui.advisor.model": "Model: {{value}}",
  "tui.advisor.model_not_set": "Model: secilmedi",
  "tui.advisor.sensitivity": "Hassasiyet: {{value}}",
  "tui.advisor.sensitivity.low.title": "Dusuk",
  "tui.advisor.sensitivity.low.description": "Sessiz: sadece belirgin sorunlar (12 dosya, 4 hata, %85 baglam)",
  "tui.advisor.sensitivity.default.title": "Varsayilan",
  "tui.advisor.sensitivity.default.description": "Dengeli (8 dosya, 3 hata, %70 baglam)",
  "tui.advisor.sensitivity.high.title": "Yuksek",
  "tui.advisor.sensitivity.high.description": "Dikkatli (5 dosya, 2 hata, %60 baglam)",
  "tui.advisor.notes.important": "Notlar: sadece onemliler",
  "tui.advisor.notes.all": "Notlar: hepsi",
  "tui.advisor.notes.blockers": "Notlar: sadece engelleyiciler",
  "tui.advisor.chain": "Zincir: {{value}}",
  "tui.advisor.session_model": "oturum modeli",
  "tui.advisor.skipped": "Bu oturumda atlandi: {{model}} ({{reason}})",
  "tui.advisor.fallback": "Yedek model: {{value}}",
  "tui.advisor.fallback_not_set": "Yedek model: secilmedi (oturum modeli bakar)",
  "tui.advisor.fallback_title": "Advisor yedek modeli",
  "tui.advisor.updated": "Advisor guncellendi.",
  "tui.advisor.switched.on": "Advisor, Hordecode kapanana kadar acik. Hep acik kalsin istersen hordecode.json icinde experimental.advisor.enabled degerini true yap.",
  "tui.advisor.switched.off": "Advisor, Hordecode kapanana kadar kapali. Hep kapali kalsin istersen hordecode.json icinde experimental.advisor.enabled degerini false yap.",
  "tui.mcp.switched.on": "{{name}}, Hordecode kapanana kadar acik. Hep acik kalsin istersen hordecode.json icinde mcp.{{name}}.enabled degerini true yap.",
  "tui.mcp.switched.off": "{{name}}, Hordecode kapanana kadar kapali. Hep kapali kalsin istersen hordecode.json icinde mcp.{{name}}.enabled degerini false yap.",
  "tui.advisor.no_provider": "Bagli saglayici yok. Once /connect ile bir saglayici baglayin.",

  // Step limit dialog
  "tui.step_limit.title": "Adim limiti",
  "tui.step_limit.saved": "Adim limiti {{value}} olarak ayarlandi.",
  "tui.step_limit.saved_none": "Adim limiti kaldirildi; limit yok.",
  "tui.step_limit.option.none": "Limit yok",
  "tui.step_limit.invalid": "1 ile 1000 arasinda bir tam sayi girin.",
  "tui.step_limit.custom_title": "Ozel adim limiti",
  "tui.step_limit.option.custom": "Ozel",
  "tui.step_limit.option.custom_description": "Genel adim limitini girin (1-1000); kendi butcesiyle baslatilan bir ajana uygulanmaz",
} satisfies Partial<Record<Keys, string>>
