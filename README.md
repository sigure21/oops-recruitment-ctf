# ØOPS 해킹팀 입단 CTF

> 2026-12-04 수정 빌드입니다. 바뀐 내용은 [CHANGES.md](CHANGES.md)에 있습니다.

참가자에게 보이는 두 웹은 취약 게시판과 플래그 제출 페이지입니다. 웹 취약점 아홉 개에 각각 다른 플래그가 있고, 모두 제출하면 **100점**입니다. ROOT는 점수 밖의 추가 도전으로, 사진에 부착된 가상 디스크에서 삭제된 TXT를 복구합니다. ROOT 플래그를 제출하면 제출 웹의 역할이 관리자로 바뀌고 **You've Got Control!** 팝업이 뜹니다.

| 웹 카테고리 | 점수 | 웹 카테고리 | 점수 | 웹 카테고리 | 점수 |
| --- | ---: | --- | ---: | --- | ---: |
| 인가 | 15 | SSRF | 15 | SQL 주입 | 14 |
| 저장형 XSS | 14 | 인증 | 10 | 디렉터리 인덱싱 | 6 |
| LFI | 9 | 파일 업로드 | 8 | CSRF | 9 |

각 웹 플래그는 별도로 채점되며 제출 순서 제한은 없습니다. **의도된 ROOT 풀이에서는 인가와 SSRF를 거쳐 사진 다운로드 경로를 알아내야 합니다.** SSRF 플래그의 선제출을 제출 API가 강제하는 것은 아닙니다. 사진에서 VDI를 추출한 뒤 랜드마크 좌표로 로그인하고, VM 안의 삭제된 TXT를 복구하는 포렌식 단계는 초심자용 안내를 제공합니다.

가입 계정은 서버가 `001`부터 ID를 부여하는 일반 `user`입니다. 인가 문제는 가입 권한 상승이 아니라 **Admin Test 조회 요청**에 있습니다. 조회 요청의 `user_id=000` 변조로 서버가 게시글을 잘못 포함하고 사진 검수 grant를 세션에 부여합니다. 프록시에서 응답의 `result:-1`을 `1`로 바꾸는 행위는 브라우저가 이미 받은 게시글을 표시하도록 할 뿐, 서버 역할 자체를 바꾸지 않습니다. 같은 일반 사용자 세션의 grant로 사진 검수 SSRF 단계가 열립니다.

목표 난이도는 전체 완주 기준 **드림핵 실버 중하위**입니다. 자동 테스트는 기능과 특정 풀이 경로만 확인합니다. 블라인드 참가자 풀이와 소요 시간으로 검증된 난이도는 **알 수 없습니다**.

## 로컬 실행

Node.js 24 이상과 Chrome 또는 Edge가 필요합니다. 서버는 `node:sqlite`를 사용하며 별도 npm 패키지는 없습니다.

```powershell
cd '<클론한 프로젝트 루트>'
npm start
```

| 주소 | 역할 |
| --- | --- |
| <http://127.0.0.1:3100> | 참가자 게시판 |
| <http://127.0.0.1:3200> | 플래그 제출 |
| `127.0.0.1:3102`, `:3103`, `:3104` | 내부 사진 카탈로그·아카이브·업로드 미리보기 |

게시판과 제출 웹에는 같은 호스트 이름을 사용해야 로그인 쿠키가 공유됩니다. 첫 실행 시 `data/challenge.sqlite`가 생성됩니다. XSS와 CSRF의 검수 흐름에 브라우저 봇이 필요하므로 시작 로그의 `moderation bot: available`을 확인하세요. 표준 경로에 브라우저가 없으면 `CHROME_PATH`에 실행 파일의 절대 경로를 지정합니다.

지원 환경 변수: `BOARD_PORT`, `JUDGE_PORT`, `CATALOG_PORT`, `ARCHIVE_PORT`, `UPLOAD_PORT`, `UPLOAD_BIND_HOST`, `DB_PATH`, `HOST`, `DOWNLOAD_TTL_MS`, `CHROME_PATH`, `BOT_ENABLED`, `PUBLIC_BOARD_URL`, `PUBLIC_JUDGE_URL`, `PREVIEW_ORIGIN`. 기본 공개 바인딩은 `127.0.0.1`입니다. `BOT_ENABLED=0`은 봇 기능을 끄므로 실제 문제 운영에 사용하면 XSS·CSRF 경로가 완성되지 않습니다.

## Docker Compose로 호스팅

Docker Desktop이 실행 중이고 Git LFS 자산을 받은 **운영자 PC 또는 별도 서버**에서 프로젝트 루트의 [Dockerfile](Dockerfile), [compose.yaml](compose.yaml), [Caddyfile](Caddyfile)을 사용합니다. Docker 이미지는 `config/flags.json`, 플래그가 파일명인 사진, `web/private/`를 포함하므로 참가자에게 이미지나 저장소를 전달하지 마세요. 빌드 컨텍스트에서는 `assets/.build/`의 원본 VDI와 `organizer/` 해설을 제외합니다.

```powershell
git lfs pull
docker compose up -d --build
docker compose ps
docker compose logs app --tail=50
```

로컬 주소는 게시판 <http://127.0.0.1:8080/>, 제출 웹 <http://127.0.0.1:8080/judge>, 별도 미리보기 <http://127.0.0.1:8081/>입니다. 기본 Compose는 8080·8081을 **PC의 127.0.0.1에만** 연결합니다. 앱의 3100·3200·3104는 호스트에 게시하지 않고 Caddy만 연결합니다. 사진 카탈로그 3102와 내부 아카이브 3103은 앱 컨테이너의 루프백에 남아 외부 라우트가 없습니다. 게시판과 제출 웹은 같은 공개 호스트와 쿠키를 사용하고, 업로드 미리보기는 별도 공개 호스트를 사용합니다. 봇이 필요한 XSS·CSRF 문제를 위해 앱 컨테이너에 Chromium을 설치하고 일반 `node` 계정으로 실행합니다. Docker 기본 실행 제한 때문에 컨테이너 안의 Chromium은 `--no-sandbox`로 실행됩니다. Docker 격리만으로 운영자 PC의 안전을 보장할 수 없으므로 개인 데이터가 없는 별도 PC 또는 VM 사용을 권장합니다. `moderation bot: available` 로그는 실행 파일 탐지만 뜻하므로, 행사 전 실제 봇 검수 결과도 확인해야 합니다.

### 본인 PC에서 2시간 무료 테스트: Quick Tunnel 두 개

[Cloudflare의 Windows용 cloudflared 다운로드](https://developers.cloudflare.com/tunnel/downloads/)에서 64비트 MSI 또는 실행 파일을 받습니다. MSI 설치 후 새 PowerShell에서 `cloudflared --version`이 출력되는지 확인하세요. 실행 파일을 직접 받았다면 예를 들어 `& "$env:USERPROFILE\Downloads\cloudflared-windows-amd64.exe" --version`으로 확인하고, 아래의 `cloudflared` 명령도 같은 전체 경로로 바꿔 실행합니다. [Quick Tunnel 공식 안내](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)에 따르면 계정과 도메인 없이 임시 `trycloudflare.com` 주소를 받을 수 있습니다. 아래에서는 **메인 주소 한 개만 참가자에게 전달**하고, 미리보기 주소는 자료 업로드 응답에 자동으로 나타나도록 합니다. 각 명령을 실행한 PowerShell 창은 행사 내내 열어 둡니다.

1. 위 `docker compose up -d --build`로 로컬 서비스를 먼저 시작합니다. 아직 참가자를 등록하지 않습니다.
2. **PowerShell 창 A**에서 `cloudflared tunnel --url http://127.0.0.1:8081`을 실행하고, 출력된 미리보기 `https://...trycloudflare.com` 주소를 복사합니다. 이 주소는 참가자에게 따로 알려줄 필요가 없습니다.
3. 프로젝트 루트에서 `Copy-Item .env.quick.example .env`를 실행하고, `.env`의 `PREVIEW_ORIGIN`만 창 A의 실제 주소로 바꿉니다. `PUBLIC_BOARD_URL`과 `PUBLIC_JUDGE_URL`은 상대 경로라 메인 임시 주소를 미리 알 필요가 없습니다. 공개 도메인용 `.env.example`은 이 무료 모드에 사용하지 않습니다.

   ```dotenv
   PREVIEW_ORIGIN=https://미리보기-임시주소.trycloudflare.com
   ```

4. 프로젝트 루트의 **다른 PowerShell 창**에서 `docker compose up -d --no-deps --force-recreate app`을 실행합니다. 이 재생성은 세션을 초기화하므로 참가자 접속 **전에만** 합니다. Caddy와 창 A의 터널은 계속 실행됩니다. `docker compose ps`에서 앱이 `healthy`가 되는지 확인합니다.
5. **PowerShell 창 B**에서 `cloudflared tunnel --url http://127.0.0.1:8080`을 실행합니다. 이때 출력된 **메인 URL만** 7명에게 공유합니다. 플래그 제출은 `<메인 URL>/judge`입니다.
6. 다른 네트워크의 휴대폰이나 PC로 메인 페이지·`/judge`·업로드 응답의 별도 미리보기 주소를 확인하고, 약 117 MiB 사진의 **실제 전체 다운로드**, 다운로드 파일명, XSS/CSRF 검수 봇까지 리허설합니다. 7명이 사진을 한 번씩 받으면 재시도 없이도 약 **818 MiB**가 전송됩니다. PC 절전과 두 `cloudflared` 창 종료를 막아야 2시간 동안 주소가 유지됩니다.

Quick Tunnel은 공식적으로 **가동 보장이 없고**, 터널당 동시 처리 중 요청이 **200개**를 넘으면 추가 요청에 `429`를 반환합니다. 터널을 새로 만들면 URL도 바뀝니다. 주소를 아는 누구나 접속할 수 있으므로 메인 URL은 참가자 7명에게만 전달하고 공개 게시를 피하세요. 이것만으로 7명 외 접속이 차단되지는 않습니다. 따라서 7명 동시 풀이와 약 117 MiB 사진 다운로드가 행사 전체에서 안정적인지는 **알 수 없습니다**. 행사 전에 같은 장비·회선·두 터널로 전 과정을 리허설하세요. 종료 시 창 A·B에서 `Ctrl+C`를 누르고 `docker compose down`을 실행합니다. `down`은 데이터 볼륨을 보존합니다.

리허설 계정과 점수를 지우고 **첫 참가자 ID를 다시 `001`로 시작**하려면 참가자 접속 전에 `docker compose down -v`로 테스트 전용 DB 볼륨을 삭제하고 `docker compose up -d --build`로 다시 시작합니다. `down -v`는 모든 참가자 계정·제출 기록을 지우므로 **실제 참가자가 가입한 뒤에는 사용하지 마세요.** 행사 중 운영자 점수 확인은 `docker compose exec app node scripts/scoreboard.mjs`로 합니다. 출력은 계정별 진행과 점수이며 플래그 값은 표시하지 않습니다.

### 도메인이 있는 전용 서버에서 HTTPS

전용 VM/VPS에 두 DNS 이름(예: `ctf.example.com`, `preview.ctf.example.com`)을 연결하고 80·443 포트만 열 수 있을 때 [`.env.example`](.env.example)을 `.env`로 복사해 실제 도메인과 HTTPS 주소로 수정합니다. 다음 명령은 [compose.public.yaml](compose.public.yaml)을 더해 Caddy의 80·443을 공개합니다.

```powershell
docker compose -f compose.yaml -f compose.public.yaml up -d --build
docker compose -f compose.yaml -f compose.public.yaml ps
```

Caddy는 도메인과 DNS가 맞고 80·443으로 접근할 수 있으면 [HTTPS 인증서를 자동 발급·갱신](https://caddyserver.com/docs/automatic-https)합니다. `PUBLIC_BOARD_URL`은 메인 HTTPS 주소, `PUBLIC_JUDGE_URL`은 그 주소의 `/judge`, `PREVIEW_ORIGIN`은 **다른 호스트**의 HTTPS 주소여야 합니다. 호스트에 게시된 컨테이너 포트는 Caddy의 80·443과 로컬 확인용 8080·8081뿐입니다. 실제로 동시에 7명이 끝까지 풀 수 있는 성능은 아직 부하 시험으로 입증되지 않았습니다.

이 서비스는 SQLi·XSS·SSRF·업로드·CSRF 등을 의도적으로 포함합니다. 외부 인터넷에 무제한 공개하는 안전성은 검증되지 않았고, 서버와 봇의 격리 실패가 운영자 환경에 영향을 줄 수 있습니다. 공개 운영은 업무망과 분리된 전용 VM, 방화벽/VPN 등의 접근 제한, 비공개 Docker 이미지·DB 백업 관리가 전제입니다.

## 참가자 제공 범위와 격리

참가자에게는 [PLAYER_BRIEF.md](PLAYER_BRIEF.md)와 게시판·제출 웹 주소만 전달합니다. `config/flags.json`, `assets/manifest.json`, `web/private/`, `organizer/`, `data/`, 전체 소스 트리는 운영자 전용입니다. 사진 파일은 계정에 묶인 1분짜리 다운로드 링크로 제공합니다.

서버와 봇은 **의도적으로 취약**합니다. 업무망에서 운영하거나 인터넷에 무제한 공개하지 마세요. 이 7인 공유 구성은 기능 경로를 시험했지만 참가자 간 완전한 격리를 보장하지 않습니다. 강한 격리가 필요한 경우 참가자별 인스턴스와 데이터 분리가 필요합니다. 현재 구성의 외부 공개 배포 안전성은 검증되지 않았습니다.

## GitHub 클론 검증용 운영 패키지

[`sigure21/oops-recruitment-ctf`](https://github.com/sigure21/oops-recruitment-ctf)는 **운영자 전용 비공개 저장소**입니다. 접근 권한이 있는 운영자는 Node.js 24 이상, Git LFS, Chrome 또는 Edge를 준비하고 다음 순서로 검증합니다. `npm test` 후 같은 프로젝트 루트에서 `npm start`를 실행하세요.

```powershell
git clone https://github.com/sigure21/oops-recruitment-ctf.git
cd oops-recruitment-ctf
git lfs pull
node --version
npm test
npm start
```

이 비공개 저장소에는 아래 운영자용 파일과 자산을 포함합니다. `config/flags.json`이 없으면 서버가 시작하지 못하고 원본 VDI·JPEG가 없으면 `npm test`가 실패합니다. 참가자에게 저장소나 운영 패키지를 제공하면 플래그와 풀이가 노출됩니다.

| 파일 | 필요 단계 |
| --- | --- |
| `config/flags.json` | 서버 시작·자동 테스트 |
| `assets/manifest.json`, `assets/<manifest.image_file>` | 사진 다운로드·ROOT 채점·자동 테스트. 사진 파일 이름 자체가 인가 플래그입니다. |
| `web/private/<flags.xss>.js` | XSS 단계의 디코더 파일 제공·자동 테스트 |
| `assets/.build/<manifest.vdi_file>`, `assets/.build/empire-state-building.jpg` | 현재 `tests/asset.test.mjs`의 원본 비교에 필요. 서버 실행에는 필요하지 않습니다. |

현재 사진은 122,472,184바이트(약 117 MiB), 원본 VDI는 115,345,408바이트(약 110 MiB)입니다. 두 파일 모두 [GitHub 일반 Git의 파일당 100 MiB 제한](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github)을 초과하므로 [Git LFS](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-git-large-file-storage)로 추적합니다. 자산 검증용 원본 JPEG도 포함합니다. 클론 후 `git lfs pull`로 실제 파일을 받았는지 확인하세요. LFS 포인터만 있으면 사진 다운로드와 자산 검증이 실패합니다.

패키지를 조립한 뒤 프로젝트 루트에서 `npm test`를 실행하고, `npm start` 로그의 `moderation bot: available`을 확인하세요. `data/`는 실행 시 생성되는 상태이므로 새 검증 배포에 복사할 필요가 없습니다. 소스 공개용 저장소를 별도로 만든다면 `organizer/`와 위 비공개 파일·자산을 포함하지 마세요.

## VirtualBox에서 포렌식 디스크 실행 (운영자 검증)

이 절차는 비공개 저장소를 받은 검증자가 VM 단계만 직접 확인할 때 사용합니다. 참가자는 게시판에서 받은 사진의 공백 뒤에 붙은 VDI를 직접 추출해야 합니다. 추출 방법은 [assets/README.md](assets/README.md)의 **Player path**에 있습니다.

1. 프로젝트 루트에서 `git lfs pull`을 실행합니다. `assets/.build/evidence.vdi`가 **115,345,408바이트**인지 확인하세요. 이보다 훨씬 작은 파일은 Git LFS 포인터일 수 있습니다.
2. Oracle VirtualBox Manager에서 **Home → New**로 VM을 만듭니다. 게스트 OS는 **64비트 Linux**, 메모리는 **1,024 MiB**(최소 512 MiB), CPU는 **1개**로 설정합니다. 이 VDI에는 OS가 이미 들어 있으므로 설치 ISO와 무인 설치는 필요하지 않습니다. 먼저 **Use EFI**를 끈 BIOS 부팅으로 설정합니다.
3. 가상 하드 디스크 선택 화면에서 **Use an Existing Virtual Hard Disk File**이 보이면 `assets/.build/evidence.vdi`를 선택합니다. 이 선택지가 보이지 않는 버전에서는 새 빈 디스크를 연결하지 않은 VM을 만든 뒤 **Settings → Storage → SATA controller → Add Disk → Hard Disk**에서 기존 `evidence.vdi`를 연결합니다. 새 빈 디스크가 이미 붙었다면 VM을 끈 상태에서 연결만 해제하고 VDI를 첫 번째 하드 디스크로 지정합니다. ([Oracle: VM 생성](https://docs.oracle.com/en/virtualization/virtualbox/7.2/user/create-vm.html), [저장 장치 설정](https://docs.oracle.com/en/virtualization/virtualbox/7.2/user/working-with-vms.html))
4. VM을 시작합니다. 사진 속 건물의 위도·경도에서 구한 계정으로 로그인한 뒤 홈 디렉터리의 `casefile.img.gz`가 보이는지 확인합니다. 좌표 해석과 삭제된 TXT 복구 순서는 [assets/README.md](assets/README.md)에 있습니다.

VDI 추출 후 `evidence.vdi`를 직접 연결해도 설정은 같습니다. VMware에서는 VMDK로 변환해야 하며 명령은 [assets/README.md](assets/README.md)에 있습니다. **이 환경에서는 VirtualBox와 VMware가 설치되지 않아 직접 부팅은 검증하지 못했습니다.** QEMU BIOS 부팅·좌표 로그인·삭제 TXT 복구 검증 결과는 자산 문서에 기록했습니다.

## 구성과 검증

| 경로 | 역할 |
| --- | --- |
| `web/server.mjs` | 게시판·제출 웹, 세션, SQLite, SSRF, 검수 봇 |
| `web/side_archive.mjs` | 디렉터리 인덱싱·LFI·인증 문제 |
| `web/upload_csrf.mjs` | 파일 업로드·CSRF·업로드 미리보기 서비스 |
| `web/public/` | 참가자 화면 |
| `web/private/` | 참가자에게 직접 제공하지 않는 문제 파일 |
| `config/flags.json`, `assets/manifest.json` | 운영자 전용 플래그 설정 |
| `assets/` | JPEG·VDI 제작과 포렌식 검증 |
| `tests/` | API·자산의 자동 검증 |
| `organizer/` | [최신 운영자용 Word 풀이 문서](organizer/WRITEUP_v6.docx) |

```powershell
npm test
```

자동 검증 범위와 실제 관찰 결과는 [tests/README.md](tests/README.md), VM 부팅과 삭제 TXT 복구 검증은 [assets/README.md](assets/README.md)에 기록합니다. QEMU 부팅과 복구는 확인됐지만 이 환경에 VirtualBox·VMware가 없어 해당 앱에서 직접 부팅한 결과는 **알 수 없습니다**.
