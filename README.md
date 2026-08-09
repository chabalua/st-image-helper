# Image Helper for SillyTavern

Image Helper là extension kể chuyện bằng hình ảnh cho SillyTavern. Nó đọc ngữ cảnh chat, Character Card, Lorebook, Character Memory đã duyệt và scene nhiều nhân vật, sau đó chạy active ComfyUI workflow và lưu ảnh về đúng message/swipe.

## Trạng thái

Đây vẫn là bản **Beta đang được ổn định hóa**, chưa phải release Stable. Contract test hiện đã bao phủ parser, prompt, workflow, character memory, multi-character, ownership, persistence, progress và portable ComfyUI transport. Clean-install E2E, upgrade E2E và browser acceptance vẫn là cổng bắt buộc trước Stable.

## Yêu cầu

- SillyTavern có route ComfyUI chuẩn tại `/api/sd/comfy/*`.
- ComfyUI đang chạy và người dùng biết URL kết nối.
- Workflow được export ở API format và các node/model/input của workflow có trên ComfyUI đích.

Route mở rộng `capabilities` và `generate-stream` là tùy chọn. Khi không có, extension tự dùng route stock; tạo ảnh cơ bản vẫn hoạt động nhưng progress chi tiết và server-side cancel không được bảo đảm.

## Cài đặt phát triển

Đặt thư mục này trong:

```text
SillyTavern/public/scripts/extensions/third-party/image-helper-v46
```

Không cần sửa core SillyTavern cho đường chạy stock. Không commit `settings.json`, credential, media người dùng hoặc model vào repo extension.

## Kiểm chứng

Yêu cầu Node.js 20.19 trở lên cho bộ công cụ kiểm chứng:

```powershell
npm.cmd ci
npm.cmd run verify
```

`npm run verify` chạy toàn bộ `tests/*.test.js`, syntax check và production lint. Hai test của enhanced proxy chỉ chạy khi repo nằm trong một checkout SillyTavern đầy đủ; checkout extension độc lập sẽ skip chúng với lý do rõ ràng.

## Dữ liệu và an toàn

- Active workflow là graph chạy thật; UI không được tạo nguồn cấu hình cạnh tranh.
- Job chỉ được ghi về message/swipe mà nó sở hữu.
- Character Memory `draft` không được đưa vào prompt; chỉ dữ liệu `approved` được dùng.
- Export settings loại credential, nhưng bản Beta hiện tại vẫn có thể chứa credential cũ trong SillyTavern extension settings. Không chia sẻ file settings thô.
- Không tự tải model, đổi provider/login, gửi job trả phí hoặc publish release.

## Tài liệu dự án

- `PRODUCT_GOAL.md`: hợp đồng mục tiêu Stable.
- `PROJECT_STATE.md`: checkpoint và bằng chứng hiện tại.
- `G1_ARCHITECTURE_GAP_MATRIX.md`: kiến trúc đích, khoảng cách và thứ tự ưu tiên.
- `DECISIONS.md`: các quyết định sản phẩm/kiến trúc đã chốt.
- `NEXT_TASKS.md`: lát cắt đang thực hiện.

## License

Chưa chọn license phát hành. `package.json` cố ý để `UNLICENSED` cho đến khi chủ dự án quyết định license phù hợp; đây là một cổng release còn mở.
