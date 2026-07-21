# Image Helper v46 — Kế hoạch hoàn thiện từ v45.1 đến năng lực kiểu st-chatu8

## 1. Mục tiêu

Kế hoạch này chia việc phát triển thành hai cổng bắt buộc:

1. **Cổng A — v45.1 parity:** v46 phải thực hiện ổn định các luồng tạo ảnh mà người dùng hiện đang dùng ở `Trợ lý tạo ảnh - v45.1 (Tiếng Việt)`.
2. **Cổng B — chatu8-class:** sau khi qua Cổng A, v46 mới mở rộng task manager, cache, chỉnh sửa/regenerate, preset, workflow, nhiều backend và trải nghiệm mobile theo hướng của `st-chatu8`.

“Tương đương” ở đây có nghĩa là tương đương về khả năng và kết quả sử dụng, không sao chép mã nguồn, cấu trúc monolith hay toàn bộ giao diện của extension tham khảo.

### Trạng thái thực hiện

| Task | Trạng thái | Xác minh |
|---|---|---|
| `P0-01` Event constants và payload contract | Hoàn thành 2026-07-17 | Retry/Cancel tách biệt; payload có `jobId`, `mesId`, `chatId`; Node, core, router và browser smoke-test đều pass |
| `P0-02` Job state model và controller lifecycle | Hoàn thành 2026-07-17 | Job transition fail-closed; một active job/message; cancel, conflict, terminal cleanup và dispose có test; browser smoke-test pass |
| `P0-03` Message/swipe ownership và awaited persistence | Hoàn thành 2026-07-17 | Ownership khóa theo chat/message/swipe/source; save được await và rollback; edit/swipe/delete/chat switch hủy job; 23 Node test, core, router, lint và browser smoke-test pass |
| `P0-04` Diagnostics thật, UI guard và batch=1 | Hoàn thành 2026-07-17 | Preflight fail-closed kiểm tra context/workflow/kết nối thật; batch bị khóa ở 1 tại schema/store/runtime/UI; control chưa có hành vi bị vô hiệu hóa; 23 Node test, core, router, lint và browser smoke-test pass |
| `P1-01` Parser `[IMG_GEN]` tương thích v45.1 | Hoàn thành 2026-07-17 | Đối chiếu script v45.1 thật từ Tavern Helper; hỗ trợ multi-block, offsets, blockId ổn định, block chưa hoàn tất/lỗi, `[no_gen]`, `[scheduled]`, URL ảnh, positive/negative và override theo block |
| `P1-02` Multi-block sequential queue | Hoàn thành 2026-07-17 | Queue sống theo vòng đời extension; dedupe theo chat/message/swipe/block; chạy đúng thứ tự và chỉ một block mỗi lúc; cancel/edit/swipe/chat switch dọn task; lỗi một block không chặn block sau; nối GenerationJobManager/ComfyUI runtime |

## 2. Nguyên tắc không được phá vỡ

- Giữ v46 dạng module nhỏ, có ranh giới rõ; không dồn lại thành một file bundle khổng lồ.
- ComfyUI local là backend chính và phải hoạt động tốt nhất.
- Không tải rồi `eval` mã JavaScript từ máy chủ bên ngoài.
- Không xóa hoặc ghi đè cấu hình v45 trước khi người dùng xác nhận migration thành công.
- Không lưu ảnh base64 dài trực tiếp trong chat khi đã có thể lưu thành file/cache.
- Không ghi API key, request có secret hoặc prompt nhạy cảm đầy đủ vào console.
- Không chạy auto-generation của v45 và v46 đồng thời.
- Không thêm backend mới trước khi generation kernel và ComfyUI adapter ổn định.
- Mỗi milestone phải có test và cổng nghiệm thu; không chỉ hoàn thiện giao diện.

## 3. Hiện trạng v46.0.0

### Đã có nền móng tốt

- Settings store và schema v46.
- ComfyUI client qua proxy SillyTavern.
- Workflow import, materialization, topology inspection và parameter mapping.
- Workflow patcher và LoRA binding resolver.
- Character resolver và lorebook adapter.
- Inline image panel và settings shell tiếng Việt.
- Unit/regression test cho một phần core và UI shell.

### Chưa đủ để vận hành như v45.1

- Retry và Cancel dùng event chưa khai báo.
- Không có job queue/state machine hoàn chỉnh.
- Streaming generation mới chỉ có toggle giao diện.
- Retry policy mới chỉ nằm trong schema.
- Chưa parse đúng và đầy đủ nhiều block `[IMG_GEN]`.
- Chưa hỗ trợ nhiều insertion trong một tin nhắn.
- Chưa có paragraph insertion tương đương v45.
- Migration không đọc đúng cấu hình lồng trong Tavern Helper.
- Migration chưa có backup/preview/rollback thực sự.
- Character/LoRA UI chưa khai thác hết model dữ liệu.
- Diagnostics và một số nút “Lưu”, “Di chuyển” chưa có hành vi thật.
- Ảnh đang được đưa vào `message.extra` dưới dạng base64.
- Batch lớn hơn 1 không được proxy SillyTavern trả về đầy đủ.
- Chưa có E2E thật qua SillyTavern chat và ComfyUI.

## 4. Ma trận năng lực mục tiêu

| Năng lực | v46 hiện tại | Cổng A: ngang v45.1 | Cổng B: chatu8-class |
|---|---|---|---|
| Tạo ảnh ComfyUI local | Có, chưa harden | Ổn định, có timeout/retry/cancel | Nhiều profile, nhiều workflow, output ảnh/video |
| `[IMG_GEN]` | Chỉ phát hiện tag | Parse block, nhiều block, override từng block | Rule engine, tag lock/remove, replacement rule |
| Independent LLM | Một request đơn giản | Profile, history, lorebook, JSON insertion, streaming | Preset manager, multimodal input, model-specific adapter |
| Queue | Chưa có | Tuần tự, retry, cancel theo job | Task manager, concurrency, cancel-all, pause/resume |
| Chèn ảnh vào chat | Base64 trong extra | File/cache, đúng message/paragraph | Gallery, nhiều ảnh/layer, chuyển ảnh, export |
| Swipe/update/delete | Chưa đầy đủ | Đồng bộ job và media đúng message | Regenerate/edit theo ảnh và theo version |
| Character/LoRA | Core có, UI thiếu | Trigger, priority, strength, lorebook | Outfit, reference image, profile auto-switch |
| Migration v45 | Không hoạt động đúng | Preview, backup, apply, rollback | Import/export profile và migration nhiều phiên bản |
| Workflow | Import/patch cơ bản | Validate và mapping đáng tin cậy | Preset switch, editor/mapping UI, custom output |
| Cache | Chưa có | Media repository local | Quota, cleanup, sync, thumbnail, gallery |
| Mobile | Chưa có kiểm thử thật | UI cơ bản dùng được | Long press, pinch zoom, gesture an toàn |
| Backend khác | Chưa có | Chưa bắt buộc | Adapter A1111/Forge, NovelAI, API ảnh/video tùy chọn |
| Bảo mật | Tốt hơn v45 | Không remote eval, secret-safe | Allowlist backend, proxy server-side, audit log |

## 5. Kiến trúc đích

### 5.1 Generation Kernel

Tách luồng hiện đang nằm trong `index.js` thành các thành phần:

- `ImageCommandParser`: chuyển tin nhắn thành một hoặc nhiều yêu cầu tạo ảnh.
- `PromptContextBuilder`: lấy history, character, lorebook và biến SillyTavern.
- `PromptEngine`: gọi Independent LLM hoặc sử dụng prompt trực tiếp.
- `GenerationJobManager`: quản lý queue, concurrency, retry, cancel và cleanup.
- `BackendAdapter`: hợp đồng chung cho ComfyUI và các backend về sau.
- `MediaRepository`: lưu file, metadata, thumbnail và liên kết với message.
- `ChatImageBinder`: gắn kết quả đúng chat, message, swipe và paragraph.

`index.js` chỉ nên làm bootstrap, đăng ký SillyTavern events và nối các service.

### 5.2 Hợp đồng Job

Mỗi lần tạo ảnh phải có một `jobId` ổn định và tối thiểu các thuộc tính:

- `chatId`, `mesId`, `swipeId`, `blockId`.
- Prompt nguồn, prompt đã xử lý, negative prompt và parameter overrides.
- Character/profile/workflow/backend snapshot tại lúc bắt đầu.
- `createdAt`, `startedAt`, `finishedAt`, `attempt`.
- Trạng thái:
  - `queued`
  - `preparing`
  - `prompting`
  - `generating`
  - `saving`
  - `completed`
  - `cancelled`
  - `failed`

Job cũ không được tự gắn kết quả vào message nếu người dùng đã đổi chat, xóa message hoặc đổi swipe.

### 5.3 Hợp đồng Backend

Mỗi backend adapter phải cung cấp cùng một bề mặt:

- `ping()`
- `getCapabilities()`
- `listModels()`
- `listSamplers()`
- `listSchedulers()`
- `listLoras()`
- `validate(request)`
- `generate(request, signal, onProgress)`
- `interrupt(job)`
- `normalizeOutputs(rawResult)`

ComfyUI adapter phải hoàn chỉnh trước khi tạo adapter thứ hai.

### 5.4 Media Repository

Không lưu dữ liệu ảnh lớn trực tiếp trong chat. Chat chỉ giữ metadata:

- `mediaId`
- đường dẫn/file URL tương đối
- MIME type, width, height, seed
- backend/workflow/profile
- prompt snapshot và jobId

Repository phải hỗ trợ:

- Lưu ảnh theo chat/message.
- Nhiều ảnh cho một request.
- Thumbnail.
- Xóa orphan khi message bị xóa.
- Không xóa file đang được message khác tham chiếu.
- Export/import metadata.
- Quota và cleanup có preview.

## 6. Roadmap triển khai

## Milestone 0 — Đóng băng baseline và bảo vệ dữ liệu

### Phạm vi

- Chụp snapshot thư mục v46, cấu hình v46 và dữ liệu v45 trong Tavern Helper.
- Tạo fixture v45 đã khử secret để dùng cho test migration.
- Ghi nhận các workflow và character profile người dùng đang dùng.
- Thêm cảnh báo nếu v45 và v46 cùng bật auto-generation.
- Định nghĩa feature flags cho các luồng chưa hoàn thiện.

### Nghiệm thu

- Có thể khôi phục v45 và v46 về trạng thái trước migration.
- Không API key nào xuất hiện trong fixture hoặc log.
- v46 không tự thay đổi dữ liệu v45 khi khởi động.

## Milestone 1 — Stabilization và Generation Job Manager

### Phạm vi

- Khai báo đầy đủ event Retry, Cancel, Progress và Job State.
- Xây `GenerationJobManager`.
- Mỗi message chỉ có một job active theo mặc định.
- Cancel phải abort đúng request và kết thúc ở `cancelled`.
- Dọn AbortController trong `finally`.
- `saveChat()` phải được `await` và bắt lỗi.
- Ngăn kết quả cũ ghi nhầm vào chat/swipe mới.
- Thực thi retry count/delay/backoff.
- Tạm khóa batch size về 1 cho đến khi proxy trả nhiều output.
- Nối diagnostics/preflight thật vào UI.
- Ẩn hoặc disable các nút chưa có hành vi.

### Test bắt buộc

- Retry không gọi Cancel.
- Cancel không tự retry.
- Cancel trong giai đoạn LLM và ComfyUI.
- Đổi chat khi job đang chạy.
- Xóa message khi job đang chạy.
- Hai trigger liên tiếp trên cùng message.
- ComfyUI offline, timeout và restart giữa job.

### Cổng nghiệm thu

Không còn job treo, ghi sai message hoặc controller rò rỉ trong 50 vòng generate/cancel/retry.

## Milestone 2 — Prompt contract và luồng tương đương v45.1

### Phạm vi

- Viết parser chính thức cho `[IMG_GEN]`.
- Hỗ trợ nhiều block trong một tin nhắn.
- Gán `blockId` ổn định cho từng block.
- Hỗ trợ override seed, width, height, steps, CFG, sampler, scheduler và workflow/profile.
- Hỗ trợ hai chế độ:
  - Prompt trực tiếp từ block.
  - Prompt qua Independent LLM.
- Independent LLM có profile, model, history count, system prompt và response parser.
- Hỗ trợ JSON insertion nhiều phần tử.
- Hỗ trợ chèn sau message hoặc sau paragraph tương ứng.
- Nối `STREAM_TOKEN_RECEIVED` để pre-generation không bị kích hoạt lặp.
- Debounce và xác định block đã hoàn tất trước khi đưa vào queue.
- Queue mặc định chạy từ trên xuống dưới.
- Thực thi retry policy và khoảng nghỉ giữa các job.

### Test bắt buộc

- Một block, nhiều block, block nhiều dòng.
- Tag bị chia đôi giữa các streaming token.
- Tin nhắn có chain-of-thought/comment ẩn.
- LLM trả JSON đúng, JSON có code fence, JSON lỗi và plain text fallback.
- Chèn hai ảnh vào hai paragraph đúng thứ tự.
- Swipe tạo nội dung mới không dùng kết quả từ swipe cũ.

### Cổng nghiệm thu

Mười kịch bản v45 thực tế phải cho cùng số request, cùng vị trí chèn và cùng lựa chọn character/workflow trên v46.

## Milestone 3 — Character, LoRA, Lorebook và migration v45

### Phạm vi Character/LoRA

- Hoàn thiện UI cho enabled, trigger, priority, model strength, clip strength, slot và strategy.
- Trigger theo character card, tên/alias, tag, chat và lorebook.
- Quy tắc deduplicate và giới hạn LoRA phải hiển thị lý do.
- Preview prompt/LoRA cuối cùng trước generation.
- Profile tự chuyển theo character card và chat.

### Phạm vi Lorebook

- Chọn lorebook global, character và profile.
- Resolve theo thứ tự rõ ràng và có diagnostics.
- Giữ nguyên unknown fields khi đọc/ghi.
- Không tự bật entry của người dùng nếu chưa được phép.

### Phạm vi Migration

- Reader đọc đúng `extension_settings.tavern_helper.script.scripts[*]`.
- Nhận diện script theo tên và cấu trúc dữ liệu, không chỉ một key cố định.
- Dry-run hiển thị:
  - mục sẽ migrate
  - mục bị bỏ qua
  - xung đột
  - secret không được copy
- Backup cấu hình gốc thật sự.
- Apply migration chỉ sau xác nhận.
- Rollback một nút.
- Migration idempotent: chạy lần hai không tạo workflow/profile trùng.

### Cổng nghiệm thu Cổng A

Chỉ được tuyên bố “ngang v45.1” khi:

- Migration một bản sao cấu hình thực tế thành công.
- Luồng manual, auto, streaming và multi-block đều qua E2E.
- Character/LoRA/lorebook được chọn đúng.
- Ảnh được lưu bền vững và không phình chat bằng base64.
- Retry/cancel/swipe/delete/chat switch đều qua test.
- Người dùng có thể tắt v45 và sử dụng v46 cho cùng workflow.

## Milestone 4 — Media UX và Task Manager kiểu chatu8

### Phạm vi

- Task Manager hiển thị queued/running/completed/failed.
- Cancel một job, cancel-all, retry và clear completed.
- Cho phép cấu hình concurrency; mặc định local là 1.
- Inline editor sửa prompt và parameters trước khi regenerate.
- Regenerate giữ hoặc đổi seed.
- Chuyển giữa nhiều output của cùng request.
- Image viewer toàn màn hình.
- Download, copy prompt, copy metadata và mở file.
- Gallery theo chat/character/profile.
- Thumbnail và lazy loading.
- Long press/mobile gesture không xung đột với thao tác chat.
- Pinch zoom trên mobile.
- Nút che/collapse ảnh theo tùy chọn riêng tư.

### Cổng nghiệm thu

- Task manager và inline panel luôn phản ánh cùng một job state.
- Reload trang vẫn tìm được ảnh và metadata.
- Mobile không phát sinh double-trigger do tap/long press.

## Milestone 5 — Preset, rule engine và workflow tooling

### Phạm vi

- Preset cho Independent LLM, generation và backend.
- Import/export/duplicate/rename preset.
- Profile tự chuyển theo character/chat.
- Tag normalization và dedup có kiểm soát.
- Lock tag, remove tag và replacement rules.
- Rule có điều kiện nhưng phải có guard chống regex nguy hiểm.
- Workflow import từ API JSON.
- Workflow parameter mapping UI rõ ràng.
- Validate placeholder, node type, model, VAE, CLIP và LoRA trước khi chạy.
- Cho phép chọn output node và nhiều output.
- Không bắt đầu bằng visual workflow editor toàn phần; ưu tiên mapping editor đáng tin cậy.

### Cổng nghiệm thu

- Import workflow không làm mất node/field lạ.
- Export rồi import lại cho kết quả tương đương.
- Rule engine không khóa UI với regex gây backtracking dài.

## Milestone 6 — Backend adapters và tính năng nâng cao

Thực hiện từng adapter độc lập sau khi ComfyUI đã qua tất cả cổng trước.

### Thứ tự đề xuất

1. ComfyUI nâng cao: nhiều output, image input, edit workflow, video output.
2. A1111/Forge.
3. NovelAI.
4. OpenAI-compatible image APIs.
5. Các dịch vụ image/video riêng chỉ khi có nhu cầu thực tế.

### Năng lực mở rộng

- Img2img và image edit.
- Character/reference image.
- Vibe/style reference.
- Multimodal prompt context.
- Video output.
- Backend capability detection để UI chỉ hiện tùy chọn được hỗ trợ.

### Nguyên tắc

- Không đặt logic backend cụ thể trong UI hoặc Job Manager.
- Backend không hỗ trợ tính năng nào thì disable rõ ràng, không im lặng bỏ qua.
- Secret được xử lý server-side khi có thể.

## Milestone 7 — Hardening và phát hành

### Kiểm thử

- Unit test parser, resolver, rules và migration.
- Contract test cho từng backend adapter.
- Integration test event bus và job manager.
- E2E thật với SillyTavern + ComfyUI.
- Golden test từ cấu hình v45 đã khử secret.
- Desktop Chrome/Edge và mobile viewport.
- Single chat, group chat, swipe, delete, edit, regenerate, chat switch.
- Reload trong lúc job đang chạy.
- ComfyUI queue bận, offline, timeout và output không hợp lệ.

### Bảo mật

- Không `eval`, không remote runtime script.
- Allowlist protocol/host backend.
- Không export/log secret.
- Không render prompt hoặc filename bằng `innerHTML`.
- Sanitize đường dẫn và tên file.
- Regex timeout/complexity guard.
- Giới hạn kích thước file và response.

### Hiệu năng

- Không giữ base64 lớn trong state/chat.
- Lazy-load thumbnail/gallery.
- MutationObserver phải xử lý theo phạm vi message, không rescan toàn chat liên tục.
- Queue có giới hạn và backpressure.
- Cleanup object URL, listener và controller khi đóng chat/dispose.

## 7. Chiến lược phát hành

### v46.1 — Stabilization

- Milestone 0 và 1.
- Không thêm backend.
- Chưa tuyên bố thay thế v45.

### v46.2 — v45 Core Parity

- Milestone 2.
- Manual/auto/streaming/multi-block hoạt động.
- Cho phép thử nghiệm song song nhưng chỉ một extension được giữ auto-generation.

### v46.3 — v45 Full Parity

- Milestone 3.
- Migration, character, LoRA, lorebook và media storage hoàn chỉnh.
- Đây là phiên bản đầu tiên có thể đề nghị tắt v45.

### v46.4 — chatu8-class Core UX

- Milestone 4 và 5.
- Task manager, gallery, inline edit/regenerate, preset và rule engine.

### v46.5+ — Multi-backend/Advanced Media

- Milestone 6 và 7.
- Chỉ thêm adapter đã có contract test và E2E.

## 8. Thứ tự task triển khai cụ thể

Mỗi task dưới đây nên là một lần bàn giao độc lập:

1. `P0-01`: Event constants và regression test Retry/Cancel. **Hoàn thành 2026-07-17.**
2. `P0-02`: Job state model, cancellation và controller cleanup. **Hoàn thành 2026-07-17.**
3. `P0-03`: Message/swipe ownership guard và awaited persistence. **Hoàn thành 2026-07-17.**
4. `P0-04`: Diagnostics thật, disable UI giả và batch=1 guard. **Hoàn thành 2026-07-17.**
5. `P1-01`: `[IMG_GEN]` parser với fixture v45. **Hoàn thành 2026-07-17.**
6. `P1-02`: Multi-block sequential queue. **Hoàn thành 2026-07-17.**
7. `P1-03`: Independent LLM adapter và response parser. **Hoàn thành 2026-07-19.**
8. `P1-04`: Streaming block detector và debounce. **Hoàn thành 2026-07-19.**
9. `P1-05`: Paragraph insertion và ChatImageBinder. **Hoàn thành 2026-07-19.**
10. `P1-06`: MediaRepository, upload/cache và metadata migration. **Hoàn thành 2026-07-19.**
11. `P2-01`: Character/LoRA UI đầy đủ. **Hoàn thành 2026-07-19.**
12. `P2-02`: Lorebook/context resolution diagnostics. **Hoàn thành 2026-07-19.**
13. `P2-03`: v45 reader, dry-run, backup, apply và rollback. **Hoàn thành 2026-07-19.**
14. `P2-04`: Bộ E2E Cổng A và user acceptance. **Đang thực hiện — P2-04B basic v46-only gate và P2-04C render/workflow editor pass 2026-07-19; còn character/Lorebook/LoRA và auto/streaming parity.**
15. `P3-01`: Task Manager.
16. `P3-02`: Inline edit/regenerate và image viewer.
17. `P3-03`: Gallery/cache/quota/cleanup.
18. `P3-04`: Preset manager và profile auto-switch.
19. `P3-05`: Tag/replacement rule engine an toàn.
20. `P3-06`: Workflow mapping/output tooling.
21. `P4-01+`: Từng backend adapter, mỗi adapter là một task riêng.

Không gộp nhiều hơn một task vào một lượt sửa nếu chưa có test của task trước.

## 9. Definition of Done chung

Một task chỉ được đánh dấu hoàn thành khi:

- Có hành vi thật, không chỉ có control trong UI.
- Có test thất bại trước khi sửa và pass sau khi sửa đối với bug/regression.
- Build/test hiện có vẫn pass.
- Không làm thay đổi cấu hình v45 ngoài ý muốn.
- Không làm mất unknown field của SillyTavern, workflow hoặc character data.
- Có thông báo lỗi bằng tiếng Việt đủ để người dùng tự xác định bước tiếp theo.
- Có ghi chú cập nhật trong roadmap/changelog.

## 10. Việc nên bắt đầu tiếp theo

Tiếp tục `P2-04 — parity UAT và user acceptance`:

- `P2-04C — render/workflow editor hardening` đã pass: raw `[IMG_GEN]` chỉ bị
  ẩn ở DOM hiển thị, source block vẫn giữ để edit/generate; Workflow có editor
  node-edge toàn màn hình, inspector input/link, add/duplicate/delete, auto-layout,
  JSON nâng cao và lưu graph layout.
- `P2-04B — basic v46-only gate` đã pass: nút tạo prompt thủ công, LLM preview,
  raw IMG_GEN insertion, card CRUD, reload persistence và ComfyUI thật.
- Bổ sung một fixture character profile có Lorebook + LoRA để kiểm chứng cả ba
  lớp context trong cùng generation mà không sửa cấu hình nhân vật đang dùng.
- v45 đã được người dùng tắt; mọi UAT tiếp theo chạy với v46 là owner duy nhất.
- Kiểm tra auto/streaming/multi-block trong chat thật, rồi
  retry/cancel/swipe/delete/chat switch; manual multi-block đã pass.
- Chỉ đánh dấu toàn bộ P2-04 hoàn thành sau character/Lorebook/LoRA và
  auto/streaming parity; P2-04B không còn là blocker.

## 11. Changelog triển khai

### 2026-07-19 — P2-04C Render-only IMG_GEN + Visual Workflow Editor (hoàn tất)

- Ẩn mọi block `[IMG_GEN]...[/IMG_GEN]` hoàn chỉnh khỏi phần chính văn đã render;
  message source, parser, binding, prompt editor và generation vẫn dùng raw block gốc.
- Mutation observer xử lý cả message mới, characterData và rerender; card vẫn được neo
  đúng paragraph sau khi prompt text biến mất khỏi DOM.
- Thêm nút `Mở trình chỉnh node` trong tab ComfyUI & Workflow. Editor toàn màn hình
  dựng node/đường nối từ link API-format `[sourceNodeId, outputIndex]`, cho kéo node,
  sửa class/title/input, chỉnh/ngắt link, thêm/nhân bản/xóa node, auto-layout và JSON.
- Layout được lưu theo workflow; chỉ commit workflow khi bấm `Lưu workflow`.
- P2-04C.1 sửa viewport/editor UI: zoom 25–250% bằng nút `−/+`, nút `100%`,
  `Vừa khung`, phím `+/-/0/F` và Ctrl+cuộn; kéo nền hoặc chuột giữa để pan.
  Kéo node và vị trí node mới được quy đổi theo zoom. Toolbar tự wrap, bảng thuộc
  tính giữ đúng input/button style trước CSS toàn cục của SillyTavern.
- P2-04C.2 sửa nguyên nhân gốc khiến WF Edit vẫn vỡ style: overlay gắn vào `body`
  nay tự sở hữu `data-ih46`, nên toàn bộ design token màu, spacing, typography và
  border không còn bị `var(--ih46-*)` vô hiệu. Root editor khóa đúng `100vw × 100dvh`
  và ẩn overflow ngoài; canvas/inspector tiếp tục tự cuộn ở vùng của chúng.
- P2-04C.3 bổ sung `Xóa workflow` cho workflow đã nhập/cũ, có confirm không thể
  hoàn tác, xóa key thật bằng registry replacement và tự chuyển active về workflow
  mặc định. Workflow mới nhập mang `source=imported`; workflow đi kèm mang
  `source=bundled` và không thể xóa. ID workflow mặc định nay cố định để không tiếp
  tục sinh thêm bản `Anima API Minimal` trùng sau mỗi lần tải; các bản trùng cũ không
  bị tự động xóa và vẫn có thể được người dùng xóa thủ công.
- Kiểm chứng: 116/116 tests pass; ESLint các file thay đổi pass; live SillyTavern
  xác nhận raw block không còn hiện, card ảnh vẫn hoạt động, workflow 9 node/9 edge,
  KSampler có đủ 10 input. Live viewport xác nhận `100% → 83% → Vừa khung 49%`,
  toàn graph vừa canvas 922×641, năm nút toolbar không chồng lấn, root nhận đủ
  design token (`--ih46-sp-4: 16px`, `--ih46-accent: #7c5bf0`); trang Workflow có
  nút xóa bật cho profile cũ/import và mở confirm trước khi thay đổi dữ liệu.
### 2026-07-19 — P2-04B Basic Prompt-to-Image UX Gate (hoàn tất)

- Thêm nút `Tạo prompt ảnh` vào menu thao tác của từng phản hồi assistant.
  Luồng thủ công không phụ thuộc Automation; bấm lần hai trong lúc LLM chạy sẽ
  hủy request.
- Tách compile khỏi apply: LLM trả kết quả trước, popup hiển thị chính văn đánh
  số, raw provider response, vị trí paragraph và textarea raw prompt. Chỉ nút
  `Áp dụng vào phản hồi` mới sửa chat; bước này không tự gọi ComfyUI.
- IMG_GEN chỉ sở hữu wrapper; body do Engine Prompt quyết định và được giữ
  nguyên văn. Không bắt buộc hoặc tự thêm Positive/Negative.
- Khi apply, tạo binding `idle` ngay lập tức để card xuất hiện trước generation.
  Card có `Tạo ảnh/Tạo lại`, `Sửa prompt`, `Sao chép`, `Xóa ảnh`, `Xóa block`,
  `Thử lại` và `Hủy`, với save/rollback và ownership guard.
- Live v46-only UAT trên chat Gate A: external LLM trả 3 insertion cho 3
  paragraph; apply tạo 3 card đúng vị trí, reload khôi phục đủ 3; sửa raw prompt
  và xóa một block giữ nguyên cả ba đoạn chính văn.
- `Tạo ảnh` từ card gọi ComfyUI thật, chuyển `Đang tạo → Hoàn tất (1)` và lưu
  `/user/images/Image Helper v46/ih46_media_r4t0fm1t24zu5.png`. `Xóa ảnh` trả
  card về `Sẵn sàng` nhưng giữ prompt; file test và toàn bộ block UAT đã được
  dọn sau khi xác minh.
- Trong suốt UAT không có legacy Regex Gallery iframe và không có browser
  warning/error `[ih46]`; chỉ một panel cho mỗi block.
- Kiểm chứng: 101/101 extension tests pass, syntax check pass, ESLint các file
  thay đổi pass và browser fixture xác nhận cả card idle lẫn ready.

### 2026-07-19 — P2-04 Cổng A real backend harness (đang thực hiện)

- Audit live runtime: SillyTavern `:8000`, ComfyUI `:8188` version 0.27.1, RTX 3060, queue ban đầu trống; active workflow 9 node và toàn bộ model/node bắt buộc đều có.
- Thêm `tests/gate-a-e2e.html`, dùng prompt fixture v45.1 có sẵn và profile test 512×512/4 steps/batch 1; request đi qua chính proxy `/api/sd/comfy`.
- Manual pass: 1 request thật → 1 PNG → upload thành SillyTavern media URL; metadata harness không giữ base64.
- Auto multi-block pass: 2 block → 2 request thật theo đúng thứ tự `0 → 1`, cả hai state `ready`.
- Streaming pass sau khi E2E phát hiện `Illegal invocation`; sửa default timer của `StreamingImgGenDetector` qua `globalThis` và thêm browser-like regression test.
- Retry pass với attempt đầu dùng model không tồn tại bị ComfyUI từ chối, attempt sau dùng model hợp lệ trả ảnh. Cancel pass, không upload/persist và queue trở về `0/0`.
- Media reload pass; chat-switch/swipe/delete ownership đều fail-closed trước `saveChat`; cleanup xóa 5 bản media test trong SillyTavern.
- Technical live-chat UAT pass trên chat thử riêng
  `Phệ âm thao thể - 2026-07-19@14h54m30s000ms`: một block v45.1-compatible
  chạy qua `index.js`, panel chuyển sang `Hoàn tất (1)`, metadata `state=ready`
  được `saveChat()` vào `mesId=1`, PNG 621,935 byte vẫn hiển thị sau full reload.
- ComfyUI prompt `57eca589-d46e-466f-a9ac-f7307ba7cd0e` hoàn thành với
  `ComfyUI_00434_.png`; queue sau UAT là `0 running / 0 pending`. Một lần chạy
  nhầm chat bị ownership guard hủy fail-closed và không persist ảnh.
- Live settings UAT phát hiện `/api/sd/comfy/ping` trả plain text `OK` nhưng
  client luôn parse JSON. Sửa `_post()` hỗ trợ response text cho ping, inject
  request headers trực tiếp từ SillyTavern context và thêm regression test cho
  ping/import path.
- Cấu hình test đã trả về `automation.enabled=false` và
  `streamingGeneration=false`; chat thử và output UAT được giữ làm bằng chứng.
- Kiểm chứng sau fix: 88/88 extension tests, core/router, ESLint và syntax check
  pass. Báo cáo chi tiết ở `GATE_A_E2E_REPORT.md`.
- P2-04 chưa hoàn thành vì chat UAT chưa có character profile/Lorebook/LoRA,
  chưa chạy đủ các ca parity trong UI chat thật, chưa shadow-compare với v45 và
  chưa có user acceptance để tắt v45.

### 2026-07-19 — P2-04 Capability/LLM/Regex coexistence UAT

- Thêm proxy `/api/sd/comfy/capabilities`, đọc `/object_info` và
  `/system_stats` từ ComfyUI thật; UI v46 nhận version/GPU, 3 model, 9 CLIP,
  14 VAE, 250 LoRA, 63 sampler, 12 scheduler và numeric limits sống.
- Width/Height/Steps/CFG/Denoise dùng min/max/step do ComfyUI công bố. Batch vẫn
  khóa ở 1 trong generation runtime vì proxy SillyTavern hiện chỉ lưu một ảnh,
  nhưng UI hiển thị giới hạn server để chẩn đoán.
- Independent LLM thêm discovery `/models`, dropdown model và test kết hợp
  list-model + completion. Live browser UAT lấy 27 model và gọi
  `gemini-2.5-pro` thành công với phản hồi `OK`; model fallback chỉ dùng cho
  test, không ghi đè setting trống.
- Sửa `window.fetch` receiver gây `Illegal invocation` trong browser.
- Xác định panel thứ hai là Regex Gallery `imgpb-*`, không phải Regex lọc prompt.
  v46 chỉ suppress iframe Gallery cũ trên message mà v46 đã sở hữu; iframe Regex
  khác không bị ảnh hưởng.
- Kiểm chứng: 94/94 extension tests, core/regression tests, ESLint và syntax
  check pass; ComfyUI capability và external LLM đã UAT từ chính UI v46.
- P2-04 vẫn chưa đóng: cần user acceptance, shadow parity v45/v46 và live UAT
  với character profile + Lorebook + LoRA.

### 2026-07-19 — P2-04D.1 Shared ComfyUI Connection Session

- Thêm session kết nối dùng chung, chỉ sống trong vòng đời trang SillyTavern với
  state `unknown → connecting → ready | error`; không persist cờ connected.
- Overview và ComfyUI dùng chung status component, capability cache và explicit
  CTA `Kết nối ComfyUI`. Page render, mở lại dialog và chuyển tab không còn gọi
  `ping()` hoặc `getCapabilities()`.
- Một lần connect chạy đúng một chuỗi ping → capability; connect đồng thời được
  dedupe. Cache chứa model, CLIP, VAE, LoRA, sampler, scheduler và numeric limits.
- Fingerprint URL/auth thay đổi sẽ xóa capability và đưa session về `unknown`.
  Settings change từ store cũng được theo dõi nên migration/reset ngoài trang
  ComfyUI không giữ nhầm trạng thái cũ.
- Manual preflight dùng shared snapshot thay vì tự ping. Lỗi transport/proxy của
  generation chuyển session sang `error`, nhưng cancellation và workflow lỗi
  không bị gắn nhầm thành lỗi kết nối.
- Regression test được viết thất bại trước khi triển khai. Kiểm chứng cuối:
  123/123 extension tests, syntax check và ESLint toàn bộ file thay đổi đều pass.
- Browser smoke trên SillyTavern thật: mở dialog 5 lần và chuyển
  Overview ↔ ComfyUI 5 vòng vẫn `Chưa kết nối`; explicit connect nhận ComfyUI
  0.27.1 cùng catalog sống (3 model, 9 CLIP, 14 VAE, 250 LoRA, 63 sampler,
  12 scheduler); hai trang cùng hiển thị `Đã kết nối`; đổi URL invalidate ngay;
  port offline hiển thị một lỗi tiếng Việt ổn định, không retry; reload toàn
  trang trở về `Chưa kết nối`. Không có lỗi console mới của v46.
- P2-04D.1 hoàn thành. P2-04D.2 chưa bắt đầu trong milestone này.

### 2026-07-19 — P2-04D.2 ComfyUI & Workflow Simplification

- Gỡ toàn bộ LoRA Manager giả khỏi trang thường: không còn iframe, link mở
  `/loras`, directory hint hoặc inventory riêng. Catalog LoRA thật vẫn nằm trong
  capability cache dùng chung để phục vụ milestone Characters & LoRA D.4.
- Gỡ nút và kết quả Preflight thủ công khỏi card Workflow. Không thay đổi
  `GenerationService.preflight()` hoặc validation trong `generate()`; trang
  `Nâng cao & Chẩn đoán` vẫn giữ diagnostics thủ công.
- Thêm helper thuần cho control dựa trên catalog. Khi connection session chưa
  `ready`, Model/VAE/CLIP/Sampler/Scheduler bị khóa, có CTA kết nối rõ ràng và
  vẫn chèn đúng giá trị đã lưu vào option để người dùng nhìn thấy cấu hình cũ.
- Khi đã kết nối, controls dùng trực tiếp capability cache D.1. Giá trị đã lưu
  nhưng không còn trong catalog vẫn được giữ và đánh dấu thay vì bị thay thế.
- Giữ schema `loraManager` dưới dạng deprecated để settings cũ và unknown field
  tiếp tục round-trip không mất dữ liệu.
- Regression test được viết thất bại trước khi triển khai. Kiểm chứng cuối:
  126/126 extension tests, core test, syntax check và ESLint tất cả file thay đổi
  đều pass. Lệnh lint toàn extension vẫn gặp 85 lỗi baseline trong các test
  legacy không thuộc patch này.
- Browser smoke trên SillyTavern thật xác nhận trạng thái offline hiển thị và
  khóa đủ 5 giá trị catalog đã lưu; DOM có 0 iframe, không có Asset Manager và
  không có nút Preflight. Explicit connect nhận ComfyUI 0.27.1 cùng catalog sống
  (3 model, 9 CLIP, 14 VAE, 250 LoRA, 63 sampler, 12 scheduler) và mở lại các
  lựa chọn từ cache dùng chung.
- P2-04D.2 hoàn thành. P2-04D.3 Inline Gallery & Fullscreen Viewer chưa bắt đầu
  trong milestone này.

### 2026-07-19 — P2-04D.3 Inline Gallery & Fullscreen Viewer

- Thay danh sách ảnh xếp dọc bằng một viewport chỉ render một ảnh active. Gallery
  có previous/next, counter, thumbnail rail, keyboard arrows và touch swipe ngang;
  portrait, landscape và square đều dùng `object-fit: contain`.
- Thêm `activeImageIndex` vào chính generation binding hiện có. Index được clamp
  khi ảnh bị thiếu hoặc settings cũ không có field, lưu qua `saveChat()` cùng
  ownership guard và được serialize theo từng binding để các lần bấm nhanh không
  ghi đè ngược thứ tự.
- Raw prompt chuyển thành disclosure đóng mặc định; actions quan trọng nằm ngay
  dưới viewport thay vì sau một cột ảnh chân dung dài.
- Click ảnh mở lightbox toàn viewport, khóa scroll nền, có fit, 100%, zoom bằng
  nút/wheel, pan bằng pointer, previous/next, mở/tải ảnh gốc và Escape để đóng.
- Tách rõ `Xóa ảnh hiện tại`, `Xóa tất cả ảnh` và `Xóa block`. Xóa một ảnh chỉ
  thay đổi media/index của binding đó; xóa ảnh cuối hoặc tất cả đưa binding về
  idle nhưng giữ prompt. Media SillyTavern chỉ bị cleanup sau commit thành công
  và khi không còn tham chiếu.
- Regression tests được viết fail trước khi triển khai, bao phủ normalize/move,
  round-trip index, fallback reload, swipe, xóa active/all, unknown fields và UI
  contract. Kiểm chứng cuối: 132/132 extension tests, core test, syntax check và
  ESLint tất cả file thay đổi đều pass.
- Browser UAT trên fixture phục vụ trực tiếp bởi SillyTavern xác nhận các case
  1/2/5 ảnh đều chỉ có một active image; thumbnail/click/arrow đổi đúng counter;
  raw prompt đóng; lightbox dùng đúng design-token scope, zoom 1.5× bật pan,
  arrow đổi ảnh, khóa scroll nền và Escape đóng sạch. Browser smoke đã phát hiện
  rồi giúp sửa lỗi lightbox ban đầu nằm ngoài scope `[data-ih46]`.
- Không chạy generation ComfyUI mới trong D.3 vì milestone chỉ thay presentation
  và metadata gallery; media persistence/generation pipeline không bị đổi.
- P2-04D.3 hoàn thành. P2-04D.4 Characters & LoRA Workflow Redesign chưa bắt đầu
  trong milestone này.

### 2026-07-19 — P2-04D.4 Characters & LoRA Workflow Redesign

- Thay bố cục ba cột chỉnh đồng thời bằng workflow chọn rõ một phạm vi
  `Nhân vật đang chọn` hoặc `Toàn cục`; chỉ editor của phạm vi hiện tại được
  hiển thị, còn preview vẫn dùng nhân vật được chọn làm ngữ cảnh resolve.
- Filename LoRA chuyển từ free text sang catalog của shared ComfyUI connection
  session. Trang không tự kết nối: offline giữ nguyên filename đã lưu trong
  select bị khóa và vô hiệu hóa `Thêm LoRA`; online chỉ cho chọn catalog thật.
- Filename legacy/mất khỏi capability cache được giữ nguyên và báo cảnh báo,
  không tự thay bằng lựa chọn gần giống. Catalog online rỗng cũng không tạo
  option giả.
- Basic editor chỉ giữ bật/tắt, filename, điều kiện áp dụng, Lorebook/entry khi
  trigger cần và model/CLIP strength. Priority, strategy, slot và node ID được
  chuyển vào disclosure `Nâng cao`; giới hạn LoRA toàn trang cũng nằm trong
  `Nâng cao trang`.
- Preview tiếp tục gọi trực tiếp `resolveLorasForCharacterKey`, cùng nguồn sự
  thật với generation; phần kỹ thuật của binding áp dụng được thu vào disclosure
  riêng, còn skipped/duplicate reason vẫn hiển thị rõ.
- Regression tests được viết fail trước khi triển khai, bao phủ offline, catalog
  live/empty, legacy filename và UI contract. Kiểm chứng cuối: 136/136 extension
  tests, core tests, router test, syntax check và ESLint các file thay đổi đều
  pass.
- Browser UAT trên fixture phục vụ trực tiếp bởi SillyTavern xác nhận online có
  đúng 3 LoRA, nút thêm hoạt động, đổi scope character/global đúng, technical
  fields chỉ xuất hiện sau khi mở `Nâng cao`; offline giữ hai filename đã lưu,
  khóa select và khóa nút thêm trong khi preview resolve không đổi.
- Không chạy generation ComfyUI ảnh thật trong D.4; parity generation/preview
  được giữ bằng shared resolver và regression tests, còn E2E ảnh thật thuộc
  P2-04D.7.
- P2-04D.4 hoàn thành. P2-04D.5 LLM Prompt Engine Two Modes chưa bắt đầu trong
  milestone này.

### 2026-07-19 — P2-04D.5 LLM Prompt Engine Two Modes

- Đổi nhãn navigation/page thành `LLM tạo prompt` và tách workflow thành bốn
  phần: cách soạn, nguồn ngữ cảnh, preview messages và kết nối LLM. Cấu hình API
  OpenAI-compatible nằm trong disclosure riêng, đóng mặc định, không còn trộn
  với editor prompt.
- Thêm hai mode authoring. `Prompt tổng` tiếp tục dùng nguyên `enginePrompt` và
  compiler legacy nên request cũ không đổi; template v46/v45 hiện hữu vẫn được
  giữ, áp dụng và lưu lại cả các field legacy không còn trình bày ở basic UI.
- `Preset` dùng ordered message blocks có name, role, enabled, content và context
  slot. Editor hỗ trợ thêm/xóa/đổi thứ tự, role system/user/assistant, bật/tắt và
  các slot Lorebook, lịch sử chat, cảnh mới nhất.
- Thêm importer/exporter preset OpenAI Settings của SillyTavern. Raw source
  document, top-level fields, prompt fields và prompt_order item fields lạ đều
  được merge-preserving khi export; cả biến thể enabled trực tiếp và biến thể
  dùng prompt_order đều được hỗ trợ. Context slot riêng của Image Helper được
  giữ trong extension metadata khi round-trip.
- Audit và kiểm chứng trực tiếp hai preset đang cài: `Preset_tao anh.json`
  (16 prompt) và `Tawa Remake 0.051.json` (68 prompt). Cả hai round-trip với 0
  top-level key mất và 0 prompt field mất; worldInfo before/after chỉ chèn một
  payload Lorebook đã phân giải để tránh duplicate context.
- Preview gọi chính `compilePromptAuthoringMessages` mà runtime
  `IndependentPromptEngine` dùng. Regression test xác nhận messages preview và
  request adapter bằng nhau byte-for-byte; block disabled bị loại, role/order
  giữ qua reload và engine không tự thêm cấu trúc Positive/Negative.
- Regression tests được viết fail trước khi triển khai. Kiểm chứng cuối:
  143/143 extension tests, core tests, router test, syntax check và ESLint các
  file thay đổi đều pass.
- Browser UAT trên fixture phục vụ trực tiếp bởi SillyTavern xác nhận Prompt tổng
  chỉ có một output contract, Preset render đúng 5 block/3 compiled messages,
  block disabled không rò vào preview, di chuyển block đổi đúng thứ tự, chuyển
  mode không reload tạo đúng 4 default blocks và connection disclosure vẫn đóng.
- Không gọi API LLM thật và không chạy generation ComfyUI ảnh thật trong D.5;
  các luồng live đó vẫn thuộc P2-04D.7.
- P2-04D.5 hoàn thành. P2-04D.6 Visual Consistency, Responsive, Accessibility
  chưa bắt đầu trong milestone này.

### 2026-07-19 — P2-04D.5a Compatibility + Generation Progress Hotfix

- Sửa mất/raw block của extension phụ thuộc sau khi Image Helper chèn prompt:
  `insertImgGenParagraphs` nay chèn theo offset vào source gốc và giữ byte-for-byte
  mọi whitespace, fenced HTML, Regex payload và block không thuộc IMG_GEN.
- Các commit chỉ thay hidden IMG_GEN/metadata gọi `updateMessageBlock` với
  `rerenderMessage: false`; Image Helper tự refresh panel của mình, không còn xóa
  DOM/iframe mà extension khác đã mount vào `.mes_text`.
- Giữ nguyên contract `/api/sd/comfy/generate` của SillyTavern core; thêm route
  riêng `/generate-stream` dùng ComfyUI WebSocket và NDJSON để relay sampler
  `value/max`, node, stage và kết quả ảnh.
- Nối progress callback qua ComfyUIClient → GenerationService → generation event;
  panel hiển thị phần trăm, progressbar và node đang chạy. Custom node không có
  `max` chỉ hiện stage/node, không tạo phần trăm giả.
- Regression được viết fail trước khi sửa. Kiểm chứng cuối: 149/149 extension
  tests pass; proxy integration thật với mock HTTP + WebSocket ComfyUI nhận 50%
  và ảnh kết quả; syntax check và ESLint các file thay đổi đều pass.
- Browser fixture phục vụ bởi SillyTavern xác nhận trạng thái `Đang tạo · 35%`,
  nhãn `Đang chạy KSampler`, thanh đúng độ rộng và ARIA min/now/max = 0/35/100.
- ComfyUI thật tại `127.0.0.1:8188` và SillyTavern tại `127.0.0.1:8000` đều
  online, nhưng server SillyTavern hiện hành khởi động trước patch; cần restart
  để nạp route mới trước khi chạy image E2E thật. D.6 vẫn chưa bắt đầu.

### 2026-07-19 — P2-04D.5b Content-scoped Panel Placement Hotfix

- Audit output `G:\PROJECT\Agent\krea2\ouput 4.txt` xác nhận cả ba IMG_GEN block
  đã nằm trong raw `<content>...</content>`; lỗi là direct block không có
  `afterParagraph`, khiến panel UI fallback xuống cuối toàn bộ `.mes_text`.
- Thêm source placement resolver suy ra đoạn ngay trước từng direct IMG_GEN,
  loại các block ảnh trước đó khỏi phép đếm và tạo text anchor từ paragraph gốc.
- Binder ưu tiên phần tử `<content>` và text anchor trước paragraph index; vì vậy
  panel được đặt sau đúng đoạn trong chính văn, trước các khối `meow_FM`, Emo,
  choices/status nằm ngoài content. Metadata cũ cũng được sửa vị trí khi reload,
  không cần migrate hoặc ghi lại chat.
- Nếu model đặt IMG_GEN ngay sau `</content>` và giữa chúng chỉ có whitespace,
  panel được neo về cuối content. Phản hồi không dùng content tag giữ nguyên
  fallback cũ để không ảnh hưởng preset khác.
- Kiểm chứng cuối: 153/153 extension tests, syntax check và ESLint pass. Browser
  fixture xác nhận thứ tự DOM `P → PANEL → P → PANEL → P`, hai panel đều là con
  của `<content>`, khối trạng thái vẫn nằm sau content.
- Đây là client-only hotfix; reload cứng trình duyệt là đủ để nạp placement mới.
  D.6 vẫn chưa bắt đầu.

### 2026-07-19 — P2-04D.5c Atomic Prompt Regeneration Hotfix

- Nút tạo prompt ảnh không còn chặn khi phản hồi đã có IMG_GEN block. Lần tạo
  mới dùng chính văn đã loại toàn bộ block cũ làm đầu vào và thay các block cũ
  bằng kết quả mới sau khi người dùng xác nhận preview.
- Việc loại block dùng offset parser và giữ nguyên từng byte ngoài wrapper
  IMG_GEN, nên HTML, `<content>`, khối phụ thuộc và whitespace của extension
  khác không bị dựng lại.
- Nếu gọi LLM lỗi hoặc người dùng đóng preview, phản hồi cũ không bị sửa. Block
  thiếu thẻ đóng vẫn fail-closed để tránh nuốt phần còn lại của phản hồi.
- Khi commit thay thế, binding/insertion map và media của block cũ được dọn;
  job/queue cũ cùng message/swipe/block được hủy để không ghi kết quả trễ vào
  metadata mới. Binding và unknown fields không liên quan vẫn được giữ.
- Kiểm chứng cuối: 157/157 extension tests, core tests, router tests, syntax
  check và ESLint các file thay đổi đều pass. Đây là client-only hotfix; reload
  cứng SillyTavern là đủ. D.6 vẫn chưa bắt đầu.

### 2026-07-20 — P2-04D.5d st-chatu8 Preset Import + Imported Resource CRUD

- Sửa importer preset để tự nhận diện cả OpenAI Settings `prompts[]` của
  SillyTavern và context profile `entries[]` của st-chatu8, gồm biến thể file
  bọc một hoặc nhiều profile theo tên.
- Giữ raw wrapper/profile/entry và field lạ khi export. File Krea2 thật 192 entry
  round-trip đủ 192/192 entry, không mất top-level key hoặc entry field.
- Compiler hỗ trợ `triggerMode=always|trigger`, triggerWords dạng OR,
  andTriggerWords là nhóm AND bổ sung, thay bốn biến context đã dùng trong file:
  `{{正文}}`, `{{上下文}}`, `{{世界书触发}}`, `{{用户需求}}`; biến không nhận diện
  vẫn được giữ nguyên.
- Thêm preset registry tương thích ngược với field `preset` cũ. Import thêm vào
  library thay vì ghi đè, có selector và icon tạo/nhập/sửa/xuất/xóa; message block
  chuyển sang hàng gọn có icon sửa/di chuyển/xóa và editor mở theo nhu cầu để
  preset hàng trăm entry vẫn dùng được.
- Chuẩn hóa workflow import/edit/delete sang cùng icon action có tooltip và
  aria-label. Quy tắc bắt buộc cho mọi tài nguyên import được ghi tại mục 9 của
  `P2_04D_UX_STABILIZATION_PLAN.md`.
- Regression được viết fail trước khi sửa. Kiểm chứng hiện tại: 160/160 extension
  tests pass; ESLint các file thay đổi pass. Browser UAT trên dialog SillyTavern
  thật đã import đúng file Krea2 192 entry, hiển thị 192 block, mọi icon action có
  `title`/`aria-label`, editor mở theo nhu cầu và preset vẫn còn đủ sau reload.
  P2-04D.5d hoàn tất.

### 2026-07-20 — P2-04D.5e st-chatu8 LLM Response Compatibility

- Bổ sung dialect tự nhận diện cho preset context `entries[]` có contract
  `<images>/<image>/<regex>/<prompts>`. Phần `<全局规划>`, `<Tag_think>` và
  reasoning không bao giờ được đưa vào IMG_GEN/ComfyUI.
- Mỗi `<image>` được chuyển thành một insertion riêng; `<regex>` được ánh xạ
  về đúng paragraph nguồn, `<scene_composition>` và `character_N` được ghép
  thành raw prompt, `<size>` được chuyển thành width/height override.
- Nếu response st-chatu8 thiếu khối `<images>` hoàn chỉnh (thường do Max tokens
  quá thấp), parser fail closed với lỗi hướng dẫn thay vì coi toàn bộ planning
  tiếng Trung là prompt ảnh.
- Hỗ trợ thêm `{@getvar::生图数量@}` qua trường “Số prompt ảnh” (1–8). Ba
  placeholder danh sách macro chưa có nguồn dữ liệu tương đương trong v46 được
  thay bằng rỗng để preset chọn nhánh nhân vật nguyên bản, không gửi token rác.
- Preset 192 entry đã lưu trước hotfix tự suy luận dialect khi reload, không cần
  import lại. Browser UAT xác nhận đủ 192 block, count placeholder được compile
  thành `1`, không còn placeholder đã biết. Kiểm chứng: 164/164 test pass và
  ESLint pass. Chưa gọi provider thật bằng request 57k ký tự trong lượt này để
  tránh chi phí ngoài ý muốn; cần một lần user acceptance tạo prompt sau reload.

### 2026-07-20 — P2-04D.5f st-chatu8 Runtime Request Dialog

- Khi preset active có `sourceFormat: st-chatu8-context`, nút “Tạo prompt ảnh”
  mở hộp yêu cầu theo từng lần chạy trước khi gọi LLM: số lượng prompt ảnh,
  góc nhìn mong muốn và yêu cầu phụ. Hủy hộp thoại không gọi provider và không
  thay nội dung chat.
- Số lượng được giới hạn 1–8 và nối vào `{@getvar::生图数量@}` cùng các alias
  `{{getvar::生图数量}}`/`{{生图数量}}`. Góc nhìn hỗ trợ nhóm biến `视角`; yêu
  cầu phụ và góc nhìn đồng thời được ghép có nhãn vào `{{用户需求}}` vì preset
  Krea2 thật không khai báo một getvar góc nhìn riêng.
- Ba giá trị trong tab LLM là mặc định được lưu tự động. Manual run có thể ghi
  đè chúng theo từng lần; automation không mở popup và dùng mặc định đã lưu.
- Kiểm thử trực tiếp file Krea2 192 entry xác nhận `targetImageCount=3`, góc
  nhìn và yêu cầu phụ đều xuất hiện trong compiled messages, không còn
  placeholder `生图数量`/`用户需求` chưa phân giải.
- Regression và browser UAT được viết/chạy trước khi chấp nhận milestone:
  167/167 extension tests pass, ESLint các file thay đổi pass; giao diện
  SillyTavern thật hiển thị đủ ba trường mặc định và popup runtime đủ ba ô.
  UAT bấm Hủy xác nhận popup đóng, nút trở lại trạng thái sẵn sàng và không gọi
  LLM ngoài ý muốn. P2-04D.5f hoàn tất.

### 2026-07-20 — P2-04D.5g Workflow UI Cleanup + Transport Prompt Additions

- Rút gọn phần Quản lý Workflow: bỏ tóm tắt “Sơ đồ node trực quan” và
  “Placeholder động” không thao tác được; vẫn giữ chọn/import/mở trình sửa node
  trực quan/xóa workflow.
- Thêm “Positive bổ sung” và “Negative bổ sung” trong Thông số sinh ảnh. Hai
  giá trị được lưu trong settings và chỉ ghép lúc tạo payload ComfyUI, không sửa
  raw block `[IMG_GEN]` trong chat.
- Thứ tự positive là global prefix → prompt ảnh → global suffix → positive bổ
  sung. Thứ tự negative là global negative prefix → negative của block (hoặc
  negative đã lưu) → negative bổ sung; các phần rỗng được bỏ và mỗi phần chỉ
  được nối một lần.
- Kiểm chứng: 171/171 extension tests pass, ESLint các file thay đổi pass.
  Browser UAT trên SillyTavern thật xác nhận hai textarea mới hiển thị, hai phần
  tóm tắt cũ không còn và mở tab vẫn ở trạng thái “Chưa kết nối” (không tự gọi
  ComfyUI). Chưa chạy một lượt tạo ảnh ComfyUI thật trong milestone này.

### 2026-07-19 — P2-03 v45 reader, dry-run, backup, apply và rollback

- Xác nhận nguồn cài đặt thật: `extension_settings.tavern_helper.script.scripts[*].data.config`, script “Trợ lý tạo ảnh - v45.1 (Tiếng Việt)”; reader xếp hạng theo tên, version, schema signature và ưu tiên registry hiện hành.
- Không thực thi hoặc parse script content; chỉ đọc `data.config` đã được Tavern Helper lưu. Vẫn hỗ trợ `TavernHelper.script.scriptsRepository` khi bản legacy có persisted config.
- Gỡ auto-migration cũ khỏi startup. Trang Nâng cao dùng quy trình hai bước dry-run → apply, hiển thị source path, từng thay đổi và mục bỏ qua trước khi ghi.
- Mapping thực tế bao gồm tag, automation/streaming/queue/retry, prompt preset/custom template, Independent LLM, timeout và Worldbook theo nhân vật/avatar; direct connector/video/UID entry chưa tương thích được ghi rõ là skipped.
- Migration merge vào settings v46 đang có, giữ unknown fields và profile/LoRA hiện hữu; fingerprint làm lần chạy sau trở thành no-op, không nhân đôi template/profile.
- API key/token v45 không được import, hiển thị hoặc ghi backup. Backup v46 cũng redacted; rollback lấy secret từ settings v46 hiện tại nên không làm mất credential.
- Apply dùng save settings có await khi SillyTavern cung cấp; save lỗi sẽ phục hồi snapshot trước apply và thử lưu rollback. Có nút khôi phục backup gần nhất.
- Kiểm chứng: 87/87 extension tests, core/router tests, ESLint các file thay đổi và syntax check pass. Browser fixture pass dry-run 20 thay đổi/3 skipped, apply giữ secret và backup sạch, rollback trả dữ liệu cũ.
- Chưa apply lên settings thật của người dùng; P2-04 mới là E2E tạo ảnh thật và user acceptance để quyết định tắt v45.

### 2026-07-19 — P2-02 Lorebook/context resolution diagnostics

- Thêm resolver read-only theo thứ tự cố định global → character card → profile; book trùng tên chỉ tải một lần nhưng vẫn giữ đầy đủ provenance nguồn.
- Phân giải context đến đúng `mesId`, hỗ trợ tên người nói trong group chat và giới hạn số message/entry theo settings.
- Hiển thị entry được dùng, entry/book bị bỏ qua và mã lý do ổn định cho disabled, thiếu key/content, duplicate source, lỗi tải và vượt giới hạn.
- Entry disabled không bao giờ bị tự bật hoặc ghi ngược; regex entry được bỏ qua có chủ ý để diagnostics không chạy biểu thức không tin cậy.
- Independent LLM nhận `[LOREBOOK_CONTEXT]` như một system message riêng; preflight summary chỉ đưa tên và số lượng, không rò nội dung private.
- Trang Prompt cho chọn Lorebook global/profile, hiển thị book gắn trên character card ở chế độ chỉ đọc và refresh diagnostics; chỉnh profile vẫn giữ unknown fields.
- Thêm fixture trình duyệt cô lập với global/character/profile, book lỗi và entry disabled. Kiểm chứng đạt 81/81 extension tests, core/router tests, ESLint các file thay đổi, syntax check và browser smoke/refresh pass.
- Chưa gọi Independent LLM thật và chưa chạy image E2E với ComfyUI; đây không phải bằng chứng generation thật.

### 2026-07-19 — P2-01 Character/LoRA UI đầy đủ

- Hoàn thiện editor cho profile nhân vật và LoRA toàn cục: enabled, trigger, priority, model/CLIP strength, strategy, slot và node ID.
- Thêm preview resolve theo nhân vật/chat đang chọn trước generation, hiển thị LoRA được áp dụng, conflict, warning và từng binding bị bỏ qua kèm lý do.
- Workflow patcher tôn trọng strategy riêng từng binding; node ID và slot số được gán đúng, existing-slot không tự rơi sang auto-insert.
- Sửa resolver để binding theo Lorebook không bị thu thập như binding character rồi enqueue trùng; binding luôn bật chỉ được thu thập một lần.
- Dedupe theo filename chuẩn hóa, giới hạn theo priority, profile disabled, missing filename, trigger mismatch và zero-strength đều có mã lý do ổn định.
- Thêm helper clone/merge khi chỉnh profile và binding để giữ unknown fields ở mọi cấp lồng.
- Thêm fixture trình duyệt cô lập cho form/preview; regression đạt 75/75 test cùng core/router, ESLint các file thay đổi và syntax check.

### 2026-07-19 — P1-06 MediaRepository, upload/cache và metadata migration

- Thêm MediaRepository dùng API nội bộ `/api/images/upload` và `/api/images/delete` của SillyTavern.
- Chuyển data URL ComfyUI thành `media[]` có ID ổn định, URL bền vững, MIME/format/storage; generation metadata mới không còn giữ base64 trong `images[]`.
- Tên file dựa trên media ID để cùng nội dung giữ cùng đường dẫn; cache trong vòng đời extension ngăn upload trùng.
- UI/panel đọc `media[]` trước và vẫn fallback `images[]` cho dữ liệu cũ.
- Migration hiện tại đọc cả `ih46_generation` và `ih46_generations`, chuẩn bị bất đồng bộ rồi mới apply sau ownership guard; rollback metadata nếu `saveChat()` lỗi.
- Migration tự chạy cho chat đang mở lúc init/chat switch, giữ nguyên unknown fields và không sửa dữ liệu Tavern Helper v45.
- API xóa fail-safe: không xóa URL ngoài và không xóa media khi chưa cung cấp đầy đủ danh sách message hoặc còn binding tham chiếu.
- Kiểm chứng: 69/69 extension tests, core/router tests, ESLint và syntax check pass; upload + delete thật với SillyTavern; browser panel đọc media ref mới. Chưa chạy generation E2E thật từ ComfyUI.

### 2026-07-19 — P1-05 Paragraph insertion và ChatImageBinder

- Dùng toàn bộ `insertions[]` từ Independent LLM, chèn block `[IMG_GEN]` sau đúng `after_paragraph` và giữ thứ tự khi nhiều ảnh cùng một đoạn.
- Giữ negative prompt và override từng block khi chuyển insertion thành text tương thích v45.1.
- Thêm `ih46_generations` để nhiều job/ảnh trong cùng message không ghi đè nhau, đồng thời vẫn duy trì `ih46_generation` cho dữ liệu cũ.
- Truyền `bindingId`, `afterParagraph` và `insertionIndex` qua queue, job lifecycle, persistence và event UI.
- ChatImageBinder render một panel riêng cho từng block dưới đúng paragraph; retry/cancel nhắm đúng binding và panel được gắn lại sau khi message rerender.
- Cập nhật cả `message.mes` và swipe hiện tại, rollback khi save lỗi, kiểm tra ownership trước/sau Independent LLM và save.
- Kiểm chứng: 62/62 extension tests, core tests, ESLint và syntax check pass; browser fixture xác nhận 3 panel ở đúng paragraph và đúng thứ tự. Chưa chạy E2E thật với Independent LLM + ComfyUI.

### 2026-07-19 — P1-04 Streaming block detector và debounce

- Nối `GENERATION_STARTED`, `STREAM_TOKEN_RECEIVED`, `GENERATION_STOPPED` và `GENERATION_ENDED` của SillyTavern.
- Parse snapshot streaming tích lũy, nhận tag bị chia giữa token và chỉ enqueue block có end tag hoàn chỉnh.
- Dedupe theo generation/chat/message/swipe/block; token văn xuôi sau block không khởi động lại debounce.
- Reset detector khi generation, chat, message hoặc swipe đổi; `[no_gen]` và block incomplete không vào queue.
- Thêm append-only ownership cho job streaming: cho phép tin nhắn nối thêm token nhưng fail-closed khi phần nguồn cũ bị sửa.
- Bật lại control streaming và thêm `streamingDebounceMs` trong trang Tự động hóa.
- Kiểm chứng: 53/53 extension tests, ESLint và syntax check pass. Chưa chạy ComfyUI image E2E giữa một câu trả lời streaming thật.

### 2026-07-19 — P1-03 Independent LLM adapter và response parser

- Tách OpenAI-compatible adapter khỏi `index.js`.
- Chuẩn hóa endpoint, timeout, cancel, HTTP/network error và nhiều dạng payload phản hồi tương thích v45.1.
- Thêm parser `insertions[]`, `after_paragraph`, JSON code fence, `[IMG_GEN]` extraction, JSON lỗi fail-closed và plain-text fallback.
- Context builder chỉ lấy history trước tin nhắn hiện tại, bỏ block ảnh cũ và đánh số paragraph `[P1]`, `[P2]` cho latest scene.
- Nối job cancellation vào request LLM và lưu `promptSource`/`insertionCount` trong generation metadata.
- Trang Prompt dùng chung adapter và bổ sung `Top P`, `Timeout`.
- Kiểm chứng: 47/47 extension tests, ESLint, syntax check và browser settings smoke test pass. Chưa gọi API LLM thật và chưa chạy ComfyUI image E2E.
