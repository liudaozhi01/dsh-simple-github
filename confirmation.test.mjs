import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfirmation } from './confirmation.js';

function fixture() {
  class Node {
    constructor(tag) { this.tag = tag; this.children = []; this.ownerDocument = doc; this.isConnected = true; }
    append(...nodes) { this.children.push(...nodes); for (const n of nodes) n.parent = this; }
    remove() { this.isConnected = false; if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this); }
    contains(node) { return this.children.includes(node); }
    setAttribute(k, v) { this[k] = v; }
    focus() { doc.activeElement = this; }
    showModal() { this.open = true; }
    close() { this.open = false; this.onclose?.(); }
  }
  const doc = { createElement: tag => new Node(tag) };
  const root = doc.createElement('div'), original = doc.createElement('button');
  original.focus();
  return { root, original, doc, modal: createConfirmation(root) };
}

test('dialog uses text, labels, safe default focus and restores focus', async () => {
  const {root, doc, original, modal} = fixture();
  const result = modal.ask('部署？\n<svg onload="noop">', '发布 dev');
  const [dialog] = root.children;
  const [, title, description, footer] = dialog.children;
  const [cancel, confirm] = footer.children;
  assert.equal(dialog.open, true);
  assert.equal(title.id, dialog['aria-labelledby']);
  assert.equal(description.id, dialog['aria-describedby']);
  assert.equal(description.textContent, '部署？\n<svg onload="noop">');
  assert.equal(doc.activeElement, cancel);
  assert.equal(confirm.textContent, '发布 dev');
  assert.equal(await modal.ask('重复操作'), false);
  assert.equal(root.children.length, 1);
  const stale = confirm.onclick;
  confirm.onclick();
  assert.equal(await result, true);
  assert.equal(doc.activeElement, original);
  assert.equal(root.children.length, 0);
  const next = modal.ask('再次确认');
  stale();
  assert.equal(root.children.length, 1);
  modal.dispose();
  assert.equal(await next, false);
});
for (const mode of ['cancel', 'escape', 'close', 'dispose', 'detached']) {
  test(`${mode} safely rejects without replay`, async () => {
    const {root, modal} = fixture();
    const result = modal.ask('确认？');
    const [dialog] = root.children;
    const [cancel, confirm] = dialog.children.at(-1).children;
    const stale = confirm.onclick;
    if (mode === 'cancel') cancel.onclick();
    if (mode === 'escape') { let prevented = false; dialog.oncancel({preventDefault(){ prevented = true; }}); assert.ok(prevented); }
    if (mode === 'close') dialog.close();
    if (mode === 'dispose') modal.dispose();
    if (mode === 'detached') { dialog.remove(); confirm.onclick(); }
    stale();
    assert.equal(await result, false);
    assert.equal(root.children.length, 0);
    modal.dispose(); modal.dispose();
    assert.equal(await modal.ask('卸载后'), false);
  });
}
test('showModal exception fails closed, removes node and releases lock', async () => {
  const {root, doc, modal} = fixture();
  const create = doc.createElement;
  doc.createElement = tag => {const node = create(tag); node.showModal = () => { throw Error('inactive'); }; return node;};
  assert.equal(await modal.ask('1'), false);
  assert.equal(root.children.length, 0);
  doc.createElement = create;
  const result = modal.ask('2');
  root.children[0].children.at(-1).children[1].onclick();
  assert.equal(await result, true);
});
test('unsupported browser cannot invoke confirm stub; Node-only fixture can', async () => {
  const previous = ['window','confirm'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis,k)]);
  let calls = 0;
  try {
    const modal = createConfirmation({ownerDocument:{createElement:()=>({})}});
    globalThis.confirm = () => { calls++; return true; };
    globalThis.window = {};
    assert.equal(await modal.ask('1'), false);
    assert.equal(calls, 0);
    delete globalThis.window;
    assert.equal(await modal.ask('2'), true);
    assert.equal(calls, 1);
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis,key,descriptor); else delete globalThis[key];
    }
  }
});
