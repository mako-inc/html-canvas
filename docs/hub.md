# 허브 모드 운영 (Mac mini)

허브는 여러 보드를 서버 하나로 보여 줍니다. 워커는 자기 워크트리의 `prototypes/<주제>` 폴더를 보드 루트(`~/canvas/boards`)에 링크로 등록하고, 오너는 다른 컴퓨터 브라우저에서 주소 하나로 열어 결정과 핀 댓글을 남깁니다. 저장 결과는 원래 폴더의 `.html-canvas/state.json`, `.html-canvas/feedback.md`에 바로 기록됩니다.

![워커 워크트리 → ~/canvas/boards 링크 → 허브 서버 → Cloudflare → 브라우저, 저장은 다시 보드 폴더로](hub-flow.svg)

![허브 첫 화면: 보드 이름, 마지막 수정, 시안·결정·댓글 수, 링크가 끊긴 보드는 "누락"](hub-list.png)

## 워커가 보드를 등록하는 명령

```sh
node ~/canvas/app/bin/html-canvas.mjs hub add <이름> "$PWD/prototypes/<주제>"
```

- 이름은 글자·숫자로 시작하고 글자·숫자·`.`·`_`·`-`만 씁니다. 예: `dev-110-search`.
- 출력 첫 줄이 보드 주소입니다. `~/canvas/boards/.hub.json`에 `{"url": "https://canvas.makko.world"}`가 있으면 외부 주소를 출력합니다.
- 같은 이름을 다른 폴더로 바꾸려면 `--force`, 정리할 때는 `hub rm <이름>`(링크만 지우고 폴더는 그대로 둡니다).
- `--item <번호>`로 보드가 속한 Orca 아이템을 적어 두면 "에이전트에게 보내기"에 함께 실립니다. 아래 [에이전트에게 보내기](#에이전트에게-보내기)를 참고하세요.
- 워크트리를 지우면 목록에 "누락"으로 표시됩니다. `hub rm`으로 정리합니다.

## 에이전트에게 보내기

![보드 버튼 → 허브 → Orca 웹훅 → 자동화 → 워커](agent-flow.svg)

오너가 채택·핀 메모를 남긴 뒤 Orca로 돌아가지 않고 보드에서 바로 에이전트에게 피드백을 보냅니다. 전체 보기 오른쪽 위와 한 장씩 보기 막대에 "에이전트에게 보내기" 버튼이 있습니다.

![전체 보기: 에이전트에게 보내기 · 새 피드백 1](agent-button.png)

![한 장씩 보기 막대의 같은 버튼](agent-button-viewer.png)

처음 한 번, 웹훅 URL을 넣습니다.

1. Orca에서 Bella의 웹훅 자동화("HTML Canvas 보드 피드백 받기") 카드의 **Copy URL**을 누릅니다.
2. 허브 첫 화면(보드 목록) 오른쪽 위 **⚙ 설정** → "에이전트 웹훅 URL"에 붙여 넣고 **저장**합니다.
3. 화면에는 "설정되어 있어요 · 끝 abcd"처럼 끝 4자리만 보입니다. URL은 `~/canvas/boards/.hub-secrets.json`(권한 0600)에 저장되고, 다시 읽어 주는 API는 없습니다. 바꿀 때는 새 URL을 저장하고, **지우기**로 없앨 수 있습니다. Bella와 워커는 이 URL을 보거나 다루지 않습니다.

버튼 동작:

- 마지막으로 보낸 뒤 바뀐 결정·메모가 있을 때만 버튼이 켜지고, 바뀐 개수가 버튼에 표시됩니다.
- 누르면 허브가 웹훅에 JSON을 `POST`합니다(타임아웃 10초).

  ```json
  {
    "board": "usage-meter-header",
    "url": "https://canvas.makko.world/b/usage-meter-header/",
    "item": 12,
    "new_feedback": "- 결정: 채택 [adopt] · `A.html`\n- 새 메모 · `A.html` (30%, 40%) …\n",
    "feedback": "# header\n\n…(feedback.md 전체)",
    "sent_at": "2026-12-20T05:12:00.000Z"
  }
  ```

  `item`은 `hub add/set --item`으로 정한 번호이고, 없으면 `null`입니다. 폴더 경로는 넣지 않습니다. 받는 쪽은 `hub list`로 확인합니다.
- 보내면 아래 진행 패널에 "보냈어요"가 켜집니다(한 장씩 보기에서는 버튼 아래에 잠깐 나옵니다). 실패하면 버튼 아래에 오류 문구가 나오고 버튼이 "다시 시도"로 바뀝니다. URL을 아직 넣지 않았으면 설정 위치를 알려 줍니다.
- 같은 보드는 10초에 한 번만 보냅니다. 등록된 보드만 보낼 수 있고, 요청은 다른 API와 같은 Host·Origin 검사를 거칩니다.

### 보낸 뒤 진행 표시

보내면 버튼 아래 오른쪽에 "에이전트 진행" 패널이 열리고, 보낸 건마다 단계가 세로 줄로 하나씩 켜집니다. 패널은 접어 둘 수 있고(브라우저가 기억), 아래 "지난 기록"에 이전에 보낸 건이 남습니다. 기록은 `~/canvas/boards/.hub-trail.json`(권한 0600, 보드마다 최근 10건)에 남아 새로고침해도 그대로입니다.

| 단계 | 누가 쓰나 | 언제 |
| --- | --- | --- |
| 보냈어요 | 허브 | 웹훅이 요청을 받아 준 순간(2xx) |
| 에이전트가 받았어요 | 에이전트(`hub status --state received`) | Bella가 웹훅으로 깨어나 피드백을 읽기 시작할 때 |
| 워커에게 넘겼어요 | 에이전트(`--state routed`) | 워커에게 전달했을 때. `--text`에 누구에게 넘겼는지 |
| 넘길 게 없어요 | 에이전트(`--state skipped`) | 넘길 일이 없을 때. `--text`에 이유 |
| 새 시안이 올라왔어요 · N개 | 허브 | 보낸 뒤 시안 파일이 추가·수정되면. 바뀐 카드로 가는 링크가 붙습니다 |

보드를 열어 둔 채로 시안 파일이 바뀌면 위쪽 가운데에 "새 시안이 올라왔어요 · N개" 띠가 뜨고(누를 때까지 남음), 바뀐 카드에 "새 시안" 리본이 붙습니다. "바뀐 시안 보기"를 누르면 그 카드들로 화면이 옮겨 가고, 카드를 누르면 리본이 사라집니다. 같은 순간 왼쪽 보드 목록도 다시 읽어 안 읽음 점과 시각이 화면과 맞습니다. 보드를 닫아 둔 사이에 올라온 시안은 다음에 열 때 같은 띠와 리본으로 한 번 알립니다.

#### Bella 자동화 프롬프트에 넣을 명령

웹훅 payload의 `board`, `sent_at`을 그대로 씁니다. Mac mini에서 실행합니다(허브가 꺼져 있어도 기록됩니다).

```sh
HC='node /Users/mako/canvas/app/bin/html-canvas.mjs'
$HC hub status "<board>" --sent-at "<sent_at>" --state received
$HC hub status "<board>" --sent-at "<sent_at>" --state routed --text "<워커 이름>에게 넘겼어요"
$HC hub status "<board>" --sent-at "<sent_at>" --state skipped --text "<넘기지 않은 이유>"
```

- `--sent-at`을 빼면 그 보드에서 가장 최근에 보낸 건에 붙습니다.
- `--text`는 500자까지, 패널에 그대로 보입니다. 비밀·경로를 넣지 마세요.
- 성공하면 `<board>	<state>	sent <sent_at>	<text>` 한 줄을 출력하고, 보낸 적이 없거나 `sent_at`이 맞지 않으면 오류로 끝납니다.

프로그램에서 HTTP로 보고하려면 `POST http://127.0.0.1:8792/b/<board>/api/agent/status`에 `{"state": "received", "text": "…", "sent_at": "…"}`와 `Authorization: Bearer <statusToken>`(`.hub-secrets.json`의 `statusToken`, 허브가 처음 뜰 때 만듭니다)을 보냅니다. 토큰이 없거나, Host가 `127.0.0.1`/`localhost`가 아니거나, `Cf-Connecting-Ip`·`X-Forwarded-For` 같은 프록시 헤더가 있으면 거절하므로 Cloudflare 터널로는 닿지 않습니다.

아이템 번호 바꾸기와 확인:

```sh
node ~/canvas/app/bin/html-canvas.mjs hub set <이름> --item 12
node ~/canvas/app/bin/html-canvas.mjs hub set <이름> --no-item
node ~/canvas/app/bin/html-canvas.mjs hub list   # 이름, 주소, 폴더, item 번호
```

## 다른 앱 안에 넣기 (`?embed=1`)

보드 주소 끝에 `?embed=1`을 붙이면(`https://canvas.makko.world/b/<이름>/?embed=1`) 왼쪽 보드 목록(LNB)과 접기 버튼, `[`·`⌘\` 단축키가 빠집니다. 자기 보드 목록을 옆에 두는 앱(Usage Meter 메인 창 등)이 보드 화면만 띄울 때 씁니다. 핀·결정·댓글, "에이전트에게 보내기", 진행 패널, 새 시안 알림은 그대로 동작하고, 열면 읽음으로 기록하는 것도 같습니다. 한 장씩 보기는 같은 페이지 안에서 열리므로 주소의 `?embed=1`이 유지되고, `/b/<이름>`처럼 끝 `/`가 빠진 주소로 열어도 리디렉션이 쿼리를 그대로 넘깁니다. 매개변수가 없으면 예전과 같습니다.

## 안 읽음 표시와 API

보드 목록(LNB)과 허브 첫 화면의 파란 점은 "마지막으로 연 뒤 시안 파일이 추가·수정된 보드"입니다. 오너가 남긴 결정·댓글은 세지 않습니다. 마지막으로 연 시각은 허브가 `~/canvas/boards/.hub-seen.json`(권한 0600, `{"<이름>": ISO}`)에 기록하므로 어느 브라우저든, 메뉴 막대 앱(Usage Meter)처럼 `/api/boards`를 읽는 다른 도구든 같은 상태를 봅니다. 보드 페이지를 열면 뷰어가 `POST /b/<이름>/api/seen`을 호출해 읽음으로 바꿉니다. 예전처럼 브라우저 localStorage에만 있던 기록은, 허브에 기록이 하나도 없을 때 처음 연 브라우저가 한 번만 옮겨 담습니다(그 브라우저가 몰랐던 보드는 예전 첫 방문처럼 읽음으로 칩니다).

| 메서드·경로 | 설명 |
| --- | --- |
| `GET /api/boards` | 보드마다 `name`, `title`(`.hub.json`의 `boards.<이름>.title`, 없으면 이름), `path`, `url`(외부 보드 주소, `.hub.json` `url` 기준), `item`, `missing`, `updated`(시안 파일 기준 마지막 수정, ISO), `seenAt`(마지막 열람, ISO 또는 `null`), `unread`(`updated`가 `seenAt`보다 나중이거나 한 번도 안 열었으면 `true`), `modified`(결정·댓글 저장까지 포함한 마지막 수정), `changed`(`updated`와 같음), `frames`·`decisions`·`adopted`·`notes`. 응답 헤더 `ETag`, `X-Boards-Changed`(목록이 마지막으로 바뀐 시각, ISO). |
| `GET /api/boards` + `If-None-Match: <ETag>` 또는 `?since=<X-Boards-Changed 값>` | 목록이 그대로면 본문 없이 `304`. 1~5분 간격으로 물어봐도 부담이 없습니다. |
| `POST /b/<이름>/api/seen` (`{}`) | 지금 읽음으로 기록. `{name, seenAt, updated, unread: false}` |
| `POST /api/seen` (`{"boards": {"<이름>": ISO}}`) | 한 번만 쓰는 옮겨 담기. 허브에 기록이 없는 등록된 보드만 채웁니다. `{seen}` |
| `GET`·`POST /b/<이름>/api/agent` | 에이전트에게 보내기 상태(`trail`: 최근 보낸 건, 최신 순 `{at, steps: [{state, at, text?, frames?}]}`)와 보내기 |
| `POST /b/<이름>/api/agent/status` | 에이전트의 진행 보고. 이 컴퓨터에서 토큰과 함께만. [보낸 뒤 진행 표시](#보낸-뒤-진행-표시) 참고 |
| `GET`·`POST /api/settings` | 웹훅 설정 여부, 저장·지우기 |

예: `curl -s -H 'If-None-Match: "<ETag>"' -o /dev/null -w '%{http_code}' http://127.0.0.1:8792/api/boards` → 바뀐 게 없으면 `304`.

## 실행 파일 고정과 상시 실행

LaunchAgent는 작업용 저장소가 아니라 머지된 커밋을 고정한 별도 체크아웃(`~/canvas/app`)을 실행합니다.

```sh
git clone https://github.com/mako-inc/html-canvas.git ~/canvas/app
git -C ~/canvas/app checkout --detach <머지 커밋>
~/canvas/app/scripts/hub/install-launchagent.sh ~/canvas/app
```

설치 스크립트는 `~/Library/LaunchAgents/world.makko.html-canvas.plist`를 쓰고(KeepAlive, `127.0.0.1:8792`, `--allow-host canvas.makko.world`, `--lang ko`, 로그 `~/Library/Logs/html-canvas.log`) 바로 다시 띄웁니다. 값은 `HUB_LABEL`, `HUB_ROOT`, `HUB_PORT`, `HUB_ALLOW_HOST`, `HUB_LANG`, `HUB_LOG`, `NODE_BIN` 환경 변수로 바꿀 수 있습니다.

허브 목록과 뷰어는 `--lang`으로 정한 언어(기본 설치는 한국어)로 열리고, 각 보드의 `feedback.md`도 같은 언어로 씁니다. 뷰어 도구 막대의 지구본 메뉴에서 고른 언어는 브라우저에 저장되어 목록 화면에도 적용됩니다. `HUB_LANG=` (빈 값)으로 설치하면 브라우저 언어를 따릅니다.

## 갱신

```sh
git -C ~/canvas/app fetch origin
git -C ~/canvas/app checkout --detach <새 머지 커밋>
launchctl kickstart -k gui/$(id -u)/world.makko.html-canvas
```

Node 경로가 바뀌었으면 설치 스크립트를 다시 실행합니다. 상태 확인은 `launchctl print gui/$(id -u)/world.makko.html-canvas`, `curl -s http://127.0.0.1:8792/api/boards`, 로그는 `tail -f ~/Library/Logs/html-canvas.log`입니다.

## 보안

- 서버는 `127.0.0.1`에만 바인드합니다. 외부 노출과 인증은 Cloudflare Tunnel과 Access가 맡습니다.
- `Host`가 `127.0.0.1:<포트>`, `localhost:<포트>`, `--allow-host`로 준 이름일 때만 응답하고, 저장 요청의 `Origin`도 같은 이름이어야 합니다.
- "에이전트에게 보내기"(`POST /b/<이름>/api/agent`), 읽음 기록(`POST /b/<이름>/api/seen`, `POST /api/seen`), 웹훅 설정(`POST /api/settings`)도 같은 검사를 거치고 `Content-Type: application/json`만 받습니다. 웹훅 URL은 `https://`(이 컴퓨터 주소만 `http://`)만 받고, 응답·오류 문구에 URL을 넣지 않습니다.
- 시안 미리보기는 기존 뷰어와 같은 샌드박스(`sandbox="allow-scripts"`, `srcdoc`)에서 실행됩니다. 원본 HTML·`state.json`은 웹 경로로 열리지 않습니다.
