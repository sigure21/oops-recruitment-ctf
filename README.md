# ØOPS 해킹팀 입단 CTF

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

지원 환경 변수: `BOARD_PORT`, `JUDGE_PORT`, `CATALOG_PORT`, `ARCHIVE_PORT`, `UPLOAD_PORT`, `DB_PATH`, `HOST`, `DOWNLOAD_TTL_MS`, `CHROME_PATH`, `BOT_ENABLED`. 기본 공개 바인딩은 `127.0.0.1`입니다. `BOT_ENABLED=0`은 봇 기능을 끄므로 실제 문제 운영에 사용하면 XSS·CSRF 경로가 완성되지 않습니다.

## 참가자 제공 범위와 격리

참가자에게는 [PLAYER_BRIEF.md](PLAYER_BRIEF.md)와 게시판·제출 웹 주소만 전달합니다. `config/flags.json`, `assets/manifest.json`, `web/private/`, `organizer/`, `data/`, 전체 소스 트리는 운영자 전용입니다. 사진 파일은 계정에 묶인 1분짜리 다운로드 링크로 제공합니다.

서버와 봇은 **의도적으로 취약**합니다. 실습 전용 VM 또는 격리 네트워크에서 실행하고, 인터넷이나 업무망에 그대로 노출하지 마세요. 다수 참가자 운영에는 참가자별 격리 인스턴스와 데이터·플래그 분리가 필요합니다. 현재 구성의 외부 공개 배포 안전성은 검증되지 않았습니다.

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
| `organizer/` | 운영자용 풀이 문서 |

```powershell
npm test
```

자동 검증 범위와 실제 관찰 결과는 [tests/README.md](tests/README.md), VM 부팅과 삭제 TXT 복구 검증은 [assets/README.md](assets/README.md)에 기록합니다. QEMU 부팅과 복구는 확인됐지만 이 환경에 VirtualBox·VMware가 없어 해당 앱에서 직접 부팅한 결과는 **알 수 없습니다**.
