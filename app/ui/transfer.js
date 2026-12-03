// 7 — экспорт, импорт и копия (docs/ui.md §5.7). Здесь же блоки копии на
// сервере и кода сохранения: отдельного экрана «Синхронизация» нет.

import {
  el,
  heading,
  button,
  textButton,
  iconButton,
  checkbox,
  hint,
  downloadBlob,
  focusHeading,
} from './dom.js';
import { backIcon } from './icons.js';
import { parseVault } from '../lib/repo.js';
import {
  exportFilename,
  importErrorMessage,
  transferSections,
} from '../lib/backup.js';
import { csvExportSection } from './csv.js';
import {
  serverCopySection,
  codeSection,
  persistenceSection,
} from './sync.js';
import { pinGateNeeded, renderPinGate } from './pin.js';

export function renderTransfer(app) {
  if (pinGateNeeded(app)) {
    renderPinGate(app, {
      text:
        'Экспорт, импорт и копия требуют мастер-пароля: сессия открыта ' +
        'пинкодом. Введите мастер-пароль, чтобы продолжить.',
    });
    return;
  }
  const page = el('div', { class: 'page page-narrow' });
  const hasVault = Boolean(app.vault);
  const unlocked = Boolean(app.session);
  const sections = transferSections({ hasVault, unlocked });

  function goBack() {
    app.back();
  }

  const back = iconButton('Назад', '', goBack);
  back.replaceChildren(backIcon());
  page.append(
    el(
      'div',
      { class: 'screen-header' },
      back,
      heading('Экспорт, импорт и копия'),
      el('span', { class: 'header-spacer' }),
    ),
  );

  page.append(
    el('p', {
      class: 'text',
      text:
        'Копия уходит на сервер только по кнопке «Сохранить онлайн»; ' +
        'в копии нет мастер-пароля.',
    }),
  );

  if (sections.unlockLink) {
    page.append(
      el(
        'div',
        { class: 'actions' },
        textButton('Разблокировать', () => app.back()),
      ),
    );
  }

  if (sections.export) {
    const exportBlock = el(
      'section',
      { class: 'section' },
      el('h2', { class: 'h2', text: 'Экспорт' }),
      el('p', {
        class: 'text',
        text:
          'Файл хранилища уже зашифрован. Экспорт — это копия файла; ' +
          'хранить её можно где угодно, но без мастер-пароля она не открывается',
      }),
    );

    const fileBlock = el(
      'div',
      { class: 'subsection' },
      el('h3', { class: 'subhead', text: 'Файл на диск' }),
    );
    const download = button('Скачать файл', {
      onclick: async () => {
        const name = exportFilename();
        downloadBlob(
          new Blob([app.vaultText], { type: 'application/json' }),
          name,
        );
        await app.markExported();
        app.toast(`Файл скачан: ${name}`);
      },
    });
    fileBlock.append(
      el('div', { class: 'actions' }, download),
      hint('Имя файла: kluchiki-ГГГГ-ММ-ДД.vault. Это те же байты, что в хранилище.'),
    );
    exportBlock.append(fileBlock, serverCopySection(app), csvExportSection(app));
    page.append(exportBlock);
  }

  const importBlock = el(
    'section',
    { class: 'section' },
    el('h2', { class: 'h2', text: 'Импорт' }),
    el('p', {
      class: 'text',
      text:
        'Импорт из файла заменит хранилище на этом устройстве: текущие записи ' +
        'и способы входа будут потеряны, вернуть их можно только из файла, ' +
        'который вы сохранили раньше',
    }),
  );

  const fileImport = el(
    'div',
    { class: 'subsection' },
    el('h3', { class: 'subhead', text: 'Из файла хранилища' }),
  );
  const fileId = 'import-file';
  const fileInput = el('input', {
    id: fileId,
    type: 'file',
    class: 'sr-only file-input',
    accept: '.vault,application/json',
  });
  const pick = el('label', {
    class: 'btn btn-secondary',
    for: fileId,
    text: 'Выбрать файл',
  });
  // Поле файла скрыто от глаз, но фокусируется с клавиатуры; кольцо
  // фокуса показывает видимая кнопка-метка (docs/ui.md §6.1).
  const pickBox = el('div', { class: 'file-pick' }, pick, fileInput);
  const chosen = el('p', { class: 'hint', text: 'файл не выбран' });
  const error = el('p', { class: 'error', role: 'status', hidden: true });
  const { input: agree, label: agreeLabel } = checkbox(
    'import-agree',
    'понимаю, что текущее хранилище будет заменено',
  );
  const submit = button('Импортировать', {
    kind: 'danger-outline',
    type: 'submit',
  });
  submit.disabled = true;

  let file = null;

  function update() {
    submit.disabled = !(file && agree.checked);
  }

  fileInput.addEventListener('change', () => {
    file = fileInput.files && fileInput.files[0] ? fileInput.files[0] : null;
    chosen.textContent = file ? `выбран файл: ${file.name}` : 'файл не выбран';
    error.hidden = true;
    update();
  });
  agree.addEventListener('change', update);

  const form = el(
    'form',
    { class: 'form', novalidate: true },
    el('div', { class: 'field' }, pickBox, chosen),
    agreeLabel,
    el('div', { class: 'actions' }, submit),
    error,
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!file) return;
    submit.disabled = true;
    submit.textContent = 'Читаем…';
    let text;
    try {
      text = await file.text();
    } catch {
      error.hidden = false;
      error.textContent = 'не удалось прочитать файл';
      submit.disabled = false;
      submit.textContent = 'Импортировать';
      return;
    }
    let vault;
    try {
      vault = parseVault(text);
    } catch (failure) {
      error.hidden = false;
      error.textContent = importErrorMessage(failure);
      submit.disabled = false;
      submit.textContent = 'Импортировать';
      return;
    }
    try {
      await app.store.writeVault(text);
    } catch (failure) {
      error.hidden = false;
      error.textContent = `не удалось записать файл: ${app.describeError(failure)}`;
      submit.disabled = false;
      submit.textContent = 'Импортировать';
      return;
    }
    app.wipeSession();
    app.vaultText = text;
    app.vault = vault;
    app.vaultLoadError = null;
    app.listQuery = '';
    // Пинкод принадлежал прежнему хранилищу: с новым файлом он не работает.
    try {
      await app.writeSetting('pin', undefined);
    } catch {
      delete app.settings.pin;
    }
    // Импорт заменяет файл: копия, если она была, больше не про этот файл.
    await app.markChangedSinceExport();
    app.reset('unlock', {
      message:
        'Файл загружен. Разблокируйте его способом, который в нём записан',
    });
  });

  fileImport.append(
    form,
    hint(
      'файл проверяется до записи: чужой файл или файл новее этой версии ' +
        'не заменит хранилище',
    ),
  );
  importBlock.append(fileImport);

  const serverImport = el(
    'div',
    { class: 'subsection' },
    el('h3', { class: 'subhead', text: 'С сервера' }),
    el('p', {
      class: 'text',
      text:
        'Введите мастер-пароль и код сохранения. Приложение покажет дату, ' +
        'размер и число записей и спросит подтверждение перед заменой.',
    }),
    el(
      'div',
      { class: 'actions' },
      button('Восстановить с сервера', {
        kind: 'secondary',
        onclick: () => app.navigate('restore'),
      }),
    ),
  );
  importBlock.append(serverImport);

  if (hasVault) {
    const csvImport = el(
      'div',
      { class: 'subsection' },
      el('h3', { class: 'subhead', text: 'Из CSV' }),
      el('p', {
        class: 'text',
        text:
          'CSV — открытый текст; после импорта удалите файл, приложение его ' +
          'не удаляет. Записи добавляются к текущим, хранилище не заменяется.',
      }),
    );
    if (unlocked) {
      csvImport.append(
        el(
          'div',
          { class: 'actions' },
          button('Импорт CSV', { onclick: () => app.navigate('csv') }),
        ),
      );
    } else {
      const disabled = button('Импорт CSV', { kind: 'secondary' });
      disabled.disabled = true;
      csvImport.append(
        el('p', {
          class: 'hint',
          text:
            'сначала разблокируйте: записи вписываются в зашифрованное ' +
            'хранилище',
        }),
        el('div', { class: 'actions' }, disabled),
      );
    }
    importBlock.append(csvImport);
  }

  page.append(importBlock);

  if (sections.export) {
    page.append(codeSection(app), persistenceSection(app));
  }

  app.cleanup = null;
  app.root.replaceChildren(page);
  focusHeading(page);
}
