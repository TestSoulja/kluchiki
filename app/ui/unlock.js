// 1б — хранилище заблокировано (docs/ui.md §5.1).

import {
  el,
  heading,
  button,
  textButton,
  labelFor,
  hint,
  passwordField,
  focusHeading,
} from './dom.js';
import * as repo from '../lib/repo.js';
import { prfSalt } from '../../src/slots.js';
import { orderSlots, pickDefaultSlot } from '../lib/unlock-order.js';
import {
  evaluatePrf,
  isUserCancelled,
  prfAddressError,
  PASSKEY_MESSAGES,
} from '../lib/passkey.js';
import { PIN_MESSAGES, readPinRecord, recordAfterPinAttempt } from '../lib/pin.js';
import { pinInput, pinKeypad } from './pin.js';

const SLOT_KIND_LABEL = repo.SLOT_LABELS;
const PIN_ENTRY = 'pin';

// Пинкод показывается, только если он есть на устройстве и в файле есть
// слот мастер-пароля: без пароля пинкод нечем вернуть и нечем сменить.
function usablePinRecord(app) {
  const record = readPinRecord(app.settings.pin);
  if (record === null) return null;
  if (!app.vault.slots.some((slot) => slot.kind === 'password')) return null;
  return record;
}

function slotStatus(app, slot) {
  if (app.settings[`lost.${slot.id}`] === true) return 'потерян';
  if (slot.version !== 1) return 'недоступен здесь';
  if (slot.kind === 'prf') {
    return prfAddressError(slot, window.location.hostname)
      ? 'создан для другого адреса'
      : 'работает';
  }
  return 'работает';
}

export function renderUnlock(app, props = {}) {
  const root = app.root;
  const page = el('div', { class: 'page page-narrow' });
  const title = heading('Хранилище заблокировано');
  page.append(title);

  if (props.message) {
    page.append(el('p', { class: 'notice', role: 'status', text: props.message }));
  }
  if (props.lockedReason === 'idle') {
    page.append(
      el('p', {
        class: 'notice',
        text: 'Заблокировано автоматически: 5 минут без ввода',
      }),
    );
  }

  const slots = app.vault.slots;
  page.append(
    el('p', {
      class: 'subtitle',
      text: 'Быстрый вход: мастер-пароль, отпечаток или пинкод',
    }),
  );

  const lost = (slot) => app.settings[`lost.${slot.id}`] === true;
  const hostname = window.location.hostname;
  const pinRecord = usablePinRecord(app);
  const ordered = orderSlots(slots, { hostname, isLost: lost });
  const prfFirst =
    ordered.length > 0 &&
    ordered[0].kind === 'prf' &&
    slotStatus(app, ordered[0]) === 'работает'
      ? ordered[0]
      : null;
  const passwordSlot = slots.find((slot) => slot.kind === 'password');
  let selected;
  if (Object.prototype.hasOwnProperty.call(props, 'selectedId')) {
    selected = props.selectedId;
  } else if (prfFirst) {
    selected = prfFirst.id;
  } else if (pinRecord !== null) {
    selected = PIN_ENTRY;
  } else {
    selected = pickDefaultSlot(slots, { hostname, isLost: lost });
  }
  let focusTarget = null;

  // Порядок: отпечаток → пинкод → мастер-пароль. Код восстановления и
  // файл-ключ живут в разделе «Восстановление» и здесь не показываются.
  const entries = [];
  if (prfFirst) entries.push(prfFirst);
  if (pinRecord !== null) entries.push(PIN_ENTRY);
  for (const slot of ordered) {
    if (slot === prfFirst) continue;
    if (slot.kind !== 'password' && slot.kind !== 'prf') continue;
    entries.push(slot);
  }

  for (const entry of entries) {
    if (entry === PIN_ENTRY) {
      const row = el(
        'button',
        {
          type: 'button',
          class: `slot-row${selected === PIN_ENTRY ? ' is-open' : ''}`,
          'aria-expanded': selected === PIN_ENTRY ? 'true' : 'false',
          'aria-controls': 'slot-panel-pin',
        },
        el(
          'span',
          { class: 'slot-main' },
          el('span', { class: 'slot-label', text: 'Пинкод' }),
          el('span', { class: 'slot-sub', text: '4 цифры, только на этом устройстве' }),
        ),
        el('span', { class: 'chevron', text: '›' }),
      );
      row.addEventListener('click', () => {
        app.replace('unlock', {
          ...props,
          selectedId: selected === PIN_ENTRY ? null : PIN_ENTRY,
        });
      });

      const panel = el('div', {
        class: 'slot-panel pin-panel',
        id: 'slot-panel-pin',
        hidden: selected !== PIN_ENTRY,
      });
      const error = el('p', { class: 'error', role: 'alert', hidden: true });
      let busy = false;
      const submit = button('Войти');
      submit.disabled = true;
      const api = pinInput({
        id: 'unlock-pin-input',
        label: 'Пинкод',
        onChange: (length) => {
          submit.disabled = length !== 4;
          if (length > 0) error.hidden = true;
        },
        onComplete: (pin) => {
          void submitPin(pin);
        },
      });
      const keypad = pinKeypad({
        onDigit: (digit) => api.insert(digit),
        onBackspace: () => api.backspace(),
        onClear: () => api.clear(),
      });
      const form = el(
        'form',
        { class: 'pin-form', novalidate: true },
        api.cells,
        api.hint,
        error,
        el('div', { class: 'actions' }, submit),
        keypad,
      );

      async function submitPin(pin) {
        if (busy) return;
        busy = true;
        const record = readPinRecord(app.settings.pin);
        if (record === null) {
          busy = false;
          return;
        }
        try {
          const opened = await repo.unlockWithPin(app.vault, record, pin);
          try {
            await app.writeSetting('pin', { ...record, attempts: 0 });
          } catch {
            app.settings.pin = { ...record, attempts: 0 };
          }
          app.startSession(app.vault, opened, { unlockedBy: 'pin' });
          app.reset('list');
        } catch {
          // Неверный пинкод: тряска и очистка, без подсказок о значении.
          api.clear();
          api.shake();
          const next = recordAfterPinAttempt(record, false);
          if (next === null) {
            try {
              await app.writeSetting('pin', undefined);
            } catch {
              delete app.settings.pin;
            }
            app.replace('unlock', {
              message: PIN_MESSAGES.removed,
              selectedId: passwordSlot ? passwordSlot.id : undefined,
            });
            return;
          }
          try {
            await app.writeSetting('pin', next);
          } catch {
            app.settings.pin = next;
          }
          busy = false;
          api.focus();
        }
      }

      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (api.value().length === 4) void submitPin(api.value());
      });
      submit.addEventListener('click', () => {
        if (api.value().length === 4) void submitPin(api.value());
      });

      panel.append(form);
      page.append(row, panel);
      if (selected === PIN_ENTRY) focusTarget = api.input;
      continue;
    }

    const slot = entry;
    const status = slotStatus(app, slot);
    const available = status === 'работает';
    const panelId = `slot-panel-${slot.id}`;
    const row = el(
      'button',
      {
        type: 'button',
        class: `slot-row${selected === slot.id ? ' is-open' : ''}`,
        'aria-expanded': selected === slot.id ? 'true' : 'false',
        'aria-controls': panelId,
        disabled: !available,
      },
      el(
        'span',
        { class: 'slot-main' },
        el('span', { class: 'slot-label', text: SLOT_KIND_LABEL[slot.kind] ?? slot.kind }),
        el('span', { class: 'slot-sub', text: status }),
      ),
      available ? el('span', { class: 'chevron', text: '›' }) : null,
    );

    const panel = el('div', {
      class: 'slot-panel',
      id: panelId,
      hidden: selected !== slot.id,
    });
    if (!available) panel.hidden = true;

    row.addEventListener('click', () => {
      if (!available) return;
      app.replace('unlock', {
        ...props,
        selectedId: selected === slot.id ? null : slot.id,
      });
    });

    page.append(row, panel);
    if (!available) continue;

    if (slot.kind === 'password') {
      const inputId = `unlock-password-${slot.id}`;
      const { input, node } = passwordField(inputId, {
        autocomplete: 'current-password',
      });
      const error = el('p', { class: 'error', role: 'alert', hidden: true });
      const submit = button('Разблокировать', { type: 'submit' });
      const form = el(
        'form',
        { class: 'inline-form', novalidate: true },
        el('div', { class: 'field' }, labelFor(inputId, 'Мастер-пароль'), node, error),
        submit,
      );
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (input.value === '') {
          error.hidden = false;
          error.textContent = 'не удалось расшифровать: пароль не подходит или файл изменён';
          input.focus();
          return;
        }
        submit.disabled = true;
        submit.textContent = 'Расшифровываем…';
        try {
          const opened = await repo.unlockWith(app.vault, {
            kind: 'password',
            secret: input.value,
            slotId: slot.id,
          });
          input.value = '';
          app.startSession(app.vault, opened);
          app.reset('list');
        } catch {
          input.value = '';
          error.hidden = false;
          error.textContent =
            'не удалось расшифровать: пароль не подходит или файл изменён';
          submit.disabled = false;
          submit.textContent = 'Разблокировать';
          input.focus();
        }
      });
      panel.append(form);
      if (selected === slot.id) focusTarget = input;
    } else if (slot.kind === 'prf') {
      const error = el('p', { class: 'error', role: 'alert', hidden: true });
      const submit = button('Отпечаток');
      const note = hint(
        'Отпечаток привязан к устройству и аккаунту: если passkey ' +
          'синхронизируется, вход возможен и на других ваших устройствах',
      );
      const lostHint = hint(
        'если отпечаток больше не подходит, после входа удалите его на ' +
          'экране «Способы входа»',
      );
      lostHint.hidden = true;
      const markLost = button('Пометить потерянным', {
        kind: 'secondary',
        hidden: true,
      });
      markLost.addEventListener('click', async () => {
        try {
          await app.writeSetting(`lost.${slot.id}`, true);
        } catch {
          app.settings[`lost.${slot.id}`] = true;
        }
        app.replace('unlock', {
          message: `${PASSKEY_MESSAGES.wrong}: отпечаток помечен потерянным. Введите пароль`,
        });
      });
      const panelBox = el(
        'div',
        { class: 'inline-form' },
        note,
        el('div', { class: 'actions' }, submit),
        error,
        lostHint,
        el('div', { class: 'actions' }, markLost),
      );
      let tried = false;
      submit.addEventListener('click', async () => {
        if (tried) return;
        tried = true;
        submit.disabled = true;
        submit.textContent = 'Ждём…';
        error.hidden = true;
        let secret;
        try {
          secret = await evaluatePrf({
            credentials: navigator.credentials,
            credentialId: slot.prf.credentialId,
            salt: await prfSalt(slot.id),
            rpId: slot.prf.rpId,
          });
        } catch (failure) {
          if (isUserCancelled(failure)) {
            // Пользователь закрыл окно: это не ошибка, попытку не сжигаем.
            tried = false;
            submit.disabled = false;
            submit.textContent = 'Отпечаток';
            return;
          }
          error.hidden = false;
          error.textContent =
            failure && failure.code === 'unsupported'
              ? PASSKEY_MESSAGES.unsupported
              : `не удалось войти по отпечатку: ${app.describeError(failure)}`;
          submit.textContent = 'Отпечаток';
          return;
        }
        try {
          const opened = await repo.unlockWith(app.vault, {
            kind: 'prf',
            secret,
            slotId: slot.id,
          });
          app.startSession(app.vault, opened);
          app.reset('list');
        } catch {
          error.hidden = false;
          error.textContent = `${PASSKEY_MESSAGES.wrong}: введите пароль`;
          lostHint.hidden = false;
          markLost.hidden = false;
          submit.textContent = 'Отпечаток';
          const passwordSlot = slots.find((candidate) => candidate.kind === 'password');
          const passwordRow = passwordSlot
            ? page.querySelector(`[aria-controls="slot-panel-${passwordSlot.id}"]`)
            : null;
          if (passwordRow) passwordRow.focus();
        } finally {
          if (secret) secret.fill(0);
        }
      });
      panel.append(panelBox);
      if (selected === slot.id) focusTarget = submit;
    } else {
      // Незнакомый слот: показать его можно, открыть — нет.
      panel.append(
        hint(
          'этот способ создан другой версией приложения и здесь не открывается',
        ),
      );
    }
  }

  if (pinRecord !== null && passwordSlot) {
    page.append(
      textButton('Ввести пароль', () =>
        app.replace('unlock', { ...props, selectedId: passwordSlot.id }),
      ),
    );
  }

  page.append(
    el('p', {
      class: 'text',
      text:
        'Если способ потерян — выберите другой. Код восстановления и ' +
        'файл-ключ — в разделе «Восстановление»',
    }),
  );
  page.append(
    textButton('Восстановление', () => app.navigate('rescue')),
  );
  page.append(
    textButton('Восстановить с сервера', () => app.navigate('restore')),
  );
  page.append(
    textButton('Импортировать файл', () => app.navigate('transfer')),
  );
  page.append(
    el(
      'p',
      { class: 'text about-link' },
      el('a', { href: './about.html', text: 'О приложении' }),
    ),
  );
  page.append(
    el('p', {
      class: 'hint',
      text:
        'PBKDF2-HMAC-SHA256, 600 000 итераций; 64,7 мс на машине замера; ' +
        'на телефоне не измерено',
    }),
  );

  root.replaceChildren(page);

  if (focusTarget) {
    focusTarget.focus();
  } else {
    const availableRow = [...page.querySelectorAll('.slot-row')].find(
      (row) => !row.disabled,
    );
    if (availableRow) availableRow.focus();
    else focusHeading(page);
  }
}
