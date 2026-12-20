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
- 워크트리를 지우면 목록에 "누락"으로 표시됩니다. `hub rm`으로 정리합니다.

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
- 시안 미리보기는 기존 뷰어와 같은 샌드박스(`sandbox="allow-scripts"`, `srcdoc`)에서 실행됩니다. 원본 HTML·`state.json`은 웹 경로로 열리지 않습니다.
