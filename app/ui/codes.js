// Одна карточка кода для «Кодов»: Crockford, группы по 4 символа.
//
// Кодов два и значения у них разные: код восстановления — 32 символа,
// код сохранения — 26. Показ один: та же карточка «Перепиши на бумагу»,
// те же группы и то же копирование. В файл ни один из кодов не входит.

import { el, button } from './dom.js';

export const PAPER_TITLE = 'Перепиши на бумагу';

// Убирает пробелы и дефисы, поднимает регистр и режет по 4 символа.
// Алфавит Crockford не проверяет: это делает decode* на входе.
export function groupCode(code) {
  const clean = String(code ?? '')
    .replace(/[\s-]/g, '')
    .toUpperCase();
  return clean.replace(/(.{4})(?=.)/g, '$1-');
}

export function codeCellsText(code) {
  return groupCode(code).split('-');
}

function selectContents(node) {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(node);
  selection.removeAllRanges();
  selection.addRange(range);
  node.focus();
}

// Карточка: заголовок «Перепиши на бумагу», подпись с длиной и сами
// группы. Код копируется нажатием по нему и кнопкой; если буфер запрещён,
// кнопка выделяет текст, а не молчит.
export function codeCard(app, { code, label, ariaLabel = null }) {
  const block = el('div', {
    class: 'code',
    tabindex: '0',
    role: 'button',
    'aria-label': ariaLabel ?? `Скопировать ${label}`,
    title: 'Скопировать код',
  });
  for (const group of codeCellsText(code)) {
    block.append(el('span', { class: 'code-cell', text: group }));
  }

  const copy = button('Скопировать', { kind: 'secondary' });
  let fallback = false;

  async function copyCode() {
    if (fallback) {
      selectContents(block);
      return;
    }
    const ok = await app.clipboard.copy(
      code,
      label,
      'не удалось скопировать: выделите код и нажмите Ctrl+C',
    );
    if (ok) {
      app.toast('Код скопирован');
      return;
    }
    fallback = true;
    copy.textContent = 'Выделить';
  }

  copy.addEventListener('click', () => {
    void copyCode();
  });
  block.addEventListener('click', () => {
    void copyCode();
  });
  block.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    void copyCode();
  });

  const node = el(
    'section',
    { class: 'paper-card' },
    el('p', { class: 'paper-card-title', text: PAPER_TITLE }),
    el('p', { class: 'paper-card-label', text: label }),
    block,
    el('div', { class: 'actions' }, copy),
  );

  return { node, block };
}
