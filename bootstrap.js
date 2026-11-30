const TOOLBAR_EVENT = 'renderToolbar';
const COMMENT = '.comment .content[contenteditable="true"]';
const SIDEBAR_CARD = '.annotation[data-sidebar-annotation-id]';
const POPUP_PANE = '.primary, .secondary, .primary-view, .secondary-view';
const readerListeners = new Map();
let readerManager;

function commentEditor(target) {
  return target?.closest?.(COMMENT);
}

function stopEnter(event) {
  event.preventDefault();
  event.stopImmediatePropagation();
}

function attachReader({ reader, doc }) {
  if (reader.type !== 'pdf' || !doc) {
    return;
  }

  // Zotero's render event and its iframe getter can expose different wrappers.
  const gecko = typeof Components !== 'undefined' ? Components.utils : undefined;
  doc = gecko ? gecko.unwaiveXrays(doc) : doc;
  const win = doc.defaultView;
  if (!win || readerListeners.has(doc)) {
    return;
  }

  let composingEditor;
  let justComposedEditor;
  let compositionTimer;
  let finishedCard;

  function clearCompositionEnd() {
    if (compositionTimer !== undefined) {
      win.clearTimeout(compositionTimer);
    }
    justComposedEditor = undefined;
    compositionTimer = undefined;
  }

  function onCompositionStart(event) {
    composingEditor = commentEditor(event.target);
    clearCompositionEnd();
  }

  function onCompositionEnd(event) {
    const editor = commentEditor(event.target);
    composingEditor = undefined;
    if (editor) {
      clearCompositionEnd();
      // Some IMEs end composition just before dispatching the confirming key.
      justComposedEditor = editor;
      compositionTimer = win.setTimeout(clearCompositionEnd, 0);
    }
  }

  function onFocusOut(event) {
    if (event.target === composingEditor) {
      composingEditor = undefined;
    }
  }

  function onKeyUp(event) {
    clearCompositionEnd();
    if (event.key === 'Enter' || event.code === 'Enter' || event.code === 'NumpadEnter') {
      finishedCard = undefined;
    }
  }

  function onKeyDown(event) {
    if (event.key !== 'Enter' || event.defaultPrevented || event.shiftKey
        || event.ctrlKey || event.altKey || event.metaKey || event.isComposing
        || event.keyCode === 229) {
      return;
    }

    if (event.repeat && finishedCard && event.target === finishedCard) {
      stopEnter(event);
      return;
    }

    const editor = commentEditor(event.target);
    if (!editor || doc.activeElement !== editor
        || editor === composingEditor || editor === justComposedEditor) {
      return;
    }

    const card = editor.closest(SIDEBAR_CARD);
    // The popup UI is a sibling of the actual PDF iframe containers.
    const pane = editor.closest('.annotation-popup')?.closest(POPUP_PANE);
    const primaryFrame = '#primary-view > iframe';
    const secondaryFrame = '#secondary-view > iframe';
    const proxy = pane?.querySelector(`[data-proxy="${primaryFrame}"], [data-proxy="${secondaryFrame}"]`);
    const frameSelector = proxy?.getAttribute('data-proxy');
    const focusTarget = card || (frameSelector && doc.querySelector(frameSelector));
    if (!focusTarget) {
      return;
    }

    stopEnter(event);
    if (event.repeat) {
      return;
    }
    finishedCard = card;
    focusTarget.focus({ preventScroll: true });

    if (!card) {
      const primary = frameSelector === primaryFrame;
      const popupKey = primary ? 'primaryViewAnnotationPopup' : 'secondaryViewAnnotationPopup';
      // Release the popup's annotation selection so held Enter cannot reopen it.
      try {
        const innerReader = reader._internalReader;
        const state = { [popupKey]: null, selectedAnnotationIDs: [] };
        innerReader?._updateState?.(gecko ? gecko.cloneInto(state, win) : state);

        // A keyboard-opened popup can still have a focused PDF annotation.
        const view = primary ? innerReader?._primaryView : innerReader?._secondaryView;
        if (view?._focusedObject?.type === 'annotation') {
          view._clearFocus?.();
        }
      }
      catch (error) {
        Zotero.logError(error);
      }
    }
  }

  function detach() {
    for (const [type, listener] of Object.entries(listeners)) {
      win.removeEventListener(type, listener, true);
    }
    clearCompositionEnd();
    readerListeners.delete(doc);
  }

  const listeners = {
    keydown: onKeyDown,
    keyup: onKeyUp,
    compositionstart: onCompositionStart,
    compositionend: onCompositionEnd,
    focusout: onFocusOut,
    unload: detach,
  };
  readerListeners.set(doc, detach);
  for (const [type, listener] of Object.entries(listeners)) {
    win.addEventListener(type, listener, true);
  }
}

function startup({ id }) {
  if (readerManager) {
    return;
  }
  readerManager = Zotero.Reader;
  readerManager.registerEventListener(TOOLBAR_EVENT, attachReader, id);

  // The render hook does not replay for Reader tabs already open at enable time.
  for (const reader of readerManager._readers ?? []) {
    attachReader({ reader, doc: reader._iframeWindow?.document });
  }
}

function shutdown() {
  readerManager?.unregisterEventListener(TOOLBAR_EVENT, attachReader);
  readerManager = undefined;
  for (const detach of readerListeners.values()) {
    detach();
  }
}
