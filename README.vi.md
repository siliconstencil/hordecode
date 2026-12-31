<p align="center">
  <a href="https://hordecode.com"><img src="assets/logo.svg" alt="Hordecode" width="96" height="96"></a>
</p>
<h1 align="center">Hordecode</h1>
<p align="center">Tác nhân lập trình AI cho những công việc không thể gói gọn trong một lượt.</p>
<p align="center">
  <a href="https://hordecode.com">Trang web</a> |
  <a href="https://hordecode.com/docs/">Tài liệu</a> |
  <a href="CHANGELOG.md">Nhật ký thay đổi</a>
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
Đây là bản dịch; bản [README](README.md) tiếng Anh là bản tham chiếu.

<p align="center"><img src="assets/screenshot.png" alt="Hordecode hỏi trước khi git push"></p>

## Hordecode là gì?

Hordecode là một nền tảng mã nguồn mở cho các tác nhân lập trình AI và chạy ngay trong terminal của bạn. Bạn nói bằng lời bình thường những gì bạn muốn. Nó đọc dự án của bạn, thay đổi tệp, chạy lệnh và kiểm thử, đồng thời cho bạn thấy từng bước.

Hordecode được tạo ra cho những công việc vượt ra ngoài một yêu cầu đơn lẻ: công việc kéo dài nhiều ngày, những quyết định không được quên, những phần có thể chạy song song, và những hành động cần sự đồng ý của bạn. Một mô hình ngôn ngữ bắt đầu mỗi phiên từ con số không. Hordecode là lớp bao quanh mô hình để ghi nhớ, lập kế hoạch, phân công, kiểm tra và hỏi.

Tên gọi nói lên cách nó hoạt động: một nhóm đông các tác nhân làm việc cùng nhau, với một supervisor theo dõi tất cả.

| Bạn cần | Hordecode mang lại |
| --- | --- |
| Công việc kéo dài nhiều ngày | Điểm kiểm tra, khôi phục sau khi ngữ cảnh đầy, tiếp tục sau khi dừng hoặc gặp sự cố |
| Một tác nhân hiểu dự án của bạn | Bộ nhớ dự án, tìm kiếm trong tất cả các phiên trước, `/dream` và `/distill` |
| Nhiều việc cùng lúc | Tác nhân phụ, phiên con trong git worktree riêng, cái nhìn trực tiếp về tất cả |
| Công việc đạt chuẩn | Pipeline harness và research, workflows, `/goal`, `/contract` |
| Công việc lặp lại | Công việc theo lịch và vòng lặp |
| Kiểm soát | Câu hỏi xin quyền, mức tin cậy của dự án, bản ghi các câu trả lời của bạn |
| Chi phí rõ ràng | Giới hạn chi tiêu, chi phí theo thời gian thực, đồng hồ mức dùng của nhà cung cấp |
| Công cụ của riêng bạn | Hơn 200 nhà cung cấp, mô hình cục bộ, máy chủ MCP, plugin, kỹ năng |

Hãy dùng nó cho công việc trải dài qua nhiều phiên hoặc nhiều tác nhân, và cả cho những thay đổi nhỏ ở giữa.

## Cài đặt

```bash
# macOS, Linux, Windows
npm install -g hordecode

# macOS, Linux
curl -fsSL https://hordecode.com/install | bash
```

Sau đó mở thư mục dự án của bạn và khởi động:

```bash
cd my-project
horde
```

Ở lần chạy đầu tiên, hãy nhập `/connect` và chọn một nhà cung cấp: khóa API, ChatGPT Plus/Pro, GitHub Copilot, gói OpenCode hoặc một mô hình cục bộ. Danh mục có hơn 200 nhà cung cấp. Hordecode miễn phí; bạn chỉ trả tiền cho nhà cung cấp mô hình của mình.

## Nó có thể làm gì

### Công việc dài hạn

- **Điểm kiểm tra.** Trong khi bạn làm việc, Hordecode lưu trạng thái phiên: mục tiêu, quyết định, quy tắc, tệp và bước tiếp theo.
- **Khôi phục.** Khi ngữ cảnh đầy, phiên tiếp tục từ điểm kiểm tra. `/rebuild` thực hiện việc đó khi bạn muốn.
- **Phục hồi.** Sau sự cố, hãy mở lại phiên và tiếp tục; `/recover` tiếp tục một lượt bị gián đoạn. Khi kết nối bị rớt giữa chừng trong lúc trả lời, câu trả lời sẽ tiếp tục từ nơi đã dừng.
- **Mục tiêu và hợp đồng.** `/goal` cho phép tác nhân làm việc cho đến khi một mô hình giám khảo cho rằng mục tiêu đã đạt. `/contract` chỉ chấp nhận kết quả khi các lệnh kiểm tra của bạn vượt qua.
- **Tóm tắt khi quay lại.** Quay lại sau một khoảng nghỉ và một ghi chú ngắn sẽ cho bạn biết mọi thứ đang ở đâu.

Xem thêm: [tính liên tục cho công việc dài hạn](docs/FEATURE-REFERENCE.md#2-long-work-continuity).

### Bộ nhớ

- **Bộ nhớ dự án.** Nói "hãy nhớ rằng ..." và một phiên sau sẽ biết điều đó. Những quy tắc và quyết định quan trọng nhất được nạp khi phiên bắt đầu.
- **Tìm theo từ và theo nghĩa.** Tìm theo từ hoạt động ngay. Tìm theo nghĩa và bước xếp hạng thứ hai chạy trên máy của bạn; bạn bật chúng khi muốn.
- **Lịch sử đầy đủ.** Tác nhân có thể tìm đúng các từ ngữ, lệnh và kết quả từ các phiên trước.
- **Bộ nhớ ngày càng tốt hơn.** `/dream` tập hợp các ghi chú rời rạc. `/distill` biến công việc bạn lặp lại thành kỹ năng, tác nhân hoặc lệnh.

Bộ nhớ được lưu dưới dạng các tệp Markdown thuần trên máy tính của bạn. Việc xóa một mục luôn cần sự đồng ý của bạn.

Xem thêm: [bộ nhớ và truy hồi](docs/FEATURE-REFERENCE.md#1-memory-and-recall).

### Một nhóm tác nhân

- **Tác nhân phụ.** Tác nhân chính giao việc nghiên cứu, rà soát hoặc triển khai cho các tác nhân phụ và tiếp tục làm việc. Mặc định có tối đa 8 tác nhân chạy cùng lúc, và một tác nhân phụ có thể có trợ lý của riêng nó.
- **Bất kỳ mô hình nào cho bất kỳ tác nhân nào.** Một mô hình mạnh có thể lập kế hoạch trong khi một mô hình rẻ hơn hoặc cục bộ xử lý các phần đơn giản.
- **Phiên con.** Các nhiệm vụ độc lập chạy như những phiên đầy đủ, mỗi phiên trong git worktree riêng nếu bạn muốn, và được gộp lại khi bạn đồng ý.
- **Theo dõi trực tiếp.** Thanh bên hiển thị từng tác nhân, việc nó đang làm và thời gian đã chạy. Nhấp vào một mục để mở phiên của nó.
- **Tin nhắn.** Các tác nhân và phiên có thể gửi tin nhắn cho nhau. Các cửa sổ Hordecode trên cùng một máy cũng có thể làm vậy khi bạn bật tính năng này.
- **Bảng nhiệm vụ chung.** Nhiệm vụ vẫn hiển thị với tất cả các tác nhân cho đến khi được đóng.

- **Advisor.** Một mô hình thứ hai có thể theo dõi công việc rủi ro và thêm các ghi chú ngắn. Bạn bật nó bằng `/advisor`.

Xem thêm: [tác nhân và phân công](docs/FEATURE-REFERENCE.md#3-agents-and-delegation).

### Pipeline và tự động hóa

- **Harness.** Một chế độ với 16 kỹ năng để xây dựng cẩn thận: brainstorm, lập kế hoạch, kiểm thử trước, gỡ lỗi, rà soát, xác minh và hơn thế nữa.
- **Research.** Một chế độ với chín bước, từ câu hỏi đến quyết định bằng văn bản. `/deep-research` gửi nhiều tác nhân đi tìm kiếm và viết một báo cáo duy nhất.
- **Workflows.** Các kịch bản chạy nhiều tác nhân theo thứ tự cố định, song song hoặc lần lượt. Có bốn workflow tích hợp sẵn và bạn có thể tự viết thêm. Một workflow bị gián đoạn có thể được tiếp tục.
- **Công việc theo lịch.** "Kiểm tra bản build mỗi ngày làm việc lúc 9 giờ." Công việc chạy khi Hordecode đang mở, và một lần bị bỏ lỡ sẽ được bù lại sau. Các lệnh shell trong đó cần sự chấp thuận của bạn.
- **Kỹ năng.** Có sẵn 23 kỹ năng, ví dụ cho tệp PDF và bài báo khoa học. Thêm kỹ năng của riêng bạn bằng một tệp Markdown.

Xem thêm: [pipeline và tự động hóa](docs/FEATURE-REFERENCE.md#4-pipelines-and-automation), [kỹ năng](docs/FEATURE-REFERENCE.md#5-skills).

### Kiểm soát và an toàn

- **Hỏi trước các hành động rủi ro.** Xóa, thay đổi hệ thống và xuất bản bằng các lệnh như `git push` hoặc `npm publish` đều được hỏi mỗi lần, kể cả ở chế độ tự động.
- **Ba mức độ.** `careful` hỏi trước mọi thay đổi, `normal` tuân theo quy tắc của bạn, `auto` tự làm việc nhưng vẫn hỏi với các hành động ở trên.
- **Tin cậy dự án.** Một dự án bạn chưa tin cậy không thể chạy mã của chính nó, nới lỏng quy tắc của bạn hoặc gửi khóa của bạn đến một địa chỉ khác.
- **Bản ghi.** `/approvals` cho thấy điều gì đã được hỏi và bạn đã trả lời ra sao, đồng thời có thể thu hồi một quyền.
- **Chỉnh sửa an toàn.** Tác nhân phải đọc một tệp trước khi thay đổi nó và sẽ biết khi tệp bị người khác sửa.
- **Thêm khi bạn cần.** Có thể bật sandbox shell thử nghiệm cho Linux và nhật ký quyền chống bị sửa đổi.

Xem thêm: [advisor và các lớp bảo vệ](docs/FEATURE-REFERENCE.md#8-guardrails-and-safety), [quyền, tin cậy và phê duyệt](docs/FEATURE-REFERENCE.md#85-permissions-trust-and-approvals).

### Chi phí

- **Chi phí theo thời gian thực.** Thanh bên hiển thị chi phí, token và ngữ cảnh, bao gồm tất cả các tác nhân phụ.
- **Giới hạn chi tiêu.** Đặt giới hạn cho một phiên cùng tất cả tác nhân phụ của nó, hoặc cho một ngày. Khi đạt giới hạn, phiên đang mở sẽ hỏi bạn và công việc nền sẽ dừng.
- **Đồng hồ mức dùng.** Với các gói đăng ký có hỗ trợ, bạn thấy còn bao nhiêu hạn mức và khi nào được đặt lại.

Xem thêm: [ngân sách và mức dùng](docs/FEATURE-REFERENCE.md#6-budget-usage-and-notices).

### Dữ liệu của bạn

- **Mọi thứ ở cục bộ.** Phiên và bộ nhớ được lưu trong cơ sở dữ liệu và trong các tệp trên máy tính của bạn.
- **Được sắp xếp gọn gàng.** Các phiên cũ được chuyển vào kho lưu trữ nén theo tháng, có bản sao lưu đã kiểm tra, và sẽ mở lại khi bạn cần. Đặt số ngày bằng `db.cold_after_days`.
- **Mang theo các phiên của bạn.** Nhập các phiên Claude Code, Codex và opencode trước đây bằng `horde session import-claude`, `import-codex` và `import-opencode`.

Xem thêm: [lưu trữ và kho lưu trữ](docs/FEATURE-REFERENCE.md#10-storage-and-operations).

## Bước đầu tiên

Hãy nhập những nội dung sau như tin nhắn bình thường:

| Nói như thế này | Điều sẽ xảy ra |
| --- | --- |
| "Giải thích dự án này cho tôi." | Nó đọc mã và trả lời. |
| "Hãy nhớ rằng dự án này dùng Bun." | Một phiên sau sẽ biết điều đó. |
| "Rà soát các thay đổi đang mở ở nền." | Một tác nhân phụ làm việc trong phiên riêng của nó và báo lại. |
| "Kiểm tra bản build mỗi ngày làm việc lúc 9 giờ." | Một công việc theo lịch sẽ được tạo; nó chạy khi Hordecode đang mở. |

Các lệnh bắt đầu bằng `/`. Nhập `/` để xem tất cả cùng mô tả ngắn. Những lệnh nên biết trước:

| Mục đích | Lệnh |
| --- | --- |
| Công việc dài hạn | `/goal`, `/contract`, `/rebuild`, `/recover` |
| Tác nhân và công việc nền | `/btw`, `/workflows`, `/loops`, `/peers`, `/advisor` |
| Nghiên cứu và rà soát | `/deep-research`, `/review`, `/diff` |
| Bộ nhớ | `/dream`, `/distill` |
| Kiểm soát | `/approvals`, `/usage`, `/undo`, `/connect`, `/models` |

Mỗi lệnh làm gì: [Hướng dẫn](docs/GUIDE.md#commands).

## Chế độ

Nhấn `Tab` để chuyển đổi.

- **build**: mặc định, dùng cho thay đổi trực tiếp.
- **plan**: xem và lập kế hoạch mà không thay đổi mã của bạn.
- **harness**: công việc xây dựng theo các bước cố định: kế hoạch, kiểm thử trước, triển khai, rà soát, xác minh.
- **research**: những câu hỏi cần nguồn, bằng chứng và quyết định.

Hai chế độ thử nghiệm đang tắt cho đến khi bạn bật chúng trong cấu hình; xem [tham chiếu tính năng](docs/FEATURE-REFERENCE.md#31-modes-tab-switches):

- **max**: tạo nhiều phương án trả lời cho mỗi bước, một giám khảo chọn một phương án và chỉ phương án đó được chạy. Nó dùng nhiều lượt gọi mô hình hơn, nên chi phí cao hơn.
- **orchestrator**: giao toàn bộ công việc cho các phiên con và điều phối chúng, kể cả trên nhiều dự án.

## An toàn và quyền riêng tư

- Hordecode hỏi trước khi xóa tệp, xuất bản thứ gì đó hoặc thay đổi hệ thống của bạn, và một dự án bạn chưa tin cậy không thể nới lỏng các quy tắc.
- Phiên và bộ nhớ được lưu trên máy tính của bạn. Những gì mô hình cần để trả lời sẽ được gửi đến nhà cung cấp bạn đã chọn.
- Không có telemetry sản phẩm. [Mọi kết nối mạng](docs/NETWORK.md) đều được liệt kê, cùng cách tắt.
- Câu hỏi xin quyền không phải là sandbox. Để cô lập đầy đủ, hãy dùng container hoặc máy ảo; xem
  [SECURITY.md](SECURITY.md).

> [!WARNING]
> Hordecode đang được phát triển tích cực (0.1.x). Hãy sao lưu thư mục dữ liệu trước khi nâng cấp; `horde debug paths` cho biết nó ở đâu (`data`).

## Tìm hiểu thêm

- [Tài liệu](https://hordecode.com/docs/)
- [Hướng dẫn](docs/GUIDE.md): mọi thứ hoạt động thế nào, tình huống sử dụng, tất cả công cụ, các phép đo của chúng tôi
- [Cấu hình](docs/CONFIGURATION.md) và [tham chiếu tính năng](docs/FEATURE-REFERENCE.md)
- [Khắc phục sự cố](https://hordecode.com/docs/troubleshooting/)
- [Các hạn chế đã biết](CHANGELOG.md#known-limitations) và [chính sách bảo mật](SECURITY.md)
- [Đóng góp](CONTRIBUTING.md) và [lộ trình](ROADMAP.md)

## Nguồn gốc và giấy phép

Hordecode được xây dựng và duy trì bởi [Silicon Stencil](https://siliconstencil.com) theo [giấy phép MIT](LICENSE).
Nó bắt đầu từ [opencode](https://github.com/anomalyco/opencode); supervisor và harness của nó dựa trên các thiết kế từ
[MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code). Ngày nay nó được phát triển độc lập và không liên kết hay
được xác nhận bởi bất kỳ dự án nào trong hai dự án đó. Các tệp cấu hình opencode hiện có, plugin và máy chủ MCP vẫn tiếp tục hoạt động.

MiMo Code được phát hành theo giấy phép MIT cùng với [Use Restrictions](USE_RESTRICTIONS.md) của Xiaomi, áp dụng
cho MiMo Code và các sản phẩm phái sinh; tệp đó được bao gồm nguyên trạng.

<!-- translated from README.md 6b581d71e468 -->
