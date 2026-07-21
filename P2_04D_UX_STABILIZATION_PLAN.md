# Image Helper v46 — P2-04D UX Stabilization Plan

## 1. Mục đích tài liệu

Đây là tài liệu handoff cho một session Codex mới tiếp tục hoàn thiện extension đang cài thật tại:

`G:\pinokio\api\sillytavern.git\app\public\scripts\extensions\third-party\image-helper-v46`

Không tạo extension khác và không làm trong `Project Silly Tavern 2`.

Mục tiêu của P2-04D là sửa lại luồng sử dụng và giao diện sau khi các chức năng lõi v46 đã hoạt động: kết nối ComfyUI, quản lý workflow, LLM tạo prompt, IMG_GEN card, generation thật và persistence.

## 2. Trạng thái đã xác minh trước P2-04D

- v45 đã được người dùng tắt; v46 là owner duy nhất của IMG_GEN.
- Parser, queue, manual prompt creation, raw IMG_GEN insertion, card CRUD và ComfyUI generation thật đã từng pass.
- Raw `[IMG_GEN]...[/IMG_GEN]` được giữ trong source nhưng ẩn khỏi nội dung chat đã render.
- Workflow có visual node editor, zoom/pan, lưu layout và xóa workflow import.
- Gallery hiện vẫn render tất cả ảnh theo chiều dọc.
- Tab ComfyUI hiện tự ping và lấy capability mỗi lần được mount.
- LoRA Manager hiện chỉ là iframe/link tạm và không phải tích hợp quản lý LoRA thật.
- Preflight đang xuất hiện cả trong trang Workflow và trong pipeline runtime.
- Trang Characters & LoRA phơi quá nhiều trường kỹ thuật cùng lúc.
- Trang Prompt hiện trộn kết nối LLM, engine prompt, template và Lorebook.

Không coi các kết quả test cũ là bằng chứng hiện tại. Session mới phải chạy lại test/lint sau mỗi milestone.

## 3. Kết luận kiến trúc bắt buộc

### 3.1 Kết nối ComfyUI

Phải có một session kết nối dùng chung cho toàn extension:

`unknown -> connecting -> ready | error`

Quy tắc:

- Mở extension hoặc chuyển tab không được phát request mạng tới ComfyUI.
- Chỉ kết nối khi người dùng bấm `Kết nối ComfyUI`.
- Một lần xác nhận gồm ping và lấy capability.
- Trạng thái và capability cache được dùng chung giữa Tổng quan, Workflow và Characters & LoRA.
- Đóng rồi mở lại dialog trong cùng trang SillyTavern vẫn giữ trạng thái đã xác nhận.
- Reload toàn bộ SillyTavern đưa trạng thái về `unknown`; không tin một cờ `connected=true` đã persist.
- Đổi URL, port hoặc auth phải invalidate connection session.
- Không retry âm thầm. Khi không có ComfyUI, hiển thị một lỗi rõ ràng và nút thử lại.
- Nếu generation request thất bại do kết nối, chuyển trạng thái dùng chung sang `error`.

### 3.2 Preflight

- Gỡ nút/card Preflight khỏi trang ComfyUI & Workflow.
- Không xóa `GenerationService.preflight()` hoặc validation trước generation.
- Visual editor không thay thế được runtime validation cho placeholder, model, custom node và workflow sau khi patch LoRA.
- Diagnostics thủ công chỉ đặt trong `Nâng cao & Chẩn đoán`.

### 3.3 LoRA Manager

- Xóa iframe, link manager và directory hint khỏi UI bình thường.
- Không xóa thô các field settings cũ; giữ để backward compatibility và đánh dấu deprecated.
- Chỉ gọi là quản lý LoRA khi extension dùng trực tiếp catalog/capability thật của ComfyUI.
- Khi chưa kết nối, không dựng danh sách LoRA giả và không cho tạo binding mới từ catalog rỗng.

### 3.4 Gallery

- Một card chỉ hiển thị một ảnh active tại một thời điểm.
- Không xếp ảnh thứ hai trở đi theo chiều dọc.
- Có previous/next, counter, thumbnail, swipe và keyboard arrows.
- Click ảnh mở lightbox toàn viewport của trang web.
- Lightbox có fit, 100%, zoom, pan, Escape để đóng và mở/tải ảnh gốc.
- Raw prompt thu gọn mặc định để không chiếm phần lớn card.
- Phân biệt `Xóa ảnh hiện tại` và `Xóa tất cả ảnh`; không dùng nhãn mơ hồ.

### 3.5 Characters & LoRA

Luồng cơ bản phải theo công việc người dùng:

1. Chọn phạm vi toàn cục hoặc nhân vật.
2. Thêm LoRA.
3. Chọn filename từ catalog ComfyUI thật.
4. Chọn điều kiện áp dụng.
5. Chỉnh model/CLIP strength.
6. Xem preview LoRA cuối cùng.

Các trường priority, strategy, slot và node ID phải nằm trong phần `Nâng cao`.

### 3.6 LLM tạo prompt

Đổi tên tab `Prompt & Lorebook` thành `LLM tạo prompt`.

Trang mới có hai mode:

- `Prompt tổng`: một engine/system prompt lớn, tương thích dữ liệu hiện có.
- `Preset kiểu SillyTavern`: danh sách block có tên, role, enabled, thứ tự và nội dung; hỗ trợ các slot động cho Lorebook/context, chat history, cảnh mới nhất và output contract.

Mode preset chỉ được coi là hoàn thành sau khi đối chiếu schema preset SillyTavern đang cài thật và có round-trip import/edit/save/reload mà không làm mất unknown fields.

Lorebook trở thành mục `Nguồn ngữ cảnh`, không còn là danh tính của tab.

## 4. Thứ tự milestone

### P2-04D.1 — Shared ComfyUI Connection Session

Phạm vi:

- Thêm connection service/store sống suốt vòng đời trang SillyTavern.
- Di chuyển ping/capability fetch khỏi local state của từng page.
- Overview và ComfyUI dùng chung status component/state.
- Cache models, CLIP, VAE, LoRA, sampler, scheduler và limits.
- Invalidate cache theo fingerprint URL/auth.
- Không thay đổi generation workflow ngoài việc báo lại lỗi connection cho session state.

Tiêu chí nghiệm thu:

- Mở/đóng extension 5 lần: 0 request ping/capability tự động.
- Chuyển qua lại các tab: 0 reconnect.
- Bấm kết nối một lần: đúng một chuỗi ping + capability.
- Overview và ComfyUI hiển thị cùng kết quả.
- URL/auth thay đổi: status trở về chưa xác nhận.
- Offline: một lỗi tiếng Việt rõ ràng, không retry loop.

Chỉ bắt đầu D.2 sau khi D.1 có unit test và browser smoke pass.

### P2-04D.2 — ComfyUI & Workflow Simplification

Phạm vi:

- Xóa auto `loadResources()` khi page mount.
- Xóa LoRA Manager iframe/link/directory field khỏi page.
- Xóa manual Preflight khỏi workflow card.
- Giữ runtime preflight và Advanced diagnostics.
- Dùng capability cache từ D.1 để render generation controls.
- Khi disconnected, giữ và hiển thị giá trị đã lưu nhưng khóa các lựa chọn phụ thuộc catalog với CTA kết nối.

Tiêu chí nghiệm thu:

- DOM không còn iframe LoRA Manager.
- Trang Workflow không có nút Preflight.
- Workflow lỗi/unresolved placeholder vẫn bị chặn trước generation.
- Settings cũ có `loraManager` vẫn load/save mà không mất dữ liệu.

### P2-04D.3 — Inline Gallery & Fullscreen Viewer

Phạm vi:

- Thêm `activeIndex` và gallery controller cho `InlinePanel`.
- Một image viewport, navigation, counter và thumbnail rail.
- Touch swipe và keyboard navigation.
- Fullscreen lightbox có zoom/pan/fit/actual size.
- Thu gọn raw prompt mặc định.
- Đưa action quan trọng tới vị trí không cần cuộn hết ảnh chân dung.
- Xây semantics xóa ảnh hiện tại/xóa tất cả và bảo toàn ownership guard.

Tiêu chí nghiệm thu:

- Các ca 1, 2, 5 ảnh portrait/landscape không xếp dọc.
- Previous/next, thumbnail, swipe và arrow keys đổi đúng active image.
- Lightbox không làm scroll nền và Escape đóng được.
- Reload chat giữ đúng danh sách ảnh và active image có fallback hợp lệ.
- Xóa ảnh không xóa nhầm media của block/message khác.

### P2-04D.4 — Characters & LoRA Workflow Redesign

Phạm vi:

- Dùng catalog LoRA từ shared connection session.
- Tách scope toàn cục/nhân vật rõ ràng.
- Basic editor chỉ hiển thị LoRA, trigger và strength.
- Technical target fields nằm trong Advanced disclosure.
- Giữ resolver/preview hiện có làm nguồn sự thật.
- Existing filename lạ hoặc mất khỏi catalog vẫn được giữ và báo cảnh báo.

Tiêu chí nghiệm thu:

- Người dùng thêm LoRA thông thường mà không cần biết node ID hoặc slot.
- Không kết nối ComfyUI thì không tạo lựa chọn catalog giả.
- Binding cũ round-trip không mất target/trigger/unknown fields.
- Preview và generation áp dụng cùng một kết quả resolve.

### P2-04D.5 — LLM Prompt Engine Two Modes

Phạm vi:

- Đổi nav/page label thành `LLM tạo prompt`.
- Tách connection settings khỏi prompt authoring.
- Mode Prompt tổng dùng `enginePrompt` hiện có.
- Thiết kế schema mode Preset sau khi audit preset SillyTavern thật.
- Editor ordered message blocks có role/enabled/content.
- Thêm dynamic context slots và compiled-message preview.
- Chuyển Lorebook vào `Nguồn ngữ cảnh`.
- Migrate template v46/v45 hiện hữu theo hướng không phá dữ liệu.

Tiêu chí nghiệm thu:

- Mode Prompt tổng tạo output giống hành vi trước thay đổi.
- Mode Preset giữ đúng role/order/enabled sau reload.
- Import/export preset thật round-trip không mất unknown fields.
- Engine không tự thêm Positive/Negative; cấu trúc do engine prompt/preset quyết định.
- Preview messages khớp request thực gửi tới LLM.

### P2-04D.6 — Visual Consistency, Responsive, Accessibility

Phạm vi:

- Chuẩn hóa button hierarchy, card spacing, form widths và empty/error/loading states.
- Thay alert/confirm rời rạc bằng dialog/toast dùng chung.
- Loại bỏ nested scroll và chiều cao hard-code không cần thiết.
- Chuẩn hóa thuật ngữ tiếng Việt; technical English chỉ nằm trong Advanced.
- Kiểm tra sidebar/dialog ở desktop hẹp và mobile width.
- Bổ sung focus state, accessible names và keyboard flow.
- Footer autosave phải phản ánh trạng thái lưu thật thay vì timer trình bày.

### P2-04D.7 — Regression and Real UAT Gate

Phải kiểm tra:

- Request count khi mở dialog/chuyển tab.
- ComfyUI online/offline/đổi URL.
- Capability model, CLIP, VAE, LoRA, sampler, scheduler và numeric limits.
- Workflow import/edit/save/delete/reload.
- Gallery 1/2/5 ảnh và lightbox.
- Character + Lorebook + LoRA trong một generation thật.
- Cả hai mode LLM.
- Manual, auto, streaming và multi-block.
- Retry, cancel, chat switch, swipe và reload persistence.
- Không xuất hiện raw IMG_GEN trong chính văn.
- Không xuất hiện panel Regex Gallery trùng.
- Không làm mất v45 migration data, unknown settings/workflow/character fields.

Chỉ đóng P2-04 sau khi D.7 pass và người dùng xác nhận luồng UI mới dễ hiểu.

## 5. File cần đọc trước khi sửa

- `V46_COMPLETION_ROADMAP.md`
- `ui/app-shell.js`
- `ui/pages/overview.js`
- `ui/pages/comfyui.js`
- `ui/pages/characters.js`
- `ui/pages/prompt.js`
- `ui/pages/advanced.js`
- `ui/inline-panel.js`
- `ui/components/inline-image-panel.js`
- `lib/comfyui-client.js`
- `lib/generation-service.js`
- `lib/independent-prompt-engine.js`
- `lib/lora-binding-service.js`
- `lib/schema.js`
- `lib/store.js`
- `style.css`

Kiểm tra source/server proxy liên quan ở repo root trước khi thay đổi contract `/api/sd/comfy`.

## 6. Nguyên tắc triển khai

- Chỉ làm một milestone con mỗi lượt; không gộp D.1–D.5 trong một patch lớn.
- Viết regression test thất bại trước khi sửa bug có thể test tự động.
- Không sửa hoặc bật lại v45.
- Không xóa settings cũ chỉ vì UI không còn dùng; deprecate và migrate an toàn.
- Không làm mất unknown workflow node/input/metadata.
- Không tự chỉnh character card hoặc Lorebook của người dùng trong UAT.
- Dùng chat/fixture thử riêng cho generation thật và dọn media thử sau khi xác minh.
- Không đụng các thay đổi ngoài extension trong worktree SillyTavern.
- Extension nằm trong third-party/ignored path; luôn báo chính xác file đã sửa thay vì dựa riêng vào `git status`.
- Sau mỗi milestone cập nhật `V46_COMPLETION_ROADMAP.md` với trạng thái, test và phần chưa live-validated.

## 7. Kiểm chứng tối thiểu sau mỗi milestone

Từ repo root:

`G:\pinokio\api\sillytavern.git\app`

Chạy test extension theo script hiện có trong package/test setup. Nếu không có script tổng riêng, xác định lại bằng `package.json` và thư mục `image-helper-v46/tests` trước khi chạy; không đoán số lượng test cũ.

Ngoài ra:

- Chạy syntax check cho các file JavaScript thay đổi.
- Chạy ESLint đúng các file thay đổi bằng binary/config của repo.
- Chạy browser smoke trên SillyTavern `http://127.0.0.1:8000`.
- Chỉ tuyên bố ComfyUI E2E pass sau khi thấy request thật, output ảnh thật, persistence và queue trở về rỗng.

## 8. Nhiệm vụ đầu tiên cho session mới

Thực hiện duy nhất `P2-04D.1 — Shared ComfyUI Connection Session`:

1. Audit toàn bộ call site `ping()`, `getCapabilities()` và page lifecycle.
2. Viết test chứng minh mở page không gọi mạng và trạng thái được chia sẻ.
3. Thiết kế service/store session không persist cờ connected.
4. Nối Overview và ComfyUI vào cùng state.
5. Invalidate khi cấu hình connection thay đổi.
6. Kiểm tra offline/online và request count trong browser.
7. Chạy test/lint/smoke.
8. Cập nhật roadmap, ghi rõ D.1 hoàn thành hay còn blocker.

Không bắt đầu D.2 trong cùng lượt nếu D.1 chưa pass đầy đủ.

## 9. Quy tắc CRUD cho mọi tài nguyên được import

Áp dụng cho preset LLM, workflow và mọi loại file import bổ sung về sau:

- Import phải **thêm** tài nguyên vào registry và chọn nó; không âm thầm ghi đè tài nguyên đang dùng.
- Mỗi registry phải có selector/list để người dùng biết file nào đang tồn tại và file nào đang active.
- Thanh thao tác chuẩn bắt buộc có nút icon với tooltip và accessible name:
  - `+` tạo tài nguyên mới;
  - `file-import` nhập thêm file;
  - `pen` chỉnh sửa tài nguyên đang chọn;
  - `trash` xóa tài nguyên đang chọn;
  - `file-export` xuất lại khi định dạng hỗ trợ round-trip.
- Nút chỉ có icon vẫn phải có `title` và `aria-label` tiếng Việt; không dùng icon không có mô tả.
- Xóa phải xác nhận, xóa key thật khỏi registry và chọn fallback xác định. Tài nguyên bundled/protected phải khóa nút xóa và giải thích lý do.
- Import/export phải giữ raw source document và unknown fields nếu định dạng cho phép.
- Tên file nguồn, định dạng nguồn và số item phải được hiển thị gần editor.
- Registry không được rơi vào trạng thái không thể sửa: nếu xóa item cuối, tạo một tài nguyên trống an toàn.
- Mỗi loại tài nguyên import mới phải có regression test cho add/select/edit/delete/reload và round-trip trước khi được coi là hoàn thành.
