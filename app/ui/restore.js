// Восстановление копии с сервера на новом устройстве (docs/sync-plan.md §6).
// Пароль и код здесь не сохраняются: из них выводятся id и token, а K сразу
// затирается. Локальный файл пишется только после успешной расшифровки.

import {
  el,
  heading,
  button,
  textButton,
  iconButton,
  banner,
  passwordField,
  labelFor,
  hint,
  focusHeading,
} from './dom.js';
import { backIcon } from './icons.js';
import {
  decodeSyncCode,
  deriveSyncKeys,
  encodeSyncCode,
} from '../../src/sync-keys.js';
import { syncGet } from '../lib/sync-net.js';
import { unlockWith } from '../lib/repo.js';
import {
  RESTORE_BAD_CODE,
  RESTORE_CREATE_WARNING,
  checkCopy,
  foundCopyText,
  restoreErrorText,
  writeCopy,
} from '../lib/restore.js';

export function renderRestore(app) {
  const localExists =
    typeof app.vaultText === 'string' && app.vaultText !== '';
  const noStorage = Boolean(app.storeError);
  const page = el('div', { class: 'page page-narrow' });
  const back = iconButton('Назад', '', () => leave());
  back.replaceChildren(backIcon());
  page.append(
    el(
      'div',
      { class: 'screen-header' },
      back,
      heading('Восстановить с сервера'),
      el('span', { class: 'header-spacer' }),
    ),
  );
  page.append(
    el('p', {
      class: 'text',
      text:
        'Введите мастер-пароль и код сохранения. Приложение проверит, есть ' +
        'ли копия на сервере, и покажет её дату и размер.',
    }),
  );
  if (noStorage) {
    page.append(
      banner(
        'браузер не дал локальное хранилище (IndexedDB). Закройте приватное ' +
          'окно или разрешите данные сайта и перезагрузите страницу',
        { danger: true },
      ),
    );
  }

  const passwordId = 'restore-password';
  const codeId = 'restore-code';
  const passwordControl = passwordField(passwordId, {
    autocomplete: 'current-password',
  });
  const password = passwordControl.input;
  const code = el('input', {
    id: codeId,
    class: 'input',
    type: 'text',
    autocomplete: 'off',
    autocapitalize: 'characters',
    spellcheck: 'false',
    placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX-XX',
  });
  const passwordError = el('p', { class: 'error', role: 'status', hidden: true });
  const codeError = el('p', { class: 'error', role: 'status', hidden: true });
  const submit = button('Проверить сервер', { type: 'submit', disabled: noStorage });
  const cancel = textButton('Отмена', () => leave());
  const result = el('div', { class: 'banner-slot' });

  const form = el(
    'form',
    { class: 'form', novalidate: true },
    el(
      'div',
      { class: 'field' },
      labelFor(passwordId, 'Мастер-пароль'),
      passwordControl.node,
      passwordError,
    ),
    el(
      'div',
      { class: 'field' },
      labelFor(codeId, 'Код сохранения (26 символов)'),
      code,
      codeError,
    ),
    el('div', { class: 'actions' }, submit),
    cancel,
  );
  page.append(form, result);

  let attempt = null;
  let found = null;
  let busy = false;

  function stopAttempt() {
    if (!attempt) return;
    attempt.password = null;
    if (attempt.sBytes && typeof attempt.sBytes.fill === 'function') {
      attempt.sBytes.fill(0);
    }
    attempt = null;
  }

  // Ключ открытой копии живёт до записи или до ухода с экрана. Его нельзя
  // оставлять в памяти, если человек передумал.
  function dropFound() {
    if (found && found.opened && found.opened.masterKey) {
      found.opened.masterKey.fill(0);
    }
    found = null;
  }

  function leave() {
    if (busy) return;
    dropFound();
    stopAttempt();
    app.back();
  }

  function showForm({ clearCode = false } = {}) {
    result.replaceChildren();
    form.hidden = false;
    if (clearCode) code.value = '';
    submit.disabled = noStorage;
    submit.textContent = 'Проверить сервер';
    busy = false;
    if (clearCode || password.value === '') password.focus();
    else code.focus();
  }

  function showPanel({
    title,
    text,
    buttons = [],
    note = null,
    danger = false,
  }) {
    form.hidden = true;
    const box = el('section', { class: 'section' });
    box.append(el('h2', { class: 'h2', text: title }));
    if (text) box.append(el('p', { class: 'text dialog-pre', text }));
    if (note) box.append(hint(note));
    if (buttons.length > 0) {
      box.append(el('div', { class: 'actions' }, buttons));
    }
    if (danger) box.classList.add('danger-panel');
    result.replaceChildren(box);
    const first = box.querySelector('button');
    if (first) first.focus();
  }

  function retryButton(current) {
    return button('Повторить', {
      kind: 'secondary',
      onclick: () => {
        void fetchCopy(current);
      },
    });
  }

  function showFailure(status, retryAfter, current) {
    if (status === 404) {
      const buttons = [
        button('Проверить другой код', {
          kind: 'secondary',
          onclick: () => {
            stopAttempt();
            showForm({ clearCode: true });
          },
        }),
      ];
      if (!localExists) {
        buttons.push(
          button('Создать новое хранилище', {
            kind: 'secondary',
            onclick: () => {
              stopAttempt();
              app.reset('create');
            },
          }),
        );
      }
      buttons.push(
        button('Отмена', {
          kind: 'secondary',
          onclick: () => {
            stopAttempt();
            app.back();
          },
        }),
      );
      showPanel({
        title: 'Копии нет',
        text: restoreErrorText(404),
        note: localExists ? null : RESTORE_CREATE_WARNING,
        buttons,
      });
      return;
    }
    const network = status === 0;
    showPanel({
      title: network ? 'Сервер недоступен' : 'Ошибка сервера',
      text: restoreErrorText(status, retryAfter),
      danger: true,
      buttons: [
        retryButton(current),
        button('Отмена', {
          kind: 'secondary',
          onclick: () => {
            stopAttempt();
            app.back();
          },
        }),
      ],
    });
  }

  function showFound(copy, current, checkedAttempt, localCount) {
    showPanel({
      title: localExists ? 'Найдена копия на сервере' : 'Копия найдена',
      text: foundCopyText({
        lastModified: copy.lastModified,
        bytes: copy.bytes,
        etag: copy.etag,
        entryCount: copy.entryCount,
        latestUpdatedAt: copy.latestUpdatedAt,
        localExists,
        localCount,
        lastUploadAt: app.settings['sync.lastUploadAt'],
        lastUploadSeq: Number(app.settings['sync.lastUploadSeq']),
      }),
      buttons: [
        button('Отмена', {
          kind: 'secondary',
          onclick: () => {
            dropFound();
            stopAttempt();
            app.back();
          },
        }),
        button(localExists ? 'Заменить' : 'Загрузить', {
          onclick: () => {
            void commit(copy, checkedAttempt);
          },
        }),
      ],
    });
  }

  async function remember(key, value) {
    try {
      await app.writeSetting(key, value);
    } catch {
      if (value === undefined || value === null) delete app.settings[key];
      else app.settings[key] = value;
    }
  }

  async function commit(copy, current) {
    if (busy) return;
    busy = true;
    showPanel({ title: 'Запись', text: 'Записываем копию в это хранилище…' });
    try {
      await writeCopy(app.store, copy);
    } catch (error) {
      busy = false;
      showPanel({
        title: 'Не удалось записать',
        text:
          `Копия скачана, но браузер не дал записать её: ` +
          `${app.describeError(error)}. Локальные данные не изменены.`,
        danger: true,
        buttons: [
          button('Повторить', {
            onclick: () => {
              void commit(copy, current);
            },
          }),
          button('Отмена', {
            kind: 'secondary',
            onclick: () => {
              dropFound();
              stopAttempt();
              app.back();
            },
          }),
        ],
      });
      return;
    }

    if (app.session) app.wipeSession();
    app.vaultText = copy.text;
    app.vault = copy.vault;
    app.vaultLoadError = null;
    app.listQuery = '';
    const storedCode = encodeSyncCode(current.sBytes);
    await remember('sync.s', storedCode);
    await remember('sync.cardConfirmed', true);
    for (const key of [
      'sync.lastUploadAt',
      'sync.lastUploadBytes',
      'sync.lastETag',
      'sync.lastUploadSeq',
    ]) {
      await remember(key, undefined);
    }

    const opened = copy.opened;
    found = null; // ключ теперь принадлежит сеансу
    busy = false;
    stopAttempt();
    // Пинкод был привязан к прежнему файлу: с восстановленной копией он
    // не работает, поэтому запись устройства удаляется.
    try {
      await app.writeSetting('pin', undefined);
    } catch {
      delete app.settings.pin;
    }
    app.startSession(copy.vault, opened);
    app.reset('list');
    app.toast(
      copy.entryCount === 0
        ? 'Хранилище восстановлено. Записей пока нет.'
        : `Хранилище восстановлено. Записей: ${copy.entryCount}.`,
    );
  }

  // Число записей на устройстве лежит внутри зашифрованного тела. Если
  // хранилище уже открыто, счётчик известен; иначе пробуем открыть его тем же
  // паролем, который ввели для копии. Не открылось — честно пишем, что число
  // неизвестно, и не мешаем восстановлению.
  async function localEntryCount(password) {
    if (!localExists) return 0;
    if (app.session && Array.isArray(app.session.entries)) {
      return app.session.entries.length;
    }
    if (!app.vault) return null;
    let opened;
    try {
      opened = await unlockWith(app.vault, { kind: 'password', secret: password });
    } catch {
      return null;
    }
    const count = opened.entries.length;
    opened.masterKey.fill(0);
    return count;
  }

  async function fetchCopy(current) {
    if (busy) return;
    busy = true;
    form.hidden = true;
    result.replaceChildren(
      el('p', { class: 'text', role: 'status', text: 'Проверяем сервер…' }),
    );

    let keys;
    try {
      keys = await deriveSyncKeys(current.password, current.sBytes);
    } catch {
      busy = false;
      showForm();
      codeError.hidden = false;
      codeError.textContent = 'не удалось вычислить код сохранения';
      return;
    }
    keys.k.fill(0);

    const response = await syncGet({ id: keys.id, token: keys.token });
    if (app.screen !== 'restore') {
      busy = false;
      stopAttempt();
      return;
    }
    if (response.status !== 200) {
      busy = false;
      showFailure(response.status, response.retryAfter, current);
      return;
    }

    const copy = await checkCopy({
      bytes: response.bytes,
      etag: response.etag,
      contentLength: response.size,
      lastModified: response.lastModified,
      password: current.password,
    });
    if (app.screen !== 'restore') {
      busy = false;
      if (copy.ok) copy.opened.masterKey.fill(0);
      stopAttempt();
      return;
    }
    busy = false;
    if (!copy.ok) {
      showPanel({
        title: 'Копия не открылась',
        text: copy.text,
        danger: true,
        buttons: [
          button('Повторить ввод', {
            onclick: () => {
              stopAttempt();
              showForm();
            },
          }),
          button('Отмена', {
            kind: 'secondary',
            onclick: () => {
              stopAttempt();
              app.back();
            },
          }),
        ],
      });
      return;
    }
    const localCount = await localEntryCount(current.password);
    if (app.screen !== 'restore') {
      copy.opened.masterKey.fill(0);
      stopAttempt();
      return;
    }
    found = copy;
    showFound(copy, current, current, localCount);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (busy || noStorage) return;
    passwordError.hidden = true;
    codeError.hidden = true;
    if (password.value === '') {
      passwordError.hidden = false;
      passwordError.textContent = 'введите мастер-пароль';
      password.focus();
      return;
    }
    let sBytes;
    try {
      sBytes = decodeSyncCode(code.value);
    } catch {
      codeError.hidden = false;
      codeError.textContent = RESTORE_BAD_CODE;
      code.focus();
      return;
    }
    stopAttempt();
    attempt = {
      password: password.value,
      sBytes,
      code: encodeSyncCode(sBytes),
    };
    password.value = '';
    void fetchCopy(attempt);
  });

  page.append(
    hint(
      'Пароль и код не сохраняются. Из них вычисляется адрес копии; сам код ' +
        'на сервер не уходит.',
    ),
  );
  page.append(
    el(
      'p',
      { class: 'text about-link' },
      el('a', { href: './about.html', text: 'О приложении' }),
    ),
  );

  app.cleanup = null;
  app.root.replaceChildren(page);
  focusHeading(page);
}
