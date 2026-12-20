// Every string the hub page shows, in one place, so it can move into the
// shared i18n table later. The viewer itself keeps its own strings.
export const hubText = {
  ko: {
    lang: 'ko',
    title: '캔버스 보드',
    empty: '등록된 보드가 없습니다. `html-canvas hub add <이름> <폴더>`로 등록합니다.',
    name: '보드',
    updated: '마지막 수정',
    frames: '시안',
    decisions: '결정',
    notes: '댓글',
    missing: '없음',
    missingHint: '링크 대상 폴더가 없습니다',
    error: '읽기 오류',
    notFound: '보드를 찾을 수 없습니다.',
    back: '보드 목록',
  },
  en: {
    lang: 'en',
    title: 'Canvas boards',
    empty: 'No boards yet. Register one with `html-canvas hub add <name> <folder>`.',
    name: 'Board',
    updated: 'Last modified',
    frames: 'Prototypes',
    decisions: 'Decisions',
    notes: 'Comments',
    missing: 'Missing',
    missingHint: 'The linked folder no longer exists',
    error: 'Read error',
    notFound: 'Board not found.',
    back: 'All boards',
  },
};

export function pickText(acceptLanguage = '') {
  const first = String(acceptLanguage).split(',')[0].trim().toLowerCase();
  return first.startsWith('en') ? hubText.en : hubText.ko;
}
