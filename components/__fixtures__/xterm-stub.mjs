export const instances = [];
export class Terminal {
  constructor(options) {
    this.options = { ...options };
    this.cols = 80;
    this.rows = 24;
    this.modes = { applicationCursorKeysMode: false };
    this.focusCalls = 0;
    instances.push(this);
  }
  loadAddon() {}
  open(container) {
    this.container = container;
    this.element = { querySelector: () => null };
    this.textarea = container.ownerDocument.createElement("textarea");
  }
  attachCustomKeyEventHandler() {}
  onData() { return { dispose() {} }; }
  onResize() { return { dispose() {} }; }
  write(_data, callback) { callback?.(); }
  reset() {}
  hasSelection() { return false; }
  focus() {
    this.focusCalls += 1;
    this.textarea.ownerDocument.activeElement = this.textarea;
  }
  dispose() {
    this.disposed = true;
    if (this.textarea?.ownerDocument.activeElement === this.textarea) {
      this.textarea.ownerDocument.activeElement = this.textarea.ownerDocument.body;
    }
  }
}
