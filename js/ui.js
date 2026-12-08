// Small DOM helpers shared by views. No framework; views build real nodes so
// Arabic text from data files is never interpreted as HTML.

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'dataset') {
      Object.assign(node.dataset, value);
    } else {
      node.setAttribute(key, value === true ? '' : String(value));
    }
  }
  appendChildren(node, ...[].concat(children));
  return node;
}

// Append children ignoring null/undefined/false. Native append() and
// replaceChildren() stringify null into visible "null" text, so every
// conditional child must go through these helpers (or el()).
export function appendChildren(node, ...children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function setChildren(node, ...children) {
  node.replaceChildren();
  return appendChildren(node, ...children);
}

let toastTimer = null;
export function toast(message) {
  const box = document.getElementById('toast');
  box.textContent = message;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 3200);
}

// Bottom sheet with focus management and Escape/backdrop dismissal.
export function openSheet(title, contentNodes, { onClose } = {}) {
  const root = document.getElementById('sheet-root');
  const previouslyFocused = document.activeElement;
  const backdrop = el('div', { class: 'sheet-backdrop' });
  const sheet = el('div', {
    class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title,
  }, [
    el('div', { class: 'grab', 'aria-hidden': 'true' }),
    el('h2', { text: title }),
    ...contentNodes,
  ]);
  backdrop.append(sheet);
  root.replaceChildren(backdrop);

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    backdrop.remove();
    onClose?.();
    document.removeEventListener('keydown', onKey);
    previouslyFocused?.focus?.();
  }
  function onKey(event) {
    if (event.key === 'Escape') close();
  }
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
  document.addEventListener('keydown', onKey);
  sheet.querySelector('button, input, select, [tabindex]')?.focus();
  return { close, sheet };
}

export function confirmSheet(title, message, confirmLabel, onConfirm) {
  const { close } = openSheet(title, [
    el('p', { text: message }),
    el('div', { class: 'btn-row mt' }, [
      el('button', {
        class: 'btn', type: 'button', text: confirmLabel,
        onclick: () => { close(); onConfirm(); },
      }),
      el('button', {
        class: 'btn btn-secondary', type: 'button', text: 'إلغاء',
        onclick: () => close(),
      }),
    ]),
  ]);
}

export function progressBar(done, total, label) {
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return el('div', {}, [
    el('div', { class: 'progress-label' }, [
      el('span', { text: label }),
      el('span', { text: `${done} من ${total} (${pct}٪)` }),
    ]),
    el('div', {
      class: 'progress', role: 'progressbar',
      'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100',
      'aria-label': label,
    }, [el('div', { style: `width:${pct}%` })]),
  ]);
}

export function emptyState(icon, title, sub) {
  return el('div', { class: 'empty' }, [
    el('span', { class: 'e-icon', 'aria-hidden': 'true', text: icon }),
    el('p', { text: title, style: 'font-weight:700;margin:0' }),
    sub ? el('p', { text: sub, style: 'margin:4px 0 0' }) : null,
  ]);
}

export async function shareOrCopy(title, text) {
  if (navigator.share) {
    try {
      await navigator.share({ title, text });
      return 'shared';
    } catch (err) {
      if (err?.name === 'AbortError') return 'cancelled';
      // fall through to copy
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    toast('تم نسخ النص');
    return 'copied';
  } catch {
    toast('تعذّرت المشاركة والنسخ على هذا الجهاز');
    return 'failed';
  }
}

export function vibrate(pattern = 15) {
  try { navigator.vibrate?.(pattern); } catch { /* unsupported */ }
}
