# Changelog

Mọi thay đổi đáng chú ý của Image Helper được ghi tại đây. Dự án chưa phát hành bản Stable.

## Unreleased

### Added

- Goal/decision/state ledger cho quá trình ổn định hóa sản phẩm.
- Ma trận kiến trúc và khoảng cách theo năm luồng người dùng.
- Contract test cho portable ComfyUI transport.
- Cổng tương thích sống kiểm tra đúng patched workflow trước khi gửi job.
- Workflow fingerprint và retry lineage trong generation snapshot version 3.
- Bộ lệnh kiểm chứng độc lập và GitHub Actions CI.
- Script audit live active workflow không submit job.
- Manual idle panel cho valid raw `[IMG_GEN]` khi automation tắt.
- Snapshot audit cho cả job bị hủy giữa chừng.
- Queue-state reconciliation cho panel được mount sau event enqueue.
- Chính sách persisted-binding dedupe để không tự tạo lại block cũ sau reload.
- Test hồi quy cho queued-only cancellation và refresh context trước message mới.
- Handler hành vi độc lập cho `MESSAGE_RECEIVED`, bao phủ trường hợp SillyTavern thay chat array trước khi phát event.
- Bộ projection/reconciliation cho panel lưu bền, phân biệt terminal state, runtime sống và phiên generation đã gián đoạn.
- Release package verifier với runtime allowlist và báo cáo rõ các cổng Beta/license còn mở.
- Audit cài mới/nâng cấp có thể chạy trên clone của settings đã cài mà không in credential hoặc ghi lại file nguồn.

### Changed

- ComfyUI client ưu tiên enhanced proxy nhưng tự fallback sang route stock khi `capabilities` hoặc `generate-stream` không tồn tại.
- UI nói rõ giới hạn progress và server-side cancel trong stock mode.
- Enhanced mode chặn node, input bắt buộc, model, CLIP, VAE, LoRA, sampler hoặc scheduler không có trên ComfyUI; stock mode tiếp tục chạy nhưng không bị gắn nhãn “đã xác minh”.
- Runtime fail closed khi active workflow thiếu/hỏng; không còn network-loaded bundled fallback hoặc chọn ngẫu nhiên workflow trùng tên.
- Manual, auto, streaming, panel và retry dùng chung một generation worker; retry tạo snapshot mới và lưu `retryOfJobId`.
- Panel retry truyền lineage job trước vào unified queue; first-run vẫn không có lineage giả.
- Explicit per-block width/height/steps/cfg/sampler/scheduler/seed được áp lên bản clone runtime của active workflow, không mutation graph lưu bền hoặc phá custom link chưa nhận diện.
- Queue-stage panel dùng message ownership không phụ thuộc job ID; lifecycle của job thật vẫn giữ kiểm tra job ID nghiêm ngặt.
- Reopen panel ưu tiên state của đúng live job trong cùng phiên; persisted non-terminal không có runtime được fail-safe thành lỗi retryable thay vì tự resume.
- Cài mới persist namespace mặc định đúng một lần; init trên settings đã tồn tại không tự save ngoài transaction có owner rõ ràng.
- Release payload chỉ giữ file runtime và tài liệu tối thiểu, loại test/tool state/báo cáo nội bộ.

### Fixed

- Chat tạm thiếu ID trả hướng dẫn lưu bền bằng tiếng Việt thay cho lỗi kỹ thuật.
- Workflow có sampler literal không còn âm thầm bỏ qua per-block override như `steps=4`.
- Valid manual block không còn biến mất khỏi UI chỉ vì automation đang tắt.
- Job bị hủy không còn mất immutable generation snapshot.
- Reconcile queue state cùng giá trị không còn render lặp qua MutationObserver.
- Cancel của block còn nằm trong sequential queue không còn phụ thuộc job ID chưa tồn tại; owner/binding hiện tại được dùng để định danh.
- Automation bỏ qua block có binding lưu bền, còn explicit panel retry vẫn được phép tạo job mới.
- `MESSAGE_RECEIVED` refresh snapshot SillyTavern trước khi tra `mesId` mới.
- `/sendas` multiline mới sau reload không còn được persist mà bỏ qua Image Helper; block mới mount panel và vào sequential queue bình thường.
- Block đang chờ không còn hiện `Sẵn sàng` khi một block anh em đã sở hữu job hiện tại, và có thể hủy độc lập trước khi worker bắt đầu.
- Binding `error`/`cancelled` sau reload không còn bị phát nhầm `GENERATION_COMPLETE` và hiển thị `Hoàn tất (0)`.
- Chat/swipe/stream mutation refresh host context trước owner lookup, tránh giữ tham chiếu chat array cũ sau khi SillyTavern thay collection.

### Security

- Ghi nhận credential trong extension settings là gap chặn Stable. Chưa migration tự động vì Secret Store của host không cho extension đọc lại giá trị theo mặc định; dữ liệu đang dùng được giữ nguyên cho đến khi có thiết kế không làm mất credential.
