# P2-04 — Cổng A Real E2E Report

Ngày chạy: 2026-07-19  
Trạng thái: **Đang thực hiện — live generation, capability discovery và external LLM UAT pass; chờ người dùng nghiệm thu và các ca parity còn lại**

## Runtime đã kiểm chứng

- SillyTavern: `http://127.0.0.1:8000` — HTTP 200.
- ComfyUI: `http://127.0.0.1:8188` — version `0.27.1`.
- GPU: NVIDIA GeForce RTX 3060, 12 GB VRAM.
- Capability proxy của v46 đọc trực tiếp `/object_info` + `/system_stats`:
  - 3 diffusion model (UNet), 9 CLIP, 14 VAE, 250 LoRA.
  - 63 sampler, 12 scheduler, 32 CLIP type.
  - Giới hạn sống: Width/Height 16–16384 step 8; Steps 1–10000;
    CFG 0–100 step 0.1; Denoise 0–1 step 0.01; Batch 1–4096.
- Workflow: `Anima API Minimal`, API format, 9 node.
- Model/node bắt buộc đều có:
  - `anima-base-v1.0.safetensors`
  - `qwen_3_06b_base.safetensors`
  - `qwen_image_vae.safetensors`
  - `UNETLoader`, `CLIPLoader`, `VAELoader`, `KSampler`, `VAEDecode`, `SaveImage`
- E2E profile: 512×512, 4 steps, batch 1, sampler `euler`, scheduler `simple`.
- Prompt được đọc từ `tests/fixtures/v45.1-img-gen-message.txt`; harness không tự viết lại prompt.

## Kết quả

| Kịch bản | Kết quả | Bằng chứng |
|---|---|---|
| Manual | Pass | 1 proxy request → 1 PNG → upload SillyTavern media URL đọc được |
| Auto multi-block | Pass | 2 block → 2 request thật, đúng thứ tự `0 → 1`, cả hai `ready` |
| Streaming | Pass sau fix | Tag bị chia theo chunk 7 ký tự, chỉ phát 1 block → 1 ảnh thật |
| Retry | Pass | Model không tồn tại bị ComfyUI từ chối; attempt kế dùng model hợp lệ trả ảnh |
| Cancel | Pass | AbortSignal đóng proxy request, không upload/persist; queue sau đó `0 running / 0 pending` |
| Reload media | Pass | 3 media URL tạo trước reload vẫn đọc được sau khi tải lại fixture |
| Ownership | Pass | Chat switch, swipe change và delete đều fail-closed trước `saveChat` |
| Cleanup media | Pass | Xóa 5 bản media test trong SillyTavern; URL cũ không còn phục vụ file |
| ComfyUI capabilities | Pass | v46 → SillyTavern proxy → ComfyUI trả version/GPU, đầy đủ asset list và numeric limits |
| External LLM models | Pass | Nút v46 đọc 27 model thật từ `/v1/models`, không lưu đè model trống |
| External LLM completion | Pass | Nút v46 gọi `gemini-2.5-pro`, nhận `OK`, 8 token, khoảng 3.4 giây |
| Regex duplicate owner | Pass ở regression | Chỉ iframe Gallery có marker `imgpb-*` bị ẩn; các iframe Regex khác được giữ |

## Live-chat UAT qua `index.js`

UAT được chạy trong một chat thử riêng, không sửa các chat đã có:

- Character: `Phệ âm thao thể`.
- Chat ID: `Phệ âm thao thể - 2026-07-19@14h54m30s000ms`.
- Source message: fixture tương thích v45.1, một block `[IMG_GEN]` hoàn chỉnh.
- Tham số thực: 768×1024, 12 steps, CFG 3.5, seed 12345,
  sampler `euler`, scheduler `simple`, batch 1.
- ComfyUI prompt ID: `57eca589-d46e-466f-a9ac-f7307ba7cd0e`.
- ComfyUI output: `ComfyUI_00434_.png`, trạng thái `success/completed`.
- SillyTavern media:
  `/user/images/Image Helper v46/ih46_media_2o0zduzxt3pl.png`,
  PNG 621,935 byte.
- Message `mesId=1` được lưu với `state=ready`, `promptSource=img-gen-block`,
  preflight hợp lệ và metadata workflow đã patch.
- Panel chat chuyển `Đang tạo (0/1) → Hoàn tất (1)` và hiển thị đúng một ảnh.
- Reload toàn trang rồi mở lại đúng chat vẫn hiển thị cùng media URL và trạng thái hoàn tất.
- Sau UAT, ComfyUI queue là `0 running / 0 pending`.
- Cấu hình test đã được trả về `automation.enabled=false` và
  `streamingGeneration=false`.

Một lần gửi nhầm vào chat mặc định sau reload bị ownership guard hủy trước khi
ghi ảnh vào chat. ComfyUI ghi prompt đó là `execution_interrupted`; đây là bằng
chứng fail-closed, không được tính là generation thành công.

## Lỗi production tìm thấy và đã sửa

1. `StreamingImgGenDetector` lưu trực tiếp `setTimeout` rồi gọi như một method.
   Browser ném `Illegal invocation`, trong khi unit test dùng fake timer nên không
   phát hiện. Default timer hiện gọi qua
   `globalThis.setTimeout/globalThis.clearTimeout`; có regression test xác nhận
   receiver đúng trong môi trường browser-like.
2. SillyTavern `/api/sd/comfy/ping` trả plain text `OK`, nhưng
   `ComfyUIClient._post()` luôn parse JSON nên UI báo sai “Lỗi kết nối” dù HTTP
   200. Ping hiện đọc text, các endpoint dữ liệu vẫn đọc JSON; request headers
   được inject từ context SillyTavern. Regression test chặn việc parse JSON ở
   ping và xác nhận đường import request-header thực sự trỏ tới
   `public/script.js`.
3. `window.fetch` của external LLM bị lưu rồi gọi với receiver là adapter, khiến
   browser ném `Illegal invocation`; Node test không phát hiện. Adapter hiện bind
   fetch với `globalThis`, có regression test mô phỏng native browser receiver.
4. Trang ComfyUI trước đây hard-code giới hạn input, không có endpoint CLIP/LoRA
   và để CLIP rỗng. Route `/api/sd/comfy/capabilities` mới lấy dữ liệu qua proxy
   SillyTavern để không phụ thuộc CORS của ComfyUI.
5. Cửa sổ thứ hai không do Regex `Lọc ngữ cảnh [IMG_GEN]` (entry này
   `promptOnly=true`, replacement rỗng). Chủ UI cũ là Regex Gallery
   `Regex tạo ảnh (Nâng cấp V4 - Gallery) - [IMG_GEN]`, nhận diện bằng
   `imgpb-details-container`/`imgpb-main-image`. Khi message đã có binding v46,
   observer chỉ gỡ iframe Gallery cũ và không đụng iframe status/Regex khác.

## Regression

- Extension tests: **94/94 pass**.
- Core tests: pass.
- Router tests: pass.
- ESLint các file thay đổi: pass.
- Syntax check: pass.

## Chưa đủ để đóng Cổng A

- Đã xác nhận lifecycle, `saveChat()`, message binding và reload trên chat thật,
  nhưng ca UAT này chưa có character profile, Lorebook hoặc LoRA được cấu hình.
- Chưa chạy shadow comparison khi v45 và v46 cùng quan sát một câu trả lời.
- Guard chống panel Regex trùng đã có unit/regression test và chat reload hiện
  chỉ còn một panel v46; chưa bật cưỡng bức lại Regex Gallery trên settings thật
  để chạy một lượt sinh ảnh mới vì entry hiện đang `disabled=true`.
- Chưa chạy toàn bộ manual/auto/streaming/multi-block/retry/cancel/swipe/delete/chat
  switch trong UI chat thật; các ca này mới pass ở real-backend harness.
- Chưa có user acceptance để tắt v45.

Vì vậy chưa được tuyên bố “ngang v45.1” và chưa chuyển sang P3-01.

## Test output còn lại trong ComfyUI

Các bản upload vào SillyTavern đã được xóa. Năm output gốc của đúng seed E2E vẫn nằm
trong ComfyUI để làm bằng chứng:

- `ComfyUI_00429_.png` — seed 10001
- `ComfyUI_00430_.png` — seed 20001
- `ComfyUI_00431_.png` — seed 20002
- `ComfyUI_00432_.png` — seed 30001
- `ComfyUI_00433_.png` — seed 40002
- `ComfyUI_00434_.png` — seed 12345, live-chat UAT

Cancel seed 50001 có history state `error` và không có output.
