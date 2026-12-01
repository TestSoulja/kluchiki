// Копия на сервере и код сохранения (docs/sync-plan.md §4.1, §4.7, §4.8, §5).
// Отдельного экрана «Синхронизация» больше нет: блоки живут на общем экране
// «Экспорт, импорт и копия». Пароль нужен, чтобы вывести K: MK сеанса для
// этого не годится, а из отпечатка или кода восстановления K не получается.

import {
  el,
  button,
  textButton,
  banner,
  passwordField,
  labelFor,
  hint,
  checkbox,
} from './dom.js';
import * as repo from '../lib/repo.js';
import { randomBytes, toHex, utf8 } from '../../src/bytes.js';
import { sha256 } from '../../src/kdf.js';
import {
  decodeSyncCode,
  deriveSyncKeys,
  encodeSyncCode,
  SYNC_S_BYTES,
} from '../../src/sync-keys.js';
import {
  CARD_MISSING,
  CARD_NEW,
  CARD_SHOW,
  NETWORK_TEXT,
  OVERSIZE_TEXT,
  P1_TEXT,
  P2_TEXT,
  P4_TEXT,
  P6_TEXT,
  P7_TEXT,
  SYNC_BLOB_LIMIT,
  etagHash,
  groupSyncCode,
  overwriteText,
  persistenceState,
  persistenceValue,
  persistenceWarning,
  sameEtag,
  savedText,
  uploadErrorText,
  uploadState,
} from '../lib/sync.js';
import { syncHead, syncPut } from '../lib/sync-net.js';

function showDialog({ title, text, buttons, wide = false }) {
  return new Promise((resolve) => {
    const actions = el('div', { class: 'dialog-actions' });
    const dialog = el(
      'dialog',
      { class: `dialog${wide ? ' dialog-card' : ''}` },
      el('h2', { class: 'dialog-title', text: title }),
      el('p', { class: 'dialog-text dialog-pre', text }),
    );
    for (const item of buttons) {
      const control = button(item.label, {
        kind: item.kind ?? 'secondary',
        onclick: () => dialog.close(item.value),
      });
      actions.append(control);
    }
    dialog.append(actions);
    dialog.addEventListener('close', () => {
      const value = dialog.returnValue;
      dialog.remove();
      resolve(value);
    });
    document.body.append(dialog);
    dialog.showModal();
    const first = actions.querySelector('button');
    if (first) first.focus();
  });
}

function showCloseDialog(title, text) {
  return showDialog({
    title,
    text,
    buttons: [{ label: 'Закрыть', value: 'close', kind: 'primary' }],
  });
}

// Возвращает true, если человек выбрал повтор.
async function showRetryDialog(text, retryLabel) {
  const value = await showDialog({
    title: 'Сохранить онлайн',
    text,
    buttons: [
      { label: 'Отмена', value: 'cancel', kind: 'secondary' },
      { label: retryLabel, value: 'retry', kind: 'primary' },
    ],
  });
  return value === 'retry';
}

function askMasterPassword(app) {
  return new Promise((resolve) => {
    if (!app.session) {
      resolve(null);
      return;
    }
    let settled = false;
    const id = 'sync-master-password';
    const control = passwordField(id, { autocomplete: 'current-password' });
    const error = el('p', { class: 'error', role: 'status', hidden: true });
    const cancel = el('button', {
      type: 'button',
      class: 'btn btn-secondary',
      text: 'Отмена',
    });
    const okay = el('button', {
      type: 'submit',
      class: 'btn btn-primary',
      text: 'Продолжить',
    });
    const form = el(
      'form',
      { class: 'dialog-form', novalidate: true },
      el(
        'div',
        { class: 'field' },
        labelFor(id, 'Мастер-пароль'),
        control.node,
        error,
      ),
      el('div', { class: 'dialog-actions' }, cancel, okay),
    );
    const dialog = el(
      'dialog',
      { class: 'dialog' },
      el('h2', { class: 'dialog-title', text: 'Мастер-пароль' }),
      el('p', {
        class: 'dialog-text',
        text:
          'Без мастер-пароля нельзя вычислить код сохранения. ' +
          'Пароль не сохраняется.',
      }),
      form,
    );
    function finish(value) {
      if (settled) return;
      settled = true;
      control.input.value = '';
      dialog.close();
      dialog.remove();
      resolve(value);
    }
    cancel.addEventListener('click', () => finish(null));
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(null);
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      error.hidden = true;
      const value = control.input.value;
      if (value === '') {
        error.hidden = false;
        error.textContent = 'введите мастер-пароль';
        control.input.focus();
        return;
      }
      okay.disabled = true;
      okay.textContent = 'Проверяем…';
      const okayPassword = await repo.verifyMasterPassword(
        app.vault,
        app.session ? app.session.masterKey : null,
        value,
      );
      if (!okayPassword) {
        error.hidden = false;
        error.textContent = 'пароль не подходит';
        okay.disabled = false;
        okay.textContent = 'Продолжить';
        control.input.focus();
        return;
      }
      finish(value);
    });
    document.body.append(dialog);
    dialog.showModal();
    control.input.focus();
  });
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

function showSyncCard(app, { code, mode }) {
  return new Promise((resolve) => {
    const formatted = groupSyncCode(code);
    const model = mode === 'new' ? CARD_NEW : CARD_SHOW;
    // Код — цель нажатия: тап по нему копирует 26 символов без дефисов.
    // tabindex="0" оставляет блок доступным с клавиатуры (Enter/Space).
    const block = el('div', {
      class: 'code',
      tabindex: '0',
      role: 'button',
      'aria-label': 'Скопировать код сохранения, 26 символов',
      title: 'Скопировать код',
    });
    for (const group of formatted.split('-')) {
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
        'Код сохранения',
        'не удалось скопировать: выделите код и нажмите Ctrl+C',
      );
      if (ok) {
        app.toast('Код скопирован');
        return;
      }
      // Прежнее поведение: кнопка становится «Выделить код».
      fallback = true;
      copy.textContent = 'Выделить код';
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

    const actions = el('div', { class: 'dialog-actions' });
    actions.append(copy);

    let agree = null;
    let agreeLabel = null;
    if (mode === 'new') {
      const pair = checkbox('sync-card-agree', 'Я записал(а) код');
      agree = pair.input;
      agreeLabel = pair.label;
      const proceed = button('Я записал(а) код, продолжить', {
        type: 'button',
        disabled: true,
      });
      agree.addEventListener('change', () => {
        proceed.disabled = !agree.checked;
      });
      proceed.addEventListener('click', () => finish(true));
      actions.append(proceed);
    } else {
      actions.append(
        button('Скрыть', {
          kind: 'primary',
          onclick: () => finish(false),
        }),
      );
    }

    const dialog = el(
      'dialog',
      { class: 'dialog dialog-card' },
      el('h2', { class: 'dialog-title', text: model.title }),
    );
    if (mode === 'new') {
      dialog.append(el('p', { class: 'dialog-text', text: CARD_NEW.label }));
    }
    dialog.append(block);
    for (const text of model.paragraphs) {
      dialog.append(el('p', { class: 'dialog-text', text }));
    }
    if (agreeLabel) dialog.append(agreeLabel);
    dialog.append(actions);

    let settled = false;
    function finish(value) {
      if (settled) return;
      settled = true;
      dialog.close();
      dialog.remove();
      resolve(value);
    }
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(false);
    });

    document.body.append(dialog);
    dialog.showModal();
    // Фокус на самом коде и прокрутка в начало: заголовок и все 26 символов
    // видны сразу. Чекбокс не фокусируем — иначе браузер прокручивает
    // модалку вниз и код уходит за верх (баг 0.9.0).
    block.focus();
    dialog.scrollTop = 0;
  });
}

function showPersistenceWarning(app, value) {
  return new Promise((resolve) => {
    const okay = button('Понятно', {
      kind: 'primary',
      onclick: () => dialog.close('ok'),
    });
    const install = el('a', {
      class: 'btn btn-secondary',
      href: './about.html#install',
      target: '_blank',
      rel: 'noopener',
      text: 'Как добавить на экран «Домой»',
    });
    const dialog = el(
      'dialog',
      { class: 'dialog dialog-card' },
      el('h2', { class: 'dialog-title', text: 'Хранение в браузере' }),
      el('p', {
        class: 'dialog-text dialog-pre',
        text: persistenceWarning(value),
      }),
      el('div', { class: 'dialog-actions' }, okay, install),
    );
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve();
    });
    document.body.append(dialog);
    dialog.showModal();
    okay.focus();
  });
}

async function ensurePersistence(app) {
  if (app.settings['sync.persisted'] !== undefined) {
    return app.settings['sync.persisted'];
  }
  const result = await app.requestPersist();
  const value = persistenceValue(result);
  try {
    await app.writeSetting('sync.persisted', value);
  } catch {
    app.settings['sync.persisted'] = value;
  }
  if (value !== 'granted' && app.settings['sync.persistWarned'] !== true) {
    await showPersistenceWarning(app, value);
    try {
      await app.writeSetting('sync.persistWarned', true);
    } catch {
      app.settings['sync.persistWarned'] = true;
    }
  }
  return value;
}

async function remember(app, key, value) {
  try {
    await app.writeSetting(key, value);
  } catch {
    // Копия на сервере уже лежит; статус в памяти честнее пустого места.
    app.settings[key] = value;
  }
}

function idleText(app) {
  return `Копия на сервере: ${uploadState(app.settings).text}`;
}

function readStoredCode(app) {
  const value = app.settings['sync.s'];
  if (typeof value !== 'string' || value === '') return null;
  try {
    const bytes = decodeSyncCode(value);
    return { code: encodeSyncCode(bytes), bytes };
  } catch {
    return { code: null, bytes: null };
  }
}

// Блок «Копия на сервере» для общего экрана. Вся работа с сетью и
// подтверждениями остаётся здесь: transfer только ставит блок на страницу.
export function serverCopySection(app) {
  const message = el('div', { class: 'banner-slot' });
  const statusLine = el('p', {
    class: 'hint',
    'aria-live': 'polite',
    text: idleText(app),
  });
  const save = button('Сохранить онлайн');

  let busy = false;
  function setBusy(value) {
    busy = value;
    save.disabled = value;
    save.textContent = value ? 'Проверяем…' : 'Сохранить онлайн';
  }
  function showError(text) {
    message.replaceChildren(banner(text, { danger: true }));
    statusLine.textContent = idleText(app);
  }
  function clearError() {
    message.replaceChildren();
  }

  const passwordSlot = app.vault.slots.some((slot) => slot.kind === 'password');

  async function runUpload(context) {
    if (!app.session) {
      app.reset('unlock');
      return;
    }
    if (app.screen !== 'transfer') return;
    clearError();
    const text =
      typeof app.vaultText === 'string'
        ? app.vaultText
        : await app.store.readVault();
    if (typeof text !== 'string') {
      showError('Файл хранилища не найден: отправлять нечего.');
      return;
    }
    const body = utf8(text);
    if (body.length > SYNC_BLOB_LIMIT) {
      showError(OVERSIZE_TEXT);
      return;
    }
    setBusy(true);
    statusLine.textContent = 'Проверяем сервер…';

    let keys;
    try {
      keys = await deriveSyncKeys(context.password, context.sBytes);
    } catch {
      setBusy(false);
      showError('Не удалось вычислить код сохранения.');
      return;
    }
    // K после вывода id/token больше не нужен: в памяти остаются только
    // адрес ячейки и право, а не ключ, из которого их можно вывести снова.
    keys.k.fill(0);
    const bodyHash = toHex(await sha256(body));

    async function retryOrStop(text, label) {
      setBusy(false);
      statusLine.textContent = idleText(app);
      if (app.screen !== 'transfer') return;
      const retry = await showRetryDialog(text, label);
      if (retry) await runUpload(context);
    }

    async function put(etag) {
      if (app.screen !== 'transfer') return;
      setBusy(true);
      statusLine.textContent = 'Отправляем…';
      const result = await syncPut({
        id: keys.id,
        token: keys.token,
        body,
        etag,
      });
      if (result.status === 200 || result.status === 201) {
        const at = new Date().toISOString();
        const previousSeq = Number(app.settings['sync.lastUploadSeq']);
        const seq =
          Number.isInteger(previousSeq) && previousSeq >= 0 ? previousSeq : 0;
        await remember(app, 'sync.lastUploadAt', at);
        await remember(app, 'sync.lastUploadBytes', body.length);
        await remember(app, 'sync.lastETag', etagHash(result.etag) || bodyHash);
        await remember(app, 'sync.lastUploadSeq', seq + 1);
        setBusy(false);
        if (app.screen === 'transfer') {
          app.replace('transfer');
          await showCloseDialog(
            'Копия сохранена',
            savedText({ at, size: body.length, etag: result.etag }),
          );
        }
        // Для старого хранилища persist() просят после первого успешного
        // PUT; для нового он уже спрошен при показе кода (§4.7).
        if (app.screen === 'transfer') await ensurePersistence(app);
        return;
      }
      if (result.status === 412) {
        await retryOrStop(P6_TEXT, 'Проверить снова');
        return;
      }
      if (result.status === 404) {
        await retryOrStop(P7_TEXT, 'Повторить');
        return;
      }
      if (result.status === 429) {
        await retryOrStop(
          uploadErrorText(429, result.retryAfter),
          'Повторить',
        );
        return;
      }
      if (result.status === 413) {
        setBusy(false);
        showError(OVERSIZE_TEXT);
        return;
      }
      if (
        result.status === 400 ||
        result.status === 401 ||
        result.status === 409 ||
        result.status === 507
      ) {
        setBusy(false);
        showError(uploadErrorText(result.status, result.retryAfter));
        return;
      }
      await retryOrStop(NETWORK_TEXT, 'Повторить');
    }

    const head = await syncHead({ id: keys.id, token: keys.token });
    if (app.screen !== 'transfer') return;
    if (head.status === 0) {
      await retryOrStop(P4_TEXT, 'Повторить');
      return;
    }
    if (head.status === 404) {
      setBusy(false);
      statusLine.textContent = idleText(app);
      const send = await showDialog({
        title: 'Сохранить онлайн',
        text: P1_TEXT,
        buttons: [
          { label: 'Отмена', value: 'cancel', kind: 'secondary' },
          { label: 'Отправить', value: 'send', kind: 'primary' },
        ],
      });
      if (send === 'send') await put(null);
      return;
    }
    if (head.status === 200) {
      setBusy(false);
      statusLine.textContent = idleText(app);
      if (sameEtag(head.etag, bodyHash)) {
        await showCloseDialog('Копия на сервере', P2_TEXT);
        return;
      }
      const answer = await showDialog({
        title: 'На сервере уже есть копия',
        text: overwriteText({
          lastModified: head.lastModified,
          size: head.size,
          etag: head.etag,
          lastUploadAt: app.settings['sync.lastUploadAt'],
        }),
        buttons: [
          { label: 'Отмена', value: 'cancel', kind: 'secondary' },
          { label: 'Перезаписать', value: 'overwrite', kind: 'primary' },
        ],
        wide: true,
      });
      if (answer === 'overwrite') await put(head.etag);
      return;
    }
    if (head.status === 429) {
      await retryOrStop(
        uploadErrorText(429, head.retryAfter),
        'Повторить',
      );
      return;
    }
    if (
      head.status === 400 ||
      head.status === 401 ||
      head.status === 409 ||
      head.status === 507
    ) {
      setBusy(false);
      showError(uploadErrorText(head.status, head.retryAfter));
      return;
    }
    await retryOrStop(P4_TEXT, 'Повторить');
  }

  async function saveOnline() {
    if (busy) return;
    if (!app.session) {
      app.reset('unlock');
      return;
    }
    clearError();
    if (!passwordSlot) {
      showError('В файле нет способа входа паролем: синхронизация недоступна.');
      return;
    }
    const password = await askMasterPassword(app);
    if (password === null) return;

    let stored = readStoredCode(app);
    if (stored && stored.bytes === null) {
      showError('Код сохранения в настройках повреждён.');
      return;
    }
    if (!stored) {
      const bytes = randomBytes(SYNC_S_BYTES);
      const code = encodeSyncCode(bytes);
      try {
        await app.writeSetting('sync.s', code);
      } catch (error) {
        showError(`не удалось сохранить код сохранения: ${app.describeError(error)}`);
        return;
      }
      stored = { code, bytes };
    }

    if (app.settings['sync.cardConfirmed'] !== true) {
      const confirmed = await showSyncCard(app, {
        code: stored.code,
        mode: 'new',
      });
      if (!confirmed) return;
      try {
        await app.writeSetting('sync.cardConfirmed', true);
      } catch (error) {
        showError(`не удалось записать настройку: ${app.describeError(error)}`);
        return;
      }
    }

    if (app.settings['sync.persisted'] === undefined) {
      await ensurePersistence(app);
    }
    await runUpload({ password, sBytes: stored.bytes });
  }

  save.addEventListener('click', () => {
    void saveOnline();
  });

  return el(
    'div',
    { class: 'subsection' },
    el('h3', { class: 'subhead', text: 'Копия на сервере' }),
    statusLine,
    message,
    el('div', { class: 'actions' }, save),
    hint(
      'Перед отправкой приложение проверяет, есть ли копия на сервере. ' +
        'Без сети ничего не отправляется и на устройстве не меняется.',
    ),
  );
}

// Блок «Код сохранения»: показ только после мастер-пароля.
export function codeSection(app) {
  async function openCard() {
    if (!app.session) {
      app.reset('unlock');
      return;
    }
    if (!app.vault.slots.some((slot) => slot.kind === 'password')) {
      await showCloseDialog(
        'Код сохранения',
        'В файле нет способа входа паролем: код сохранения недоступен.',
      );
      return;
    }
    const stored = readStoredCode(app);
    if (!stored) {
      await showCloseDialog('Код сохранения', CARD_MISSING);
      return;
    }
    if (stored.bytes === null) {
      await showCloseDialog(
        'Код сохранения',
        'Код сохранения в настройках повреждён.',
      );
      return;
    }
    const password = await askMasterPassword(app);
    if (password === null) return;
    await showSyncCard(app, { code: stored.code, mode: 'show' });
  }

  return el(
    'section',
    { class: 'section' },
    el('h2', { class: 'h2', text: 'Код сохранения' }),
    el(
      'div',
      { class: 'actions' },
      textButton('Показать код сохранения', () => {
        void openCard();
      }),
    ),
    hint('Перед показом кода приложение просит мастер-пароль.'),
  );
}

// Блок «Хранение в браузере»: то же, что раньше на экране синхронизации.
export function persistenceSection(app) {
  const state = persistenceState(app.settings);
  const install = el('a', {
    class: 'btn btn-secondary',
    href: './about.html#install',
    target: '_blank',
    rel: 'noopener',
    text: 'Как добавить на экран «Домой»',
  });
  return el(
    'section',
    { class: 'section' },
    el('h2', { class: 'h2', text: 'Хранение в браузере' }),
    el('p', { class: 'hint', text: `Сейчас: ${state.text}.` }),
    el('div', { class: 'actions' }, install),
  );
}
