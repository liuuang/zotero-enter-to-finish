const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const bootstrap = fs.readFileSync(path.join(__dirname, '..', 'bootstrap.js'), 'utf8');
const pluginID = 'enter-to-finish@local.zotero';
const toolbarEvent = 'renderToolbar';

class EventTargetMock {
  listeners = new Map();

  addEventListener(type, callback, options) {
    const listeners = this.listeners.get(type) ?? [];
    const capture = options === true || options?.capture === true;
    if (!listeners.some(entry => entry.callback === callback && entry.capture === capture)) {
      listeners.push({ callback, capture, once: options?.once === true });
    }
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, callback, options) {
    const capture = options === true || options?.capture === true;
    const listeners = this.listeners.get(type) ?? [];
    const remaining = listeners.filter(entry => entry.callback !== callback || entry.capture !== capture);
    if (remaining.length) {
      this.listeners.set(type, remaining);
    }
    else {
      this.listeners.delete(type);
    }
  }

  dispatch(event, atCapture) {
    for (const { callback, capture, once } of [...(this.listeners.get(event.type) ?? [])]) {
      if (capture !== atCapture) {
        continue;
      }
      if (once) {
        this.removeEventListener(event.type, callback, capture);
      }
      if (typeof callback === 'function') {
        callback.call(this, event);
      }
      else {
        callback.handleEvent(event);
      }
      if (event.immediatePropagationStopped) {
        break;
      }
    }
  }
}

// Minimal DOM for the real Reader classes and attributes used in these fixtures.
class ElementMock {
  nodeType = 1;
  children = [];
  isConnected = true;
  focusCalls = 0;
  blurCalls = 0;

  constructor(document, tag, attributes = {}, parent = null) {
    this.ownerDocument = document;
    this.tagName = tag.toUpperCase();
    this.attributes = attributes;
    this.parentElement = parent;
    this.parentNode = parent;
    this.id = attributes.id ?? '';
    this.classList = { contains: name => (attributes.class ?? '').split(' ').includes(name) };
    this.dataset = Object.fromEntries(Object.entries(attributes)
      .filter(([name]) => name.startsWith('data-'))
      .map(([name, value]) => [name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), value]));
    this.textContent = '';
    parent?.children.push(this);
  }

  get isContentEditable() {
    const editable = this.getAttribute('contenteditable');
    return editable === null ? this.parentElement?.isContentEditable ?? false : editable === 'true';
  }

  getAttribute(name) {
    return this.attributes[name] ?? null;
  }

  matches(selector) {
    return selector.split(',').some(alternative => {
      const parts = alternative.match(/(?:\[[^\]]+\]|[^\s>\[])+|>/g);
      let node = this;
      for (let index = parts.length - 1; index >= 0; index--) {
        if (parts[index] === '>') {
          node = node.parentElement;
          index--;
        }
        else if (index < parts.length - 1) {
          node = node.parentElement?.closest(parts[index]);
        }
        if (!node?.matchesSimple(parts[index])) {
          return false;
        }
      }
      return true;
    });
  }

  matchesSimple(selector) {
    return selector.match(/\[[^\]]+\]|[.#]?[a-zA-Z0-9_-]+/g)?.every(part => {
      if (part.startsWith('.')) {
        return this.classList.contains(part.slice(1));
      }
      if (part.startsWith('#')) {
        return this.id === part.slice(1);
      }
      if (part.startsWith('[')) {
        const [name, value] = part.slice(1, -1).split('=');
        return value ? this.getAttribute(name) === value.replace(/["']/g, '') : this.getAttribute(name) !== null;
      }
      return this.tagName === part.toUpperCase();
    }) ?? false;
  }

  closest(selector) {
    for (let node = this; node; node = node.parentElement) {
      if (node.matches(selector)) {
        return node;
      }
    }
    return null;
  }

  contains(element) {
    for (let node = element; node; node = node.parentElement) {
      if (node === this) {
        return true;
      }
    }
    return false;
  }

  querySelector(selector) {
    for (const child of this.children) {
      const found = child.matches(selector) ? child : child.querySelector(selector);
      if (found) {
        return found;
      }
    }
    return null;
  }

  focus() {
    this.focusCalls++;
    this.ownerDocument.activeElement = this;
  }

  blur() {
    this.blurCalls++;
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }
}

function createReader(type = 'pdf') {
  const window = new EventTargetMock();
  const document = new EventTargetMock();
  const timers = new Map();
  let nextTimer = 0;
  const schedule = callback => {
    const id = ++nextTimer;
    timers.set(id, callback);
    return id;
  };
  const cancel = id => timers.delete(id);
  const flushTimers = () => {
    for (const [id, callback] of [...timers]) {
      if (timers.delete(id)) {
        callback();
      }
    }
  };

  const append = (tag, attributes, parent = document.body) => new ElementMock(document, tag, attributes, parent);
  document.body = new ElementMock(document, 'body');
  document.documentElement = document.body;
  document.activeElement = document.body;
  document.defaultView = window;
  document.nodeType = 9;
  document.readyState = 'complete';
  document.querySelector = selector => document.body.querySelector(selector);
  document.getElementById = id => document.querySelector(`#${id}`);
  window.document = document;
  window.Element = ElementMock;
  window.setTimeout = schedule;
  window.clearTimeout = cancel;
  window.requestAnimationFrame = schedule;
  window.cancelAnimationFrame = cancel;
  window.closed = false;

  const sidebar = append('div', { id: 'sidebar' });
  const card = append('div', { class: 'annotation', 'data-sidebar-annotation-id': 'SIDEBAR', tabindex: '-1' }, sidebar);
  const makeComment = parent => {
    const comment = append('div', { class: 'comment' }, parent);
    return append('div', { class: 'content', contenteditable: 'true' }, comment);
  };
  const sidebarEditor = makeComment(card);
  const textChild = append('span', {}, sidebarEditor);
  const createView = side => {
    const view = append('div', { id: `${side}-view` });
    const iframe = append('iframe', { tabindex: '-1' }, view);
    iframe.contentWindow = { focus: () => iframe.focus() };
    const pane = append('div', { class: side });
    append('div', { 'data-proxy': `#${side}-view > iframe`, tabindex: '-1' }, pane);
    const popup = append('div', { class: 'annotation-popup' }, pane);
    const pdf = {
      _focusedObject: null,
      clearFocusCalls: 0,
      _clearFocus() {
        this.clearFocusCalls++;
        this._focusedObject = null;
      },
    };
    return { iframe, popup, editor: makeComment(popup), pdf };
  };
  const primary = createView('primary');
  const secondary = createView('secondary');
  const views = { primary, secondary };
  const readerState = {
    primaryViewAnnotationPopup: null,
    secondaryViewAnnotationPopup: null,
    selectedAnnotationIDs: [],
  };
  const stateUpdates = [];
  const internal = {
    _primaryView: primary.pdf,
    _secondaryView: secondary.pdf,
    _updateState(change) {
      const update = { ...change };
      if (Object.hasOwn(update, 'selectedAnnotationIDs')) {
        update.selectedAnnotationIDs = Array.from(update.selectedAnnotationIDs);
      }
      Object.assign(readerState, update);
      stateUpdates.push(update);
    },
  };
  const reader = { type, _iframeWindow: window, _internalReader: internal };

  function focusPDFAnnotation(view) {
    views[view].pdf._focusedObject = { type: 'annotation', object: { id: view.toUpperCase() } };
  }

  function editPopup(view, { keyboard = false } = {}) {
    const { pdf, popup, editor } = views[view];
    pdf._focusedObject = null;
    if (keyboard) {
      focusPDFAnnotation(view);
    }
    readerState.selectedAnnotationIDs = [view.toUpperCase()];
    readerState[`${view}ViewAnnotationPopup`] = popup;
    editor.focus();
  }

  function enterInPDF(view) {
    const { iframe, pdf, popup } = views[view];
    assert.equal(document.activeElement, iframe);
    // Model the native Enter branches of the nested PDF frame.
    if (readerState.selectedAnnotationIDs.includes(view.toUpperCase())
        || (!readerState.selectedAnnotationIDs.length && pdf._focusedObject?.type === 'annotation')) {
      readerState[`${view}ViewAnnotationPopup`] = popup;
    }
  }

  function send(type, target = document.activeElement, init = {}) {
    const event = {
      type,
      key: '',
      cancelable: true,
      target,
      timeStamp: 5,
      defaultPrevented: false,
      propagationStopped: false,
      immediatePropagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
      stopImmediatePropagation() { this.immediatePropagationStopped = true; this.stopPropagation(); },
      composedPath() { return [target, document, window]; },
      ...init,
    };
    for (const [target, capture] of [[window, true], [document, true], [document, false], [window, false]]) {
      if (event.propagationStopped) {
        break;
      }
      target.dispatch(event, capture);
    }
    return event;
  }

  const key = init => send('keydown', document.activeElement, { key: 'Enter', keyCode: 13, ...init });
  const release = () => send('keyup', document.activeElement, { key: 'Enter', keyCode: 13 });
  const close = () => {
    send('unload', document);
    window.closed = true;
  };
  const listenerCount = type => [window, document].reduce((total, target) => {
    const listeners = type ? target.listeners.get(type) ?? [] : [...target.listeners.values()].flat();
    return total + listeners.length;
  }, 0);

  return { reader, window, document, append, card, sidebarEditor, textChild, primary, secondary,
    readerState, stateUpdates, editPopup, focusPDFAnnotation, enterInPDF, send, key, release, close,
    listenerCount, schedule, cancel, flushTimers };
}

function loadPlugin(existingReaders = []) {
  const registrations = new Map();
  const errors = [];
  const timers = createReader();
  const Reader = {
    _readers: existingReaders.map(fixture => fixture.reader),
    registerEventListener(type, callback, id) {
      assert.equal(type, toolbarEvent);
      assert.equal(id, pluginID);
      assert.equal(registrations.has(callback), false);
      registrations.set(callback, type);
    },
    unregisterEventListener(type, callback) {
      assert.equal(registrations.get(callback), type);
      registrations.delete(callback);
    },
  };
  const context = vm.createContext({
    Zotero: {
      Reader,
      initializationPromise: Promise.resolve(),
      uiReadyPromise: Promise.resolve(),
      logError(error) { errors.push(error); },
    },
    setTimeout: timers.schedule,
    clearTimeout: timers.cancel,
    APP_STARTUP: 1,
    APP_SHUTDOWN: 2,
    ADDON_ENABLE: 3,
    ADDON_DISABLE: 4,
    ADDON_INSTALL: 5,
    ADDON_UNINSTALL: 6,
  });
  vm.runInContext(bootstrap, context, { filename: 'bootstrap.js' });
  const data = { id: pluginID, version: '0.1.0', rootURI: 'file:///mock-addon/' };
  return {
    Reader,
    registrations,
    errors,
    start: reason => context.startup(data, reason ?? context.ADDON_ENABLE),
    stop: reason => context.shutdown(data, reason ?? context.ADDON_DISABLE),
    uninstall: () => context.uninstall?.(data, context.ADDON_UNINSTALL),
    render(fixture) {
      for (const callback of registrations.keys()) {
        callback({ reader: fixture.reader, doc: fixture.document });
      }
    },
    nextTask(fixture) {
      timers.flushTimers();
      fixture.flushTimers();
    },
  };
}

async function openReader(type) {
  const plugin = loadPlugin();
  const fixture = createReader(type);
  await plugin.start();
  plugin.render(fixture);
  return { plugin, fixture };
}

function assertPasses(event) {
  assert.equal(event.defaultPrevented, false);
  assert.equal(event.propagationStopped, false);
}

function assertHandled(event) {
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.propagationStopped, true);
}

test('plain Enter exits a sidebar comment and focuses its annotation card', async () => {
  const { fixture, plugin } = await openReader();
  fixture.sidebarEditor.textContent = '中文批注';
  fixture.sidebarEditor.focus();
  assertHandled(fixture.key());
  assert.equal(fixture.document.activeElement, fixture.card);
  assert.equal(fixture.sidebarEditor.textContent, '中文批注');
  assert.equal(fixture.card.focusCalls, 1);
  assert.deepEqual(fixture.stateUpdates, []);
  assert.deepEqual(plugin.errors, []);
});

for (const view of ['primary', 'secondary']) {
  test(`plain Enter closes the ${view} PDF annotation popup and focuses its PDF view`, async () => {
    const { fixture, plugin } = await openReader();
    const { editor, iframe } = fixture[view];
    editor.textContent = 'popup comment';
    fixture.editPopup(view);
    assertHandled(fixture.key());
    assert.equal(fixture.document.activeElement, iframe);
    assert.deepEqual(fixture.stateUpdates, [{ [`${view}ViewAnnotationPopup`]: null, selectedAnnotationIDs: [] }]);
    assert.equal(editor.textContent, 'popup comment');
    assert.equal(fixture[view].pdf.clearFocusCalls, 0);
    assert.deepEqual(plugin.errors, []);
  });

  test(`Enter closes a keyboard-opened ${view} popup without clearing annotation focus in the other pane`, async () => {
    const { fixture } = await openReader();
    const otherView = view === 'primary' ? 'secondary' : 'primary';
    fixture.focusPDFAnnotation(otherView);
    const otherFocus = fixture[otherView].pdf._focusedObject;
    fixture.editPopup(view, { keyboard: true });

    assertHandled(fixture.key());
    fixture.enterInPDF(view);

    assert.equal(fixture.readerState[`${view}ViewAnnotationPopup`], null);
    assert.equal(fixture[view].pdf._focusedObject, null);
    assert.equal(fixture[view].pdf.clearFocusCalls, 1);
    assert.equal(fixture[otherView].pdf._focusedObject, otherFocus);
    assert.equal(fixture[otherView].pdf.clearFocusCalls, 0);
  });
}

test('Shift+Enter leaves the native newline path available in both comment locations', async () => {
  const { fixture } = await openReader();
  for (const editor of [fixture.sidebarEditor, fixture.primary.editor]) {
    editor.textContent = 'line one';
    editor.focus();
    const event = fixture.key({ shiftKey: true });
    assertPasses(event);
    // Model the native edit for an uncancelled Shift+Enter, which runs in the client.
    if (!event.defaultPrevented) {
      editor.textContent += '\n';
    }
    assert.equal(editor.textContent, 'line one\n');
    assert.equal(fixture.document.activeElement, editor);
  }
  assert.deepEqual(fixture.stateUpdates, []);
});

test('compositionstart guards Enter without browser flags and compositionend allows a later Enter', async () => {
  const { fixture, plugin } = await openReader();
  const { sidebarEditor } = fixture;
  sidebarEditor.focus();
  sidebarEditor.textContent = 'zhong';
  fixture.send('compositionstart');
  assertPasses(fixture.key({ isComposing: false, keyCode: 13 }));
  assert.equal(fixture.document.activeElement, sidebarEditor);
  fixture.send('compositionend', sidebarEditor, { data: '中' });
  sidebarEditor.textContent = '中';
  fixture.release();
  plugin.nextTask(fixture);
  assertHandled(fixture.key());
  assert.equal(fixture.document.activeElement, fixture.card);
  assert.equal(sidebarEditor.textContent, '中');
});

test('IME confirming Enter is passed through when compositionend precedes its keydown', async () => {
  const { fixture, plugin } = await openReader();
  fixture.sidebarEditor.focus();
  fixture.send('compositionstart');
  fixture.send('compositionend');
  assertPasses(fixture.key({ isComposing: false, keyCode: 13 }));
  assert.equal(fixture.document.activeElement, fixture.sidebarEditor);
  fixture.sidebarEditor.textContent = '候选词';
  assertPasses(fixture.send('input', fixture.sidebarEditor, { inputType: 'insertCompositionText' }));
  fixture.release();
  plugin.nextTask(fixture);
  assertHandled(fixture.key());
  assert.equal(fixture.sidebarEditor.textContent, '候选词');
});

test('IME flags independently guard Enter even when compositionstart was not observed', async () => {
  const { fixture } = await openReader();
  fixture.primary.editor.focus();
  assertPasses(fixture.key({ isComposing: true, keyCode: 13 }));
  assertPasses(fixture.key({ isComposing: false, keyCode: 229 }));
  assert.equal(fixture.document.activeElement, fixture.primary.editor);
  assert.deepEqual(fixture.stateUpdates, []);
});

test('other inputs, note editor, and other contenteditable elements keep their Enter behavior', async () => {
  const { fixture } = await openReader();
  const unrelatedComment = fixture.append('div', { class: 'comment' });
  const controls = [
    fixture.append('textarea', {}),
    fixture.append('input', { type: 'search', id: 'zotero-tb-search' }),
    fixture.append('div', { class: 'ProseMirror', contenteditable: 'true' }),
    fixture.append('div', { class: 'content', contenteditable: 'true' }, unrelatedComment),
    fixture.append('div', { class: 'content', contenteditable: 'false' }, unrelatedComment),
    fixture.append('div', { class: 'comment', contenteditable: 'true' }),
  ];
  for (const target of controls) {
    target.focus();
    assertPasses(fixture.key());
    assertPasses(fixture.key({ repeat: true }));
    assert.equal(fixture.document.activeElement, target);
  }
});

test('an empty comment exits even when the event target is a child of the editable element', async () => {
  const { fixture } = await openReader();
  fixture.sidebarEditor.focus();
  const event = fixture.send('keydown', fixture.textChild, { key: 'Enter', keyCode: 13 });
  assertHandled(event);
  assert.equal(fixture.sidebarEditor.textContent, '');
  assert.equal(fixture.document.activeElement, fixture.card);
});

test('other modifier combinations and non-Enter keys are passed through', async () => {
  const { fixture } = await openReader();
  fixture.sidebarEditor.focus();
  for (const init of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { key: 'Escape', keyCode: 27 }]) {
    assertPasses(fixture.key(init));
  }
  assert.equal(fixture.document.activeElement, fixture.sidebarEditor);
});

test('rapid Enter only finishes a popup edit once and the PDF cannot reopen its previous selection', async () => {
  const { fixture } = await openReader();
  fixture.editPopup('primary');
  assertHandled(fixture.key());
  fixture.enterInPDF('primary');
  fixture.release();
  fixture.enterInPDF('primary');
  assert.equal(fixture.primary.iframe.focusCalls, 1);
  assert.equal(fixture.readerState.primaryViewAnnotationPopup, null);
  assert.deepEqual(fixture.stateUpdates, [{ primaryViewAnnotationPopup: null, selectedAnnotationIDs: [] }]);
});

test('holding Enter immediately after finishing a sidebar edit does not re-enter the card editor', async () => {
  const { fixture } = await openReader();
  const nativeCardEnter = [];
  fixture.window.addEventListener('keydown', event => {
    if (event.target === fixture.card) {
      nativeCardEnter.push(event.key);
    }
  });
  fixture.sidebarEditor.focus();
  assertHandled(fixture.key());
  assertHandled(fixture.key({ repeat: true }));
  assert.deepEqual(nativeCardEnter, []);
  fixture.release();
  assertPasses(fixture.key());
  assert.deepEqual(nativeCardEnter, ['Enter']);
});

test('existing and newly opened PDF readers work independently and other reader types are excluded', async () => {
  const first = createReader();
  const second = createReader();
  const epub = createReader('epub');
  const plugin = loadPlugin([first, epub]);
  await plugin.start();
  plugin.render(second);
  plugin.render(epub);
  first.sidebarEditor.focus();
  first.send('compositionstart');
  second.sidebarEditor.focus();
  assertHandled(second.key());
  assertPasses(first.key());
  assert.equal(first.document.activeElement, first.sidebarEditor);
  assert.equal(second.document.activeElement, second.card);
  epub.sidebarEditor.focus();
  assertPasses(epub.key());
  assert.equal(epub.listenerCount(), 0);
});

test('repeated startup and toolbar renders register exactly one capture listener per reader', async () => {
  const fixture = createReader();
  const plugin = loadPlugin([fixture]);
  await Promise.all([plugin.start(), plugin.start()]);
  plugin.render(fixture);
  plugin.render(fixture);
  assert.equal(plugin.registrations.size, 1);
  assert.equal(fixture.listenerCount('keydown'), 1);
  const keydownListeners = [fixture.window, fixture.document]
    .flatMap(target => target.listeners.get('keydown') ?? []);
  assert.equal(keydownListeners[0].capture, true);
  fixture.sidebarEditor.focus();
  assertHandled(fixture.key());
  assert.equal(fixture.card.focusCalls, 1);
});

test('closing a Reader removes its listeners while another Reader remains active', async () => {
  const { plugin, fixture } = await openReader();
  const second = createReader();
  plugin.render(second);
  fixture.close();
  assert.equal(fixture.listenerCount(), 0);
  fixture.sidebarEditor.focus();
  assertPasses(fixture.key());
  second.sidebarEditor.focus();
  assertHandled(second.key());
});

test('disable and uninstall leave no hooks or DOM listeners, and re-enable restores them', async () => {
  const fixture = createReader();
  const plugin = loadPlugin([fixture]);
  await plugin.start();
  await plugin.stop();
  assert.equal(plugin.registrations.size, 0);
  assert.equal(fixture.listenerCount(), 0);
  fixture.sidebarEditor.focus();
  assertPasses(fixture.key());

  await plugin.start();
  assertHandled(fixture.key());
  await plugin.stop(6);
  await plugin.uninstall();
  assert.equal(plugin.registrations.size, 0);
  assert.equal(fixture.listenerCount(), 0);
  assert.deepEqual(plugin.errors, []);
});

test('APP_STARTUP in a fresh bootstrap context attaches to restored Readers', async () => {
  const firstRun = await openReader();
  await firstRun.plugin.stop(2);
  assert.equal(firstRun.fixture.listenerCount(), 0);

  const restarted = loadPlugin();
  await restarted.start(1);
  const restored = createReader();
  restarted.render(restored);
  restored.sidebarEditor.focus();
  assertHandled(restored.key());
  assert.equal(restored.document.activeElement, restored.card);
});
