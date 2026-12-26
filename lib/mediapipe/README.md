# lib/mediapipe — MediaPipe Tasks Vision, shared by js/photofx.js (배경 바꾸기) and js/gesture.js

See also VERSION.txt and MODELS.txt (gesture_recognizer.task belongs to js/gesture.js). The rows below are the files photofx uses.

photofx loads them only when someone opens 배경 바꾸기 in the editor (dynamic `import()`); never on start-up, never precached by sw.js
(the service worker caches these files cache-first after their first use, so the feature then works offline).
Nothing here talks to a server: images are processed in the browser, no request leaves the device.

| File | From | Version | Size | SHA-256 |
|---|---|---|---|---|
| vision_bundle.mjs | npm `@mediapipe/tasks-vision` (vision_bundle.mjs) | 0.10.35 | 137 KB | 55d7ab624fbb70dcc5adc4ae6d7ea9cfcb569139d3dbfbf2b1deafcb966bc0fe |
| wasm/vision_wasm_internal.js | same package, wasm/ | 0.10.35 | 322 KB | e7fd9858e8e8f221d9b96eddc11f8e077f263e0b7bbd79d3cbe882b134274f8c |
| wasm/vision_wasm_internal.wasm | same package, wasm/ | 0.10.35 | 11.2 MB (≈3.3 MB gzip) | 6a5c64584c2ab61c763b6e204afbdbc7ce1caf7f5216187322bca8df94f646bc |
| selfie_segmenter.tflite | https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite (MediaPipe Selfie Segmenter, square 256×256, float16; label "selfie") | downloaded 2026-12-26 | 244 KB | 191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b |

Licence: Apache License 2.0 (LICENSE in this folder) — `@mediapipe/tasks-vision` (package.json "license": "Apache-2.0") and
the MediaPipe selfie segmenter model (Apache-2.0 per Google's MediaPipe model card). Files are unmodified copies.

Why 0.10.35 and not the newest 1.x: from 1.0.0 the Tasks bundle sends usage metrics to Google
(`odml.pa.googleapis.com/v1/log`, see its NOTICE). 0.10.35 has no such call, which keeps the app free of
third-party runtime hosts. Only the SIMD build is shipped: browsers without WebAssembly SIMD (Safari < 16.4,
Chrome < 91) would ask for `vision_wasm_nosimd_internal.*`, which is not here, so 배경 바꾸기 says it can't run on
that device and everything else keeps working.

Updating: `npm pack @mediapipe/tasks-vision@<ver>`, copy the three files above, check the bundle for any
`googleapis.com` URL (`grep -o 'https://[a-z.]*googleapis[^"]*' vision_bundle.mjs`), update this table.
