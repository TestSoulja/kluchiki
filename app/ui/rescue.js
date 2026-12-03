// Восстановление: код восстановления и файл-ключ.
//
// «Способы входа» оставляет только пароль, отпечаток и пинкод — то, чем
// входят каждый день. Редкие пути лежат здесь: код восстановления (32
// символа Crockford) и файл-ключ. Ими можно открыть хранилище с экрана
// блокировки, а после входа — выпустить новый код, добавить или удалить
// файл-ключ. Формат и старые файлы не меняются: слоты recovery и keyfile
// остаются в файле (docs/format.md).

import {
  el,
  heading,
  button,
  textButton,
  iconButton,
  banner,
  hint,
  labelFor,
  dialogConfirm,
  downloadBlob,
  focusHeading,
} from './dom.js';
import { backIcon } from './icons.js';
import * as repo from '../lib/repo.js';
import { parseRecoveryCode } from '../../src/slots.js';
import { normalizeRecoveryConfirmed } from '../lib/recovery.js';
import { pinGateNeeded, renderPinGate } from './pin.js';

function slotTitle(kind) {
  return kind === 'recovery' ? 'Код восстановления' : 'Файл-ключ';
}

export function renderRescue(app) {
  if (!app.vault) {
    app.reset('create');
    return;
  }
  if (app.session && pinGateNeeded(app)) {
    renderPinGate(app, {
      text:
        'Код восстановления и файл-ключ меняются только с мастер-паролем: ' +
        'сессия открыта пинкодом. Введите мастер-пароль, чтобы продолжить.',
    });
    return;
  }

  const page = el('div', { class: 'page page-narrow' });
  const back = iconButton('Назад', '', () => app.back());
  back.replaceChildren(backIcon());
  page.append(
    el(
      'div',
      { class: 'screen-header' },
      back,
      heading('Восстановление'),
      el('span', { class: 'header-spacer' }),
    ),
  );
  page.append(
    el('p', {
      class: 'text',
      text:
        'Здесь код восстановления и файл-ключ: ими открывают хранилище, ' +
        'если потерян пароль или отпечаток. В файле четыре слота, пинкод ' +
        'не в файле.',
    }),
  );

  const statusLine = el('div', { class: 'banner-slot' });
  page.append(statusLine);

  function showError(text) {
    statusLine.replaceChildren(banner(text, { danger: true }));
  }

  function finishOpen(opened) {
    app.startSession(app.vault, opened);
    app.reset('list');
  }

  // Форма входа кодом: разбор Crockford и тот же unlockWith, что у слота.
  function recoveryForm(slot) {
    const inputId = `rescue-recovery-${slot.id}`;
    const input = el('input', {
      id: inputId,
      class: 'input',
      type: 'text',
      autocomplete: 'off',
      autocapitalize: 'characters',
      spellcheck: 'false',
      placeholder: 'XXXX-XXXX-XXXX-XXXX',
    });
    const error = el('p', { class: 'error', role: 'alert', hidden: true });
    const submit = button('Открыть', { type: 'submit' });
    const form = el(
      'form',
      { class: 'inline-form', novalidate: true },
      el('div', { class: 'field' }, labelFor(inputId, 'Код восстановления'), input, error),
      submit,
    );
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      let secret;
      try {
        secret = parseRecoveryCode(input.value);
      } catch {
        error.hidden = false;
        error.textContent =
          'не удалось расшифровать: код не подходит или файл изменён';
        input.focus();
        return;
      }
      submit.disabled = true;
      submit.textContent = 'Расшифровываем…';
      try {
        const opened = await repo.unlockWith(app.vault, {
          kind: 'recovery',
          secret,
          slotId: slot.id,
        });
        input.value = '';
        finishOpen(opened);
      } catch {
        input.value = '';
        error.hidden = false;
        error.textContent =
          'не удалось расшифровать: код не подходит или файл изменён';
        submit.disabled = false;
        submit.textContent = 'Открыть';
        input.focus();
      }
    });
    return form;
  }

  function keyfileForm(slot) {
    const error = el('p', { class: 'error', role: 'alert', hidden: true });
    const chosen = el('p', { class: 'hint', text: 'файл-ключ не выбран' });
    const fileInput = el('input', {
      type: 'file',
      class: 'file-input',
      id: `rescue-key-${slot.id}`,
    });
    const pick = el(
      'label',
      { class: 'btn btn-secondary', for: fileInput.id, text: 'Выбрать файл-ключ' },
    );
    const submit = button('Открыть', { type: 'submit' });
    submit.disabled = true;
    let keyBytes = null;
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) {
        keyBytes = null;
        chosen.textContent = 'файл-ключ не выбран';
        submit.disabled = true;
        return;
      }
      try {
        keyBytes = new Uint8Array(await file.arrayBuffer());
        chosen.textContent = `выбран файл: ${file.name}`;
        submit.disabled = false;
        error.hidden = true;
      } catch {
        keyBytes = null;
        chosen.textContent = 'файл-ключ не выбран';
        submit.disabled = true;
        error.hidden = false;
        error.textContent = 'не удалось прочитать файл-ключ';
      }
    });
    const form = el(
      'form',
      { class: 'inline-form', novalidate: true },
      el('div', { class: 'field' }, pick, fileInput, chosen, error),
      submit,
    );
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!keyBytes) return;
      submit.disabled = true;
      submit.textContent = 'Расшифровываем…';
      try {
        const opened = await repo.unlockWith(app.vault, {
          kind: 'keyfile',
          secret: keyBytes,
          slotId: slot.id,
        });
        finishOpen(opened);
      } catch {
        error.hidden = false;
        error.textContent =
          'не удалось расшифровать: файл-ключ не подходит или файл изменён';
        submit.disabled = false;
        submit.textContent = 'Открыть';
        fileInput.value = '';
        keyBytes = null;
        chosen.textContent = 'файл-ключ не выбран';
      }
    });
    return form;
  }

  const recoverySlots = app.vault.slots.filter((slot) => slot.kind === 'recovery');
  const keyfileSlots = app.vault.slots.filter((slot) => slot.kind === 'keyfile');

  async function saveWithConfirm({
    recoveryConfirmed,
    focusId,
    render = true,
    skipConfirm = false,
  }) {
    if (!skipConfirm) {
      const confirmed = await dialogConfirm({
        title: 'Смена набора способов входа',
        text:
          `В файл будет записан новый набор способов входа: ` +
          `${app.vault.slots.length} шт. Остальные записи не меняются`,
        confirmLabel: 'Записать',
        cancelLabel: 'Отмена',
      });
      if (!confirmed) return false;
    }
    await app.saveEntries(app.session.entries, {
      acceptSlotSet: true,
      recoveryConfirmed,
    });
    if (render) app.replace('rescue', focusId ? { focusSlotId: focusId } : {});
    return true;
  }

  async function removeSlot(slot) {
    const confirmed = await dialogConfirm({
      title: `Удалить ${slotTitle(slot.kind).toLowerCase()}?`,
      text:
        'Этот путь входа исчезнет из файла. Остальные способы и записи не ' +
        'меняются.',
      confirmLabel: 'Удалить',
      danger: true,
    });
    if (!confirmed) return;
    let next;
    try {
      next = repo.removeSlotFrom(app.vault, slot.id);
    } catch (error) {
      showError(app.describeError(error));
      return;
    }
    app.setVault(next);
    const confirmedIds = normalizeRecoveryConfirmed(
      app.session.recoveryConfirmed,
      next.slots,
    );
    try {
      await saveWithConfirm({ recoveryConfirmed: confirmedIds, skipConfirm: true });
    } catch (error) {
      showError(
        `не удалось записать файл: браузер не дал место. Изменения не ` +
          `сохранены — экспортируйте файл и повторите (${app.describeError(error)})`,
      );
    }
  }

  if (app.session) {
    const recovery = recoverySlots[0] ?? null;
    const recoveryBlock = el(
      'section',
      { class: 'section' },
      el('h2', { class: 'h2', text: 'Код восстановления' }),
    );
    if (recovery) {
      recoveryBlock.append(
        hint(
          '32 символа Crockford, в файле лежит только слот. Старый код ' +
            'повторно не показывается: можно выпустить новый.',
        ),
        el(
          'div',
          { class: 'actions' },
          button('Выпустить новый код', {
            kind: 'secondary',
            onclick: async () => {
              const sure = await dialogConfirm({
                title: 'Новый код восстановления',
                text:
                  'Старый код перестанет подходить. Новый покажется один ' +
                  'раз: перепишите его. Остальные способы входа не изменятся.',
                confirmLabel: 'Выпустить',
                cancelLabel: 'Отмена',
              });
              if (!sure) return;
              const before = app.vault;
              let replaced;
              try {
                replaced = await repo.replaceRecoverySlot(
                  before,
                  app.session.masterKey,
                );
              } catch (error) {
                showError(
                  `код не заменён, старый действует: ${app.describeError(error)}`,
                );
                return;
              }
              app.setVault(replaced.vault);
              const confirmedIds = normalizeRecoveryConfirmed(
                [
                  ...app.session.recoveryConfirmed.filter(
                    (id) => id !== recovery.id,
                  ),
                  replaced.slot.id,
                ],
                replaced.vault.slots,
              );
              try {
                await app.saveEntries(app.session.entries, {
                  acceptSlotSet: true,
                  recoveryConfirmed: confirmedIds,
                });
              } catch (error) {
                app.setVault(before);
                showError(
                  'код не заменён, старый действует: не удалось записать ' +
                    `файл (${app.describeError(error)})`,
                );
                return;
              }
              app.navigate('recovery', {
                code: replaced.code,
                next: 'rescue',
                first: true,
                renewed: true,
                unsavedCode: true,
              });
            },
          }),
          textButton('Удалить', () => void removeSlot(recovery)),
        ),
      );
    } else {
      recoveryBlock.append(
        hint('кода восстановления в файле нет'),
        el(
          'div',
          { class: 'actions' },
          button('Добавить код восстановления', {
            kind: 'secondary',
            onclick: async () => {
              const added = await repo.addRecoverySlot(
                app.vault,
                app.session.masterKey,
              );
              app.setVault(added.vault);
              const slot = added.vault.slots[added.vault.slots.length - 1];
              app.navigate('recovery', {
                code: added.code,
                next: 'rescue',
                unsavedCode: true,
                onContinue: async () => {
                  const confirmed = normalizeRecoveryConfirmed(
                    [...app.session.recoveryConfirmed, slot.id],
                    added.vault.slots,
                  );
                  return saveWithConfirm({
                    recoveryConfirmed: confirmed,
                    focusId: slot.id,
                    render: false,
                  });
                },
              });
            },
          }),
        ),
      );
    }
    page.append(recoveryBlock);

    const keyfile = keyfileSlots[0] ?? null;
    const keyfileBlock = el(
      'section',
      { class: 'section' },
      el('h2', { class: 'h2', text: 'Файл-ключ' }),
    );
    if (keyfile) {
      keyfileBlock.append(
        hint(
          'файл скачивается один раз. Сохраните его отдельно: без файла ' +
            'этот путь не сработает.',
        ),
        el(
          'div',
          { class: 'actions' },
          textButton('Удалить', () => void removeSlot(keyfile)),
        ),
      );
    } else {
      keyfileBlock.append(
        hint('файла-ключа в файле нет'),
        el(
          'div',
          { class: 'actions' },
          button('Добавить файл-ключ', {
            kind: 'secondary',
            onclick: async () => {
              const added = await repo.addKeyfileSlot(
                app.vault,
                app.session.masterKey,
              );
              app.setVault(added.vault);
              downloadBlob(
                new Blob([added.key], { type: 'application/octet-stream' }),
                'kluchiki.key',
              );
              const slot = added.vault.slots[added.vault.slots.length - 1];
              try {
                await saveWithConfirm({ focusId: slot.id });
              } catch (error) {
                showError(
                  `не удалось записать файл: ${app.describeError(error)}`,
                );
              }
            },
          }),
        ),
      );
    }
    page.append(keyfileBlock);

    page.append(
      el(
        'p',
        { class: 'text' },
        'Код сохранения (26 символов) относится к копии на сервере: ' +
          'показать и сохранить её можно на экране «Экспорт, импорт и копия».',
      ),
    );
    page.append(
      textButton('Экспорт, импорт и копия', () => app.navigate('transfer')),
    );
  } else {
    if (recoverySlots.length === 0 && keyfileSlots.length === 0) {
      page.append(
        hint(
          'в этом файле нет ни кода восстановления, ни файла-ключа: ' +
            'откройте хранилище мастер-паролем',
        ),
      );
    }
    for (const slot of recoverySlots) {
      page.append(
        el(
          'section',
          { class: 'section' },
          el('h2', { class: 'h2', text: 'Код восстановления' }),
          recoveryForm(slot),
        ),
      );
    }
    for (const slot of keyfileSlots) {
      page.append(
        el(
          'section',
          { class: 'section' },
          el('h2', { class: 'h2', text: 'Файл-ключ' }),
          keyfileForm(slot),
        ),
      );
    }
  }

  app.cleanup = null;
  app.root.replaceChildren(page);
  const first = page.querySelector('input, button');
  if (first) first.focus();
  else focusHeading(page);
}
