# notionray-dub-worker

**Watch any English YouTube video in Vietnamese.** Paste a link into [NotionRay](https://github.com/LEO-Branding/notionray), get sentence-level bilingual subtitles in seconds and a dubbed Vietnamese voice track about a minute later, synced to the original video.

![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue) ![Node 22](https://img.shields.io/badge/node-22-339933) ![Docker](https://img.shields.io/badge/run-docker%20compose-2496ED)

Measured on a 7-minute talk with auto-generated captions (OpenAI `gpt-4.1-mini` + `tts-1`):

| Step | Time | Cost (estimate) |
| --- | --- | --- |
| Subtitles, English → Vietnamese | 28 s | about $0.008 |
| Dubbed voice track | 60 s | about $0.11 |
| Dubbed voice track with your own local voice | depends on your GPU | $0 |

## Why it is different

- **It sounds in time, not just translated.** Every line gets a syllable budget from its time slot before translation, so the Vietnamese fits where the English was. What still overflows is solved from both sides: the voice speeds up a little and the video slows down a little.
- **You listen while it works.** The first 30 seconds are playable almost at once; the rest arrives chunk by chunk.
- **Your voice, your machine.** Clone a voice from a 3–8 second clip on a local page and dub with it for free on your own GPU ([VieNeu-TTS](https://github.com/pnnbao97/VieNeu-TTS)). No GPU? OpenAI voices work out of the box.
- **Pick your translator.** OpenAI, DeepSeek or Anthropic, one line in `.env`.
- **Pay once per sentence.** Captions, translations and audio clips are cached, so a re-run or a second voice costs only what changed.
- **Clean audio.** Each clip is trimmed, loudness-normalised to -16 LUFS and limited, so lines do not jump between loud and quiet.
- **Self-hosted end to end.** One `docker compose up`; your keys stay in your `.env`.

## How it works

```mermaid
flowchart LR
  A[YouTube link] -->|yt-dlp captions| B[Merge into sentences]
  B -->|LLM translation with a syllable budget| C[Subtitle table on the page]
  C -->|TTS per line| D[Fit to time, clean loudness]
  D -->|audio files + manifest| E[Dubbed playback in NotionRay]
```

NotionRay never runs dubbing itself. This worker polls its task queue, does the heavy work and posts the result back over the HTTP contract in NotionRay's `docs/dubbing-worker.md`.

## Quick start

You need a running NotionRay server with dubbing switched on (`NOTIONRAY_DUBBING=1` on the server, `VITE_NOTIONRAY_DUBBING=1` in the client build) and Docker.

```sh
git clone https://github.com/LEO-Branding/notionray-dub-worker
cd notionray-dub-worker
cp .env.example .env            # set NOTION_URL, NOTION_KEY (an admin key) and OPENAI_API_KEY
docker compose up -d --build dub-worker
docker logs -f dub-worker
```

Then add a YouTube video to a NotionRay page and ask for subtitles or a dub. To add free local voices on an NVIDIA GPU, run `docker compose up -d --build` (it also starts the `vieneu` service) and open the clone page at `http://127.0.0.1:8790`.

Only dub videos you have the right to use, and only clone voices you have permission to clone.

Everything below is the full reference.

## What it does

Polls the NotionRay agent task queue (`GET /api/agent/tasks?trangThai=cho`) for tasks of type
`phu_de` and `long_tieng`, and ignores everything else (e.g. `viet_bai`).

- `phu_de`: fetches the video's English captions with `yt-dlp`, merges them into sentences,
  translates each line with OpenAI, and writes back a `| Thời gian | Gốc | Tiếng Việt |` markdown
  table (`src/phuDe/chayPhuDe.ts`).
- `long_tieng`: reads the last such table on the page, generates Vietnamese TTS per line with
  OpenAI **or a local VieNeu voice — chosen by the voice name** (see [Voices](#voices)), time-fits the clips
  against the original timings (speed-up up to 1.5×; whatever still overflows pushes the later
  segments' start times back instead of being cut),
  concatenates them into `≤ 9 MiB` `.m4a` files with `ffmpeg` (each clip cut to exactly its
  measured length first, so every manifest `offset` is sample-exact), uploads each to `/api/files?taskId=<id>` (stored under the task owner), and
  writes back a ` ```dubtrack ``` ` manifest block (`src/longTieng/chayLongTieng.ts`).
  The table is dubbed in chunks (a short first one, ~30 s of video, then ~3 min each): after each
  chunk the cumulative manifest is posted to `POST /api/agent/tasks/:id/tien-do` so the page can
  play the first lines while the rest is still being generated. A transient failure (network,
  timeout, 5xx, 408, 429) is logged (`tiến độ: server không nhận …`) and the next chunk posts
  again. Any other 4xx (no route, bad key, task no longer `dang_chay`, manifest over the cap) is
  logged once (`tiến độ: server từ chối …`) and stops the posts for that task, but not the dub:
  a task the TTL sweep flipped to `loi` still takes `xong`, whose manifest carries everything.
  Each manifest segment carries `i`, `file`, `offset`, `dur`, `playStart`, `playDur`, `batDauMs` and
  `heSo` (the speed factor applied to that line: `1` untouched, above 1 sped up, 0.9–1 slowed to
  fill a slot it would leave ≥ 1 s short; the app ignores values under 1, they only label the line).

The worker polls in a loop (`src/vong.ts`) — claim task → run → report `xong`/`loi` — and never
exits on a task failure; it only stops on `SIGINT`/`SIGTERM`.

## Requirements

- **Docker** (recommended): nothing else — the image bundles ffmpeg, yt-dlp (with `yt-dlp-ejs`)
  and Node 22.
- **Native run**: Node 22, `ffmpeg`/`ffprobe` on `PATH`, `yt-dlp` on `PATH` — installed as
  `pip install "yt-dlp[default]"` so the `yt-dlp-ejs` challenge solver is present; the worker
  always passes `--js-runtimes node`, so no deno is needed.

## Setup

1. Copy `.env.example` to `.env` and fill in the keys (`src/cauHinh.ts` reads these):

   | Key | Required | Default | Notes |
   | --- | --- | --- | --- |
   | `NOTION_URL` | yes | — | NotionRay base URL, trailing slash stripped |
   | `NOTION_KEY` | yes | — | agent API key, see below |
   | `OPENAI_API_KEY` | yes | — | OpenAI voices; translation when `DICH_PROVIDER=openai` |
   | `DICH_PROVIDER` | no | `openai` | translation provider: `openai`, `deepseek` or `anthropic` |
   | `OPENAI_CHAT_MODEL` | no | `gpt-4.1-mini` | translation, `DICH_PROVIDER=openai` |
   | `DEEPSEEK_API_KEY` | when `deepseek` | — | |
   | `DEEPSEEK_CHAT_MODEL` | no | `deepseek-flash` | translation, `DICH_PROVIDER=deepseek` |
   | `ANTHROPIC_API_KEY` | when `anthropic` | — | |
   | `ANTHROPIC_CHAT_MODEL` | no | `claude-opus-5-5` | translation, `DICH_PROVIDER=anthropic`; `claude-haiku-5-5` is ~40× cheaper |
   | `OPENAI_TTS_MODEL` | no | `tts-1` | dubbing |
   | `YT_COOKIES_PATH` | no | none | Netscape cookies file, see below |
   | `CACHE_DIR` | yes | — | see [Cache](#cache) |
   | `POLL_MS` | no | `5000` | floored at 1000 ms |
   | `LOCAL_TTS_URL` | no | `http://vieneu:8000` | local VieNeu sidecar, see [Voices](#voices) |
   | `LOCAL_TTS_KEY` | no | empty | Bearer token for it; compose fills it from `VIENEU_API_KEY` |
   | `GIONG_DIR` | no | `giong` | local voice list + enrolment clips (compose pins `/app/giong`) |
   | `CLONE_PORT` | no | `8790` | loopback clone page (compose pins `8790`) |
   | `CLONE_HOST` | no | `127.0.0.1` | interface the clone page listens on (compose pins `0.0.0.0`, published on loopback only) |

2. **API key**: from an admin account on NotionRay, call
   `POST /api/keys { "label": "dub-worker" }` with an admin bearer key. The returned key is
   admin-scoped — put it in `NOTION_KEY` in `.env` only, never commit it, never log it.

3. **YouTube cookies** (only needed once yt-dlp starts failing with "Sign in to confirm you're
   not a bot"): install a "Get cookies.txt LOCALLY"-style browser extension, export
   `youtube.com` cookies in Netscape format, save the file at the path `YT_COOKIES_PATH` points
   to. The worker checks for the file once at startup (`src/index.ts`) — missing file silently
   means "no cookies", not an error. Each task hands yt-dlp a private copy of the file inside its
   temp dir (yt-dlp rewrites the jar on exit), so the export itself is never modified and the
   read-only compose mount is fine.

## Voices

`task.duLieu.giong` picks the provider:

| Provider | Voices | Key | Cost |
| --- | --- | --- | --- |
| OpenAI (`OPENAI_TTS_MODEL`) | `alloy ash ballad coral echo fable onyx nova sage shimmer` | `OPENAI_API_KEY` | $15 / 1M chars |
| Local (VieNeu-TTS sidecar) | `local:<slug>` — presets (`local:p-…`) and your own clones | `VIENEU_API_KEY` | free, runs on this machine's GPU |

Any other `giong` fails the task with
`Giọng không hợp lệ hoặc đã ngừng hỗ trợ — chọn giọng OpenAI hoặc giọng local`; the worker never
falls back to another voice.

### Local voices (VieNeu-TTS)

`compose.yml` runs a second service, `vieneu` ([VieNeu-TTS](https://github.com/pnnbao97/VieNeu-TTS)
`v3.8.3`, GPU image, OpenAI-compatible `/v1/audio/speech`), reachable only inside the compose
network as `http://vieneu:8000`. It needs an **NVIDIA GPU with the container toolkit**; the
first `docker compose up -d --build` builds the image and the first start downloads the
model into the `vieneu_hf` volume, so expect several minutes before `docker ps` shows `vieneu …
(healthy)`. The worker does not depend on it in compose (it polls `/health` itself) and runs fine
without it, even on a machine with no GPU — OpenAI tasks are unaffected; a `local:` voice then fails with `TTS local
không phản hồi — kiểm container vieneu`. There is no automatic fallback to another provider,
and one task never mixes providers.

The sidecar's Bearer token is `VIENEU_API_KEY` in `.env` (any random string); compose passes it
to both containers.

- **Voice list**: `./giong/giong.json` plus the enrolment clips, mounted at `/app/giong`. The worker re-enrols every
  clone into `vieneu` (it forgets them on restart) at boot, when `vieneu` turns healthy again and
  on an unknown-voice error; a voice change only pushes the visible list to NotionRay, which feeds the dubbing voice picker.
  Presets (`local:p-…`) are discovered from `vieneu` and stay hidden until ticked on the clone
  page; your own clones are `local:<slug>-<4 chars>`. Ids never change — renaming edits the
  display name only.
- **Clone page**: `http://127.0.0.1:8790` on this machine (published on loopback only). Upload a
  3–8 s clip (wav/mp3/flac/ogg/m4a, ≤ 20 MB), preview, publish. *Delete* removes the voice and its
  clip; dubs already made keep their audio.
- **Cache**: local clips are keyed with the model slot `vieneu-v3-turbo` (see [Cache](#cache)).

If `docker compose build` cannot fetch the VieNeu git context (submodules/LFS on Docker
Desktop), build from a local clone instead: check out `v3.8.3` in
a local directory and change `additional_contexts.vieneu` to that path (a relative path resolves against the directory of
`compose.yml`). The Dockerfile itself is our copy in `docker/vieneu/`; re-sync it with upstream's
`docker/Dockerfile.gpu` when bumping the tag.

Smoke test after a deploy (reads the key from the container, prints the `.m4a` duration):
`scripts/smoke-tts-local.sh`.

## Run

### Docker Compose

```sh
docker compose up -d --build dub-worker   # worker only (no GPU needed)
docker compose up -d --build              # worker + local VieNeu voices (NVIDIA GPU)
docker logs -f dub-worker      # logs / stop / start with plain docker
```

Compose reads every key from `.env` (`env_file`), so fill in `NOTION_KEY`, `OPENAI_API_KEY` and,
when `DICH_PROVIDER` names another provider, `DEEPSEEK_API_KEY` or `ANTHROPIC_API_KEY` there
before the first start. Keep `.env` out of version control (it is in `.gitignore`). The values
sit in the container's config (`docker inspect`), as with any compose environment.

`compose.yml` mounts `./cache` (read-write — TTS/caption/translation cache) and `./cookies`
(read-only) into the container and sets
`CACHE_DIR=/app/cache` / `YT_COOKIES_PATH=/app/cookies/youtube.txt` via `environment:` — keep
`.env` itself host-oriented (relative paths are fine there); the compose overrides always win.

Recreating the container interrupts a running task: `stop_grace_period: 60s` lets a task finish
its tail, but a long TTS/ffmpeg phase is killed and the server's TTL sweep marks that task `loi` —
redeploy when `docker logs dub-worker` is quiet.

`--build` reuses the image layer that installed yt-dlp, so yt-dlp stays at whatever version the
first build got. When YouTube breaks it, rebuild that layer with a fresh cache-buster value:

```sh
docker compose build --build-arg YTDLP_REFRESH=$(date +%s)
docker compose up -d
```

### Native

```sh
npm ci
npm run build
npm start
```

(`npm run dev` runs `src/index.ts` directly with `tsx`, for local iteration.)

Windows notes (from the first real run): Node spawns `yt-dlp` through `PATHEXT`, so install the
standalone `yt-dlp.exe` on `PATH` — the pip/python zip shim that `command -v yt-dlp` finds in Git
Bash is not what gets run. Killing the shell that started `npm run dev` does NOT kill the
`node --import tsx src/index.ts` child; an orphaned worker keeps claiming tasks (the new one logs
`đã bị nhận bởi worker khác`) — stop it by PID (`Stop-Process -Id <pid>`). Run the worker with
its output redirected straight to a file if your terminal wrapper buffers or truncates logs.

### Windows service (NSSM), native install

```sh
nssm install dub-worker "C:\Program Files\nodejs\node.exe" "C:\path\dub-worker\dist\index.js"
```

Set `AppDirectory` to the repo root (`C:\path\dub-worker`) in the NSSM GUI or with
`nssm set dub-worker AppDirectory C:\path\dub-worker`, so dotenv finds `.env` and relative
`CACHE_DIR`/`YT_COOKIES_PATH` resolve correctly (both are made absolute against the cwd at
startup, `src/cauHinh.ts`).

## How a task flows

1. `motVong` (`src/vong.ts`) polls `layTasksCho`, claims the first task whose `loai` it handles
   (`nhan`), and dispatches it to `chayPhuDe` or `chayLongTieng`.
2. On success the handler returns `{ markdown }`, which is sent back with `xong`; on a known
   failure it returns `{ thongBao }`, sent back with `loi`; a throw of one of the worker's own
   error classes is reported as `Worker lỗi: <message>`; a failed child process (ffmpeg /
   ffprobe / yt-dlp not on `PATH` or exited non-zero) as `Worker lỗi: ffmpeg/ffprobe/yt-dlp lỗi
   — xem log worker` (the `task <id> lệnh ngoài lỗi:` log line has the argv and the last stderr
   lines); anything else as the fixed line `Worker lỗi nội bộ — xem log worker` (the raw message
   and stack only go to the log).
3. The loop never blocks on one bad task. A task the worker claimed and ran always resolves to
   `da_lam` and the loop polls again immediately; a `nhan` that comes back `409` (another worker
   got there first) or throws (network down, an unexpected 4xx) resolves to `bo_qua` and the loop
   sleeps `POLL_MS` like an idle round — it never hot-loops on a task it cannot claim.

## Dub quality (pipeline v2)

The manifest carries `phienBan: 3` (3 = sample-exact sprite offsets; v2 sprites drift ~20 ms per
clip on the image's ffmpeg 5.1, so NotionRay no longer reuses them). Four techniques ported from
the "YouTube Dubbing" extension:

- **Translation with context** (`src/dich/openai.ts`): each batch carries the 3 previous lines with
  their Vietnamese (`truoc`, context only), the video title (`tieuDe`) and a syllable budget per
  line (`toiDa = max(4, floor(frame s × 4.5))`, frame = to the next row's start).
- **Clip cleanup** (`lamSachClip`): trims leading/trailing silence (-50 dB, 30 ms kept), measures
  loudness (`loudnorm` print only), then applies the full gain to -16 LUFS and an `alimiter` at
  -1.5 dBFS for every provider. Capping the gain at the peak instead left peaky lines up to 4.5 dB
  quiet.
- **Clauses** (`src/longTieng/menhDe.ts`): a row splits (≤ 3 clauses) at source pauses ≥ 0.7 s that
  line up with punctuation in the Vietnamese; each clause is voiced at its own time. A word's end
  is capped at 65 ms/char, because json3 auto-caption words "end" where the next one starts.
- **Meet in the middle** (`khopThoiLuong`): an overflowing clip slows the VIDEO
  (`tocDoVideo = 2/(1+r)` floored to 0.05 steps, as YouTube applies them; floor 0.75) and speeds the audio by the rest; under 10% only the audio
  speeds up; past r = 2 later rows are pushed.

## Cache

Rooted at `CACHE_DIR` (`src/cache/tepCache.ts`), keyed by YouTube video id:

```
<CACHE_DIR>/<videoId>/captions.json       # raw yt-dlp segments + source (thu_cong | tu_dong),
                                           # word timings (tu) and the video title (tieuDe)
<CACHE_DIR>/<videoId>/translation.json    # translated lines, keyed to a hash of the source lines
<CACHE_DIR>/<videoId>/tts/<hash>.m4a      # one TTS clip per line, hash = sha256(model, giong, text),
                                           # model is OPENAI_TTS_MODEL for OpenAI voices and the
                                           # literal vieneu-v3-turbo for local voices
<CACHE_DIR>/<videoId>/tts/<hash>-s1.m4a   # cleaned clip: silence trimmed + loudness normalised;
                                           # s1 = PHIEN_BAN_LAM_SACH, bumped when the filter changes
<CACHE_DIR>/<videoId>/tts/ghep-<hash>.m4a # a row composed from its clause clips, real pauses in between
<CACHE_DIR>/<videoId>/tts/<clip>-x<heSo>.m4a  # speed-adjusted variant of a cleaned/composed clip, heSo ≠ 1
```

`translation.json` is only reused when its `hashGoc` matches the current merged source lines AND
the current translation model (`*_CHAT_MODEL` of the chosen provider) and the prompt version
(`PHIEN_BAN_PROMPT`) — re-running caption filtering, switching model or changing the prompt invalidates it.
A `captions.json` written before word timings existed has no `tu`: the first dub of that video
re-runs yt-dlp to add them; if that fails the video is dubbed row by row. A video with no
captions left on YouTube stores `tu: []`, so it is not re-fetched again. `captions.json`/`translation.json` are
written tmp-then-rename so a crash mid-write never leaves a half-written file that looks corrupt.

## Cost

Estimates only (`src/tinhTien.ts`), logged as `[tien]` after each successful task — not an exact
billing figure. Pricing per 1M units, char count ÷ 4 stands in for token count on the chat call:

| Model | Price |
| --- | --- |
| `gpt-4.1-mini` (translation) | $0.40 / 1M input tokens, $1.60 / 1M output tokens |
| `deepseek-flash` (translation) | $0.30 / 1M input, $1.20 / 1M output (peak; off-peak is half) |
| `claude-opus-5-5` (translation) | $4 / 1M input, $20 / 1M output — plus thinking tokens the estimate does not count |
| `claude-haiku-5-5` (translation) | $0.10 / 1M input, $0.50 / 1M output |
| `tts-1` (dubbing) | $15 / 1M characters |
| Local VieNeu (dubbing) | $0 |

Local-voice `long_tieng` tasks log `$0.000`. A translation model missing from the table in
`src/tinhTien.ts` logs `≈ ?` rather than a guess.

The character count fed to the estimate is the length of the markdown the task returns
(`src/index.ts`), not the text sent to OpenAI: for `phu_de` that is the whole subtitle table
(time + English + Vietnamese cells), for `long_tieng` it is the ` ```dubtrack ``` ` manifest JSON,
which says nothing about how many characters went through TTS — read that line as "task done",
not as a cost.

Worked example — a 10-minute video, ~9,000 characters of source captions:

- `phu_de`: the returned table is ~25,000 characters → logs `uocPhuDe(25000)` ≈ **$0.013**; the
  actual token cost is nearer `uocPhuDe(9000)` ≈ $0.004.
- `long_tieng`: the manifest is ~10,000 characters → logs `uocLongTieng(10000)` ≈ **$0.150**; the
  actual TTS spend is ~9,000 Vietnamese characters × $15 / 1M ≈ $0.135.

## Logs to watch

All lines are `console.log`/`console.error` with an ISO timestamp prefix (`src/index.ts`'s `log`).

- Startup: `dub-worker khởi động — notionUrl=… chatModel=… ttsModel=… local=<n>-giong cacheDir=… cookies=yes|no pollMs=…`
- Per-phase, `phu_de` (`src/phuDe/chayPhuDe.ts`): `nguồn phụ đề: cache (…)` / `nguồn phụ đề: <thu_cong|tu_dong>`, `số dòng: raw → after noise filter → after sentence split → after merge`, `dịch: cache` / `dịch: openai`; `dịch: lô N dòng sai định dạng (…) — tách A + B` when a batch is being halved (see Troubleshooting)
- Per-phase, `long_tieng` (`src/longTieng/chayLongTieng.ts`): `bảng phụ đề: N dòng`, `mệnh đề: …`, then one line per chunk `đoạn k/K: R dòng, tts Xms, gộp Yms, tải Zms, tăng tốc a/b, N byte, tiến độ Wms ok|bỏ qua|từ chối|ngừng` (`gộp` = clean, compose, fit, speed-up and sprite merge after TTS; `a/b` = rows with heSo>1; `N byte` = uploaded this chunk; `tiến độ` = the `tien-do` post, its duration and outcome, and the line is logged after it, so chunk 1's line shows time to first publish; `ngừng` = no post, an earlier chunk was rejected), `tiến độ: server không nhận (<status> <code> | <network error>, e.g. 502 bad_gateway) — tiếp tục` whenever a transient failure's reason changes (a successful post re-arms it), and `tiến độ: server từ chối (<status> <code>, e.g. 409 khong_dang_chay) — ngừng gửi tiến độ, vẫn lồng tiếng tới hết` once, on the first permanent 4xx (the dub carries on either way)
- Cost, after any successful task (`src/index.ts`): `[tien] <loai> <videoId> ≈ $N.NNN`
- Task failure, any handler (`src/vong.ts`): `task <id> lỗi: <message>` is printed right before
  the same message is sent to the task's `loi` field via `/api/agent/tasks/:id/loi`. The page
  only ever gets a short Vietnamese line; the raw cause sits next to it in the console:
  `task <id> lệnh ngoài lỗi: …` (ffmpeg/ffprobe/yt-dlp, with the last stderr lines),
  `task <id> lỗi nội bộ: …` (any other throw, with its stack),
  `sinhTts: đoạn <i> lỗi — …` (per-item TTS/cache error), `dịch: … — …` (OpenAI translation error),
  `yt-dlp exit <n> nhưng đã có phụ đề, tiếp tục — …` (yt-dlp failed after writing the captions,
  e.g. it could not re-save the cookie jar; the task went on), `yt-dlp: WARNING: …` (every
  WARNING/ERROR line yt-dlp printed on a run that exited 0),
  `clip cache hỏng, đã xoá để lần sau tạo lại: <path>` (ffprobe could not read a cached clip; it
  was deleted so the next run regenerates it), `không xoá được thư mục tạm <path>: …`.
  If reporting the failure itself fails: `motVong: báo lỗi task <id> thất bại — …`.
- `cookies không còn — chạy không cookie`: the file at `YT_COOKIES_PATH` existed at startup but
  was gone when a task started; that task ran without cookies.
- `xong` rejected with a 4xx (e.g. 413 result too large): `motVong: báo xong task <id> lỗi — …`
  followed by a `/loi` with `Không ghi được kết quả — NotionRay trả về <status> <code>`, so the
  task does not sit in `đang chạy` until the server's TTL sweep.

## Troubleshooting

- **The container crash-loops with `giong.json hỏng (<path>): …`**: the voice list is not valid
  JSON or not the expected format. The worker refuses to start rather than run on an empty store,
  because the next write would overwrite your voices. Fix the file (or move it aside to start
  with an empty list — clips in `giong/` stay) and start the container again.
- **yt-dlp fails with "Sign in to confirm you're not a bot"**: cookies are missing, wrong, or
  expired. The worker only checks once at startup that the file at `YT_COOKIES_PATH` *exists*
  (`src/index.ts`) — yt-dlp itself re-reads the file's *contents* on every run. So: overwriting an
  existing cookies file with a fresh export needs no restart, the next task picks it up; but if
  the file didn't exist yet when the worker started, restart once after creating it.
- **`Không lấy được phụ đề: WARNING: … Unable to download video subtitles … HTTP Error 429`**:
  YouTube rate-limited the caption download (yt-dlp only warns and exits 0 on this). Retry the
  task later; a fresh cookies export usually helps.
- **`Hết hạn mức lưu trữ tệp (413 quota-exceeded) — báo quản trị`**: `POST /api/files` answers
  413 for two reasons — `too-large` (a single upload over 10 MiB; cannot happen with 9 MiB
  sprites) or `quota-exceeded` (the per-account storage cap, 200 MB by default). Every
  `long_tieng` run adds ~3.6 MB per 10 minutes of video and nothing is ever deleted (see Known
  limits), so this is the one to expect. Ask an admin to raise `TRAN_TEP_MB_MOI_USER` on the
  server or purge old files. `Tệp âm bị từ chối (413 <code>)` is the same path with any other code.
- **`Một đoạn âm vượt trần <N> byte — video quá dài để tách`**: ONE clip re-encoded at 48 kbps
  exceeds the 9 MiB cap (`src/longTieng/gomFile.ts`) — that is ~26 minutes of audio for a single
  table row, impossible from TTS on a normal line. If you see it, suspect a damaged table row or
  a misconfigured `tranBytes`, not the video length.
- **`Gộp tệp âm ra tệp rỗng — xem log worker`**: ffmpeg's concat exited 0 but wrote nothing;
  the `task <id> lệnh ngoài lỗi:` line (if any) or the ffmpeg install is the place to look.
- **`Video không có phụ đề`**: no English captions (manual or auto) on the video.
- **`Trang chưa có bảng phụ đề cho video này`**: `Lồng tiếng` was run before `Lấy phụ đề` (no
  three-column table found after the ` ```youtube ` fence).
- Translation messages name the provider in use (`OpenAI`, `DeepSeek` or `Anthropic`); the
  OpenAI ones below read the same for the other two, with that provider's key variable.
- **`OpenAI hết credit — nạp thêm tiền hoặc đổi DICH_PROVIDER rồi chạy lại`**: the account has no
  balance (OpenAI 429 `insufficient_quota`, DeepSeek 402, Anthropic `billing_error`). Not
  retried; top up, or switch `DICH_PROVIDER` and redeploy. OpenAI voices hit by the same empty
  balance stop the whole run at once with `OpenAI TTS hết credit — nạp thêm tiền hoặc chọn giọng
  local`.
- **`OpenAI quá tải sau 3 lần — thử lại sau`**: translation gave up after 3 attempts (2 s / 4 s
  between them) on 429 / 5xx / a connection failure. **`OpenAI trả về sai định dạng — xem log
  worker`**: lines go to the model with an index (`{i, en}`) and come back as `{i, vi}`; items
  sharing an `i` (the model split a multi-sentence line) are re-joined silently, but a reply with
  a MISSING `i` is a misalignment — retried once, then the batch is halved down to single lines
  (`dịch: lô N dòng sai định dạng (nhận X mục, thiếu i=…) — tách A + B` in the log); only a single
  line that still comes back wrong fails the task. **`OpenAI TTS quá tải sau N lần — thử lại
  sau`**: TTS retries per line are 5 attempts (2 / 5 / 10 / 30 s); `N` is the number of LINES
  that failed, and the run aborts after 3 consecutive failures. All three are reported via `/loi`
  and can be retried later. Each OpenAI/DeepSeek call is capped at 60 s (chat) / 120 s (TTS),
  an Anthropic chat call at 120 s (Claude always thinks first); the SDK's
  own retries are off, so these counts are the real call counts.
- **`OpenAI từ chối dịch nội dung này`** / **`OpenAI trả về bị cắt vì quá dài`**: the model
  refused or truncated the reply; retrying the same input will not help — check the source lines.
- **`OpenAI từ chối khoá API — kiểm tra OPENAI_API_KEY`**: 401/403 from OpenAI — the key in
  `.env` is wrong, revoked or lacks the model; retrying will not help.
- **`Không ghi được tệp âm — xem log worker`**: TTS succeeded but the clip could not be written
  (cache dir permissions/disk full, or ffmpeg failed the remux — the wav → AAC re-encode for
  local clips) — the `sinhTts: đoạn <i> lỗi` log line has the raw error.
- **`TTS local không phản hồi — kiểm container vieneu`**: the worker could not reach `vieneu`
  (container down, still loading its model, or no GPU). `docker ps --filter name=vieneu`, then
  `docker logs vieneu`; retry once it is `(healthy)`. Other providers keep working.
- **`Giọng local chưa nạp được`**: `vieneu` does not know the voice even after a re-enrol
  (usually it restarted and the reload failed). Check `docker logs vieneu`, then press
  **Đồng bộ lại** on the clone page and retry.
- **`Giọng không hợp lệ hoặc đã ngừng hỗ trợ — chọn giọng OpenAI hoặc giọng local`**: the task's
  `giong` is neither one of the ten OpenAI names nor a `local:` id.
  Pick another voice and re-run.
- **`Giọng local không có trong kho`**: the task names a `local:` id that is not in
  `giong/giong.json` (deleted, or `giong/` is from another machine). Pick a voice that is in the
  list.
- **A new/renamed local voice does not show in the dubbing picker**: the push to NotionRay
  failed (NotionRay older than the push route, network, bad key). The clone page shows the
  failure; fix it and press **Đồng bộ lại**.
- **`Worker lỗi nội bộ — xem log worker`**: an unexpected throw; the `task <id> lỗi nội bộ:`
  log line has the message and stack.
- **A task looks stuck in `đang chạy`**: the server's sweep flips `dang_chay` tasks back to `loi`
  by TTL — 30 minutes by default, 90 minutes for `long_tieng` — so a crashed/killed worker's task
  self-heals without manual intervention; no action needed short of that window. One known way
  to get there without a crash: the server accepted the worker's `nhan` but the `200` was lost on
  the wire, so the retry sees `409` and the worker moves on — the task it actually owns stays
  `dang_chay` until that sweep.
## Known limits

- Page reads and sprite uploads carry `?taskId=<id>`, so the server homes them to the task's owner;
  an old server ignores the param and the worker then only sees pages owned by the `NOTION_KEY` account
  (other users' pages 404 from `docTrang`).
- Uploaded `.m4a` sprites are never deleted: NotionRay has no file-delete route, so every
  `long_tieng` run adds its files server-side and re-running a video leaves the previous set
  orphaned (still referenced only by the old manifest, if at all).
- Re-running a task APPENDS a new block (`## Phụ đề` + table, or `## Lồng tiếng` + ` ```dubtrack `)
  to the page; it does not replace the previous one. The app reads the LAST block matching the
  video id, so the newest result wins, but the old blocks stay on the page until removed by hand.
- `GET /api/agent/tasks?trangThai=` only accepts `cho`; to inspect a stuck `dang_chay` task, GET it
  by id.
- Local voices: clip 3–8 s and ≤ 20 MB, at most 100 visible voices (`ten` 1–64 characters,
  description ≤ 200 — NotionRay's limits), 4 parallel requests (`VIENEU_MAX_STREAMS=4`), needs
  the GPU container; `giong/` is not backed up anywhere.
