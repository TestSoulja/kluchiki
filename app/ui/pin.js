// Элементы пинкода: ячейки, своя цифровая клавиатура, диалоги настройки и
// экран-преграда для действий, которым нужен мастер-пароль.
//
// Пинкод вводится только цифрами: <input inputmode="numeric"> для системной
// клавиатуры телефона и своя клавиатура 3 × 4 с кнопками не меньше 48 px.
// Вставка и автозаполнение запрещены. Ошибка — тряска и очистка: значение
// пинкода не повторяется и не подсказывается.

import {
  el,
  heading,
  button,
  textButton,
  passwordField,
  labelFor,
  hint,
  checkbox,
} from './dom.js';
import * as repo from '../lib/repo.js';
import {
  PIN_LENGTH,
  PIN_WARNING,
  PIN_MESSAGES,
  filterPinDigits,
  isPinText,
  verifyPin,
  readPinRecord,
} from '../lib/pin.js';

const PIN_HINT = 'только цифры, 4 знака; вставка и автозаполнение выключены';

// Поле пинкода: один настоящий input поверх четырёх ячеек. Так работает
// системная цифровая клавиатура телефона и обычный ввод с клавиатуры, а
// ячейки остаются оформлением и не мешают чтению с экрана.
export function pinInput({
  id = 'pin-input',
  label = 'Пинкод',
  onComplete = null,
  onChange = null,
} = {}) {
  const input = el('input', {
    id,
    class: 'pin-input',
    type: 'text',
    inputmode: 'numeric',
    pattern: '[0-9]*',
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
    enterkeyhint: 'done',
    maxlength: String(PIN_LENGTH),
    'aria-label': `${label}: ${PIN_LENGTH} цифры`,
    'aria-describedby': `${id}-hint`,
  });

  const cells = [];
  const box = el('div', { class: 'pin-cells' });
  for (let i = 0; i < PIN_LENGTH; i++) {
    const cell = el('span', { class: 'pin-cell', 'aria-hidden': 'true' });
    cells.push(cell);
    box.append(cell);
  }
  box.append(input);

  const value = () => filterPinDigits(input.value);

  function paint() {
    const text = value();
    for (let i = 0; i < cells.length; i++) {
      const filled = i < text.length;
      cells[i].textContent = filled ? '•' : '';
      cells[i].classList.toggle('is-filled', filled);
    }
  }

  function apply(next) {
    input.value = filterPinDigits(next);
    paint();
    if (typeof onChange === 'function') onChange(input.value.length);
  }

  input.addEventListener('input', () => {
    const digits = filterPinDigits(input.value);
    if (digits !== input.value) input.value = digits;
    paint();
    if (typeof onChange === 'function') onChange(digits.length);
    if (digits.length === PIN_LENGTH && typeof onComplete === 'function') {
      onComplete(digits);
    }
  });

  // Вставка и перетаскивание запрещены: пинкод вводят, а не переносят.
  input.addEventListener('paste', (event) => event.preventDefault());
  input.addEventListener('drop', (event) => event.preventDefault());

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      const digits = value();
      if (digits.length === PIN_LENGTH && typeof onComplete === 'function') {
        event.preventDefault();
        onComplete(digits);
      }
      return;
    }
    if (event.key.length === 1 && !/[0-9]/.test(event.key)) {
      event.preventDefault();
    }
  });

  box.addEventListener('animationend', () => box.classList.remove('is-wrong'));
  box.addEventListener('pointerdown', () => input.focus());

  return {
    input,
    cells: box,
    hint: hint(PIN_HINT, `${id}-hint`),
    focus: () => input.focus(),
    value,
    insert(digit) {
      if (!/^[0-9]$/.test(String(digit))) return;
      const next = filterPinDigits(value() + digit);
      apply(next);
      if (next.length === PIN_LENGTH && typeof onComplete === 'function') {
        onComplete(next);
      }
    },
    backspace() {
      apply(value().slice(0, -1));
    },
    clear() {
      apply('');
    },
    shake() {
      box.classList.remove('is-wrong');
      // Перезапуск анимации на повторной ошибке.
      void box.offsetWidth;
      box.classList.add('is-wrong');
    },
    setValue(text) {
      apply(text);
    },
  };
}

// Своя клавиатура 3 × 4: 1–9, «стереть», 0, «очистить». Кнопки 48 px.
export function pinKeypad({ onDigit, onBackspace, onClear }) {
  const grid = el('div', {
    class: 'pin-keypad',
    role: 'group',
    'aria-label': 'Цифровая клавиатура',
  });
  const key = (label, text, run) =>
    el(
      'button',
      {
        type: 'button',
        class: 'pin-key',
        'aria-label': label,
        onclick: run,
      },
      el('span', { 'aria-hidden': 'true', text }),
    );
  for (const digit of ['1', '2', '3', '4', '5', '6', '7', '8', '9']) {
    grid.append(key(digit, digit, () => onDigit(digit)));
  }
  grid.append(
    key('Стереть цифру', '←', onBackspace),
    key('0', '0', () => onDigit('0')),
    key('Очистить', 'C', onClear),
  );
  return grid;
}

// Действия, которым нужен мастер-пароль: пинкоду они недоступны.
export function pinGateNeeded(app) {
  return Boolean(
    app.session &&
      app.session.unlockedBy === 'pin' &&
      app.session.masterConfirmed !== true,
  );
}

export function renderPinGate(app, props = {}) {
  const page = el('div', { class: 'page page-narrow' });
  page.append(heading('Нужен мастер-пароль'));
  page.append(
    el('p', {
      class: 'text',
      text:
        props.text ??
        'Это действие меняет способы входа или данные. Пинкода для него ' +
          'мало: введите мастер-пароль.',
    }),
  );

  const inputId = 'gate-password';
  const control = passwordField(inputId, { autocomplete: 'current-password' });
  const error = el('p', { class: 'error', role: 'alert', hidden: true });
  const submit = button('Продолжить', { type: 'submit' });
  const form = el(
    'form',
    { class: 'form', novalidate: true },
    el('div', { class: 'field' }, labelFor(inputId, 'Мастер-пароль'), control.node, error),
    el('div', { class: 'actions' }, submit),
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    submit.disabled = true;
    submit.textContent = 'Проверяем…';
    const same = await repo.verifyMasterPassword(
      app.vault,
      app.session.masterKey,
      control.input.value,
    );
    control.input.value = '';
    if (!same) {
      error.hidden = false;
      error.textContent = PIN_MESSAGES.wrongMaster;
      submit.disabled = false;
      submit.textContent = 'Продолжить';
      control.input.focus();
      return;
    }
    app.session.masterConfirmed = true;
    app.scheduleSessionSave();
    app.show(app.screen, app.props);
  });

  page.append(form, textButton('Назад', () => app.back()));
  app.cleanup = null;
  app.root.replaceChildren(page);
  control.input.focus();
}

// Проверка мастер-пароля в диалоге. true — пароль подошёл.
export function askMasterPassword(
  app,
  {
    title = 'Мастер-пароль',
    text = 'Введите мастер-пароль: пинкода для этого действия мало.',
    confirmLabel = 'Продолжить',
  } = {},
) {
  return new Promise((resolve) => {
    let settled = false;
    const inputId = 'ask-master-password';
    const control = passwordField(inputId, { autocomplete: 'current-password' });
    const error = el('p', { class: 'error', role: 'status', hidden: true });
    const cancel = button('Отмена', { kind: 'secondary' });
    const okay = button(confirmLabel, { type: 'submit' });
    const form = el(
      'form',
      { class: 'dialog-form', novalidate: true },
      el('p', { class: 'dialog-text', text }),
      el('div', { class: 'field' }, labelFor(inputId, 'Мастер-пароль'), control.node, error),
      el('div', { class: 'dialog-actions' }, cancel, okay),
    );
    const dialog = el(
      'dialog',
      { class: 'dialog' },
      el('h2', { class: 'dialog-title', text: title }),
      form,
    );

    function finish(result) {
      if (settled) return;
      settled = true;
      dialog.close();
      dialog.remove();
      resolve(result);
    }

    cancel.addEventListener('click', () => finish(false));
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(false);
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      error.hidden = true;
      okay.disabled = true;
      okay.textContent = 'Проверяем…';
      const same = await repo.verifyMasterPassword(
        app.vault,
        app.session.masterKey,
        control.input.value,
      );
      control.input.value = '';
      if (!same) {
        error.hidden = false;
        error.textContent = PIN_MESSAGES.wrongMaster;
        okay.disabled = false;
        okay.textContent = confirmLabel;
        control.input.focus();
        return;
      }
      finish(true);
    });
    document.body.append(dialog);
    dialog.showModal();
    control.input.focus();
  });
}

function numericPinField(id, labelText) {
  const input = el('input', {
    id,
    class: 'input',
    type: 'text',
    inputmode: 'numeric',
    pattern: '[0-9]*',
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
    maxlength: String(PIN_LENGTH),
    'aria-label': `${labelText}: ${PIN_LENGTH} цифры`,
  });
  input.addEventListener('input', () => {
    const digits = filterPinDigits(input.value);
    if (digits !== input.value) input.value = digits;
  });
  input.addEventListener('paste', (event) => event.preventDefault());
  input.addEventListener('drop', (event) => event.preventDefault());
  input.addEventListener('keydown', (event) => {
    if (event.key.length === 1 && !/[0-9]/.test(event.key)) event.preventDefault();
  });
  return { input };
}

// Диалог добавления или смены пинкода. Возвращает { pin } или null.
// Предупреждение стоит перед подтверждением: без чекбокса «понимаю»
// кнопка не срабатывает, чтобы текст не пролистали.
export function askPinSetup(app, { mode = 'add' } = {}) {
  const changing = mode === 'change';
  return new Promise((resolve) => {
    let settled = false;
    const current = changing ? numericPinField('pin-current', 'Текущий пинкод') : null;
    const fresh = numericPinField('pin-new', 'Новый пинкод');
    const repeat = numericPinField('pin-repeat', 'Повторите пинкод');
    const masterControl = passwordField('pin-master', {
      autocomplete: 'current-password',
    });
    const agree = checkbox(
      'pin-agree',
      'Я понимаю: с пинкодом защита ниже, чем с мастер-паролем',
      false,
    );
    // Отдельное подтверждение после мастер-пароля: пока галочки нет,
    // «Добавить пинкод» неактивна. Это не про силу пинкода, а про то, что
    // мастер-пароль уже где-то записан и его не потеряют вместе с пинкодом.
    const backup = checkbox(
      'pin-backup',
      'Мастер-пароль записан на бумаге',
      false,
    );
    const error = el('p', { class: 'error', role: 'status', hidden: true });
    const cancel = button('Отмена', { kind: 'secondary' });
    const okay = button(changing ? 'Сменить пинкод' : 'Добавить пинкод', {
      type: 'submit',
      disabled: true,
    });
    backup.input.addEventListener('change', () => {
      okay.disabled = !backup.input.checked;
    });
    const form = el(
      'form',
      { class: 'dialog-form', novalidate: true },
      el('p', { class: 'dialog-text pin-warning', text: PIN_WARNING }),
      changing
        ? el(
            'div',
            { class: 'field' },
            labelFor('pin-current', 'Текущий пинкод'),
            current.input,
          )
        : null,
      el(
        'div',
        { class: 'field' },
        labelFor('pin-new', changing ? 'Новый пинкод' : 'Пинкод'),
        fresh.input,
      ),
      el(
        'div',
        { class: 'field' },
        labelFor('pin-repeat', 'Повторите пинкод'),
        repeat.input,
      ),
      el(
        'div',
        { class: 'field' },
        labelFor('pin-master', 'Мастер-пароль'),
        masterControl.node,
      ),
      agree.label,
      backup.label,
      error,
      el('div', { class: 'dialog-actions' }, cancel, okay),
    );
    const dialog = el(
      'dialog',
      { class: 'dialog' },
      el(
        'h2',
        { class: 'dialog-title', text: changing ? 'Сменить пинкод' : 'Добавить пинкод' },
      ),
      form,
    );

    function finish(result) {
      if (settled) return;
      settled = true;
      dialog.close();
      dialog.remove();
      resolve(result);
    }

    cancel.addEventListener('click', () => finish(null));
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(null);
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      error.hidden = true;
      if (!isPinText(fresh.input.value)) {
        error.hidden = false;
        error.textContent = 'в новом пинкоде нужно 4 цифры';
        fresh.input.focus();
        return;
      }
      if (fresh.input.value !== repeat.input.value) {
        error.hidden = false;
        error.textContent = 'пинкоды не совпадают';
        repeat.input.focus();
        return;
      }
      if (!agree.input.checked) {
        error.hidden = false;
        error.textContent = 'отметьте, что понимаете: с пинкодом защита ниже';
        agree.input.focus();
        return;
      }
      if (!backup.input.checked) {
        error.hidden = false;
        error.textContent = 'подтвердите, что мастер-пароль записан на бумаге';
        backup.input.focus();
        return;
      }
      okay.disabled = true;
      okay.textContent = 'Проверяем…';
      const same = await repo.verifyMasterPassword(
        app.vault,
        app.session.masterKey,
        masterControl.input.value,
      );
      masterControl.input.value = '';
      if (!same) {
        error.hidden = false;
        error.textContent = PIN_MESSAGES.wrongMaster;
        okay.disabled = false;
        okay.textContent = changing ? 'Сменить пинкод' : 'Добавить пинкод';
        masterControl.input.focus();
        return;
      }
      if (changing) {
        const record = readPinRecord(app.settings.pin);
        const currentOk =
          record !== null &&
          (await verifyPin(app.vault, record, current.input.value, app.session.masterKey));
        current.input.value = '';
        if (!currentOk) {
          error.hidden = false;
          error.textContent = PIN_MESSAGES.wrongCurrent;
          okay.disabled = false;
          okay.textContent = 'Сменить пинкод';
          current.input.focus();
          return;
        }
      }
      finish({ pin: fresh.input.value });
    });

    document.body.append(dialog);
    dialog.showModal();
    (changing ? current.input : fresh.input).focus();
  });
}
