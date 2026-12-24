// Keep the dialog outside the panel's frequently replaced render tree.
let serial = 0;
const styles = `
.sg-confirmation {
  box-sizing:border-box; width:min(420px,calc(100vw - 32px)); max-height:calc(100dvh - 40px);
  padding:0; margin:auto; border:1px solid color-mix(in srgb,currentColor 12%,transparent);
  border-radius:15px; color:var(--dsw-alias-text-primary,CanvasText);
  background:var(--dsw-alias-background-primary,Canvas); box-shadow:0 16px 56px #112a5329;
  font:14px/1.6 -apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;
}
.sg-confirmation::backdrop {background:rgba(15,32,58,.36)}
.sg-confirmation[open] {display:flex; flex-direction:column}
.sg-confirmation h2 {margin:0; padding:20px 22px 0; font:inherit; line-height:1.45; font-size:17px; font-weight:600}
.sg-confirmation p {margin:0; padding:12px 22px 20px; white-space:pre-wrap; overflow-wrap:anywhere; overflow:auto; min-height:0}
.sg-confirmation footer {display:flex; justify-content:flex-end; gap:10px; flex-wrap:wrap; padding:0 22px 20px}
.sg-confirmation button {border:1px solid color-mix(in srgb,currentColor 20%,transparent); border-radius:8px;
  font:inherit; font-weight:500; color:inherit; padding:6px 16px; min-height:36px; background:transparent; cursor:pointer}
.sg-confirmation button.sg-confirm-action {color:#fff; background:#2261d3; border-color:#2261d3}
.sg-confirmation button:hover {background:color-mix(in srgb,currentColor 7%,transparent)}
.sg-confirmation button.sg-confirm-action:hover {background:#1c51b3}
.sg-confirmation button:focus-visible {outline:2px solid #6097f6; outline-offset:2px}
`;

export function createConfirmation(root) {
  let disposed = false, pending = null;
  async function ask(message, actionLabel = '确认') {
    if (disposed || pending || root.isConnected === false) return false;
    const doc = root.ownerDocument || globalThis.document;
    const dialog = doc?.createElement('dialog');
    if (typeof dialog?.showModal !== 'function') {
      // Existing Node-only panel fixtures provide a synchronous confirmation stub.
      if (typeof window === 'undefined' && typeof globalThis.confirm === 'function') {
        try { return globalThis.confirm(message) === true; } catch { return false; }
      }
      return false;
    }
    const previous = doc.activeElement;
    const id = `sg-confirm-${++serial}`;
    const node = (tag, text) => {
      const element = doc.createElement(tag);
      element.textContent = text;
      return element;
    };
    dialog.className = 'sg-confirmation';
    const title = node('h2', '操作确认'), description = node('p', message);
    title.id = `${id}-title`;
    description.id = `${id}-description`;
    dialog.setAttribute('aria-labelledby', title.id);
    dialog.setAttribute('aria-describedby', description.id);
    const buttons = doc.createElement('footer');
    const cancel = node('button', '取消'), confirm = node('button', actionLabel);
    cancel.type = confirm.type = 'button';
    cancel.autofocus = true;
    confirm.className = 'sg-confirm-action';
    buttons.append(cancel, confirm);
    dialog.append(node('style', styles), title, description, buttons);
    return new Promise(resolve => {
      function finish(accepted) {
        if (pending !== finish) return;
        pending = null;
        const answer = accepted === true && !disposed && dialog.open && root.contains(dialog) && root.isConnected !== false;
        dialog.oncancel = dialog.onclose = cancel.onclick = confirm.onclick = null;
        try { if (dialog.open) dialog.close(); } finally {
          dialog.remove();
          resolve(Boolean(answer));
          if (!disposed && previous?.isConnected) previous.focus?.({ preventScroll: true });
        }
      }
      pending = finish;
      cancel.onclick = dialog.onclose = () => finish(false);
      dialog.oncancel = event => { event.preventDefault(); finish(false); };
      confirm.onclick = () => finish(true);
      try {
        root.append(dialog);
        dialog.showModal();
        cancel.focus({ preventScroll: true });
      } catch { finish(false); }
    });
  }
  function dispose() { disposed = true; pending?.(false); }
  return { ask, dispose };
}
