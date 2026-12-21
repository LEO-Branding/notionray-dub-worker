#!/usr/bin/env bash
# Manual smoke test of the local TTS path against the RUNNING stack (after `docker compose up -d`):
# VieNeu /health -> one Vietnamese sentence through the worker's own client -> ghiClip -> ffprobe.
# The last step proves ffmpeg reads VieNeu's streamed WAV header. Plain `docker exec` only:
# LOCAL_TTS_KEY is read from the
# container's environment, never from the command line.
set -euo pipefail

# Git Bash would rewrite /app/... arguments into Windows paths.
export MSYS_NO_PATHCONV=1

ctr=dub-worker
trap 'docker exec "$ctr" rm -f /tmp/smoke-tts-local.m4a >/dev/null 2>&1 || true' EXIT

echo '1/3 vieneu /health'
docker exec "$ctr" node -e "
fetch((process.env.LOCAL_TTS_URL || 'http://vieneu:8000') + '/health', { signal: AbortSignal.timeout(5000) })
  .then((r) => { console.log('HTTP ' + r.status); process.exit(r.ok ? 0 : 1) })
  .catch((e) => { console.error('không gọi được vieneu: ' + e.message); process.exit(1) })
"

echo '2/3 synthesise + ghiClip'
if ! docker exec "$ctr" node --input-type=module -e "
import { readFile } from 'node:fs/promises'
import { taoKhachTtsLocal } from '/app/dist/longTieng/ttsLocal.js'
import { ghiClip } from '/app/dist/longTieng/amThanh.js'

const dir = process.env.GIONG_DIR || '/app/giong'
const kho = JSON.parse(await readFile(dir + '/giong.json', 'utf8'))
const preset = kho.giong.find((g) => g.nguon === 'preset' && g.id.startsWith('local:p-'))
if (!preset) {
  console.error('không có preset local:p-… trong ' + dir + '/giong.json — đợi lần khởi động đầu đồng bộ xong rồi chạy lại')
  process.exit(1)
}
const khach = taoKhachTtsLocal({
  url: process.env.LOCAL_TTS_URL || 'http://vieneu:8000',
  key: process.env.LOCAL_TTS_KEY || '',
  tenVieneu: (id) => (id === preset.id ? preset.tenVieneu : null),
  napLaiGiong: async () => {},
})
console.log('giọng: ' + preset.id)
const clip = await khach.doc('Xin chào, đây là bài thử giọng đọc tiếng Việt chạy trên máy.', preset.id)
console.log('nhận ' + clip.du.length + ' byte, định dạng ' + clip.dinhDang)
await ghiClip(clip.du, clip.dinhDang, '/tmp/smoke-tts-local.m4a')
"; then
  echo 'Gợi ý: nếu lỗi là "unknown voice" / "Giọng local chưa nạp được", giong.json có thể ghi preset mà vieneu không có — khởi động lại dub-worker (docker restart dub-worker) để đồng bộ lại.' >&2
  exit 1
fi

echo '3/3 ffprobe'
docker exec "$ctr" ffprobe -v error -show_entries format=duration -of csv=p=0 /tmp/smoke-tts-local.m4a
echo 'OK'
