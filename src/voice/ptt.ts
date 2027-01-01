/**
 * Push-to-Talk (PTT) controller supporting both desktop keyboard shortcuts (`KeyboardEvent.code`)
 * and mobile/TMA manual press-and-hold triggers, with automatic input-field & blur protection.
 */

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

export class PttController {
  private enabled = false;
  private keybind: string;
  private keyPressed = false;
  private manualPressed = false;
  private readonly onChange: (pressed: boolean) => void;
  private destroyed = false;

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.enabled || this.destroyed) return;
    if (event.code !== this.keybind) return;
    if (event.repeat) return;
    if (isEditableTarget(event.target)) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    if (this.keybind === 'Space') {
      event.preventDefault();
    }
    this.setKeyPressed(true);
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    if (this.destroyed) return;
    if (event.code !== this.keybind) return;
    this.setKeyPressed(false);
  };

  private readonly handleWindowBlur = (): void => {
    this.releaseAll();
  };

  private readonly handleVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.hidden) {
      this.releaseAll();
    }
  };

  constructor(keybind: string, onChange: (pressed: boolean) => void) {
    this.keybind = keybind || 'KeyV';
    this.onChange = onChange;

    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.handleKeyDown);
      window.addEventListener('keyup', this.handleKeyUp);
      window.addEventListener('blur', this.handleWindowBlur);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.releaseAll();
    }
  }

  setKeybind(code: string): void {
    const normalized = code.trim() || 'KeyV';
    if (normalized === this.keybind) return;
    this.keybind = normalized;
    this.setKeyPressed(false);
  }

  getKeybind(): string {
    return this.keybind;
  }

  setManualPressed(pressed: boolean): void {
    if (!this.enabled || this.destroyed) return;
    if (this.manualPressed === pressed) return;
    const prev = this.isPressed();
    this.manualPressed = pressed;
    const next = this.isPressed();
    if (prev !== next) {
      this.onChange(next);
    }
  }

  isPressed(): boolean {
    return this.keyPressed || this.manualPressed;
  }

  private setKeyPressed(pressed: boolean): void {
    if (this.keyPressed === pressed) return;
    const prev = this.isPressed();
    this.keyPressed = pressed;
    const next = this.isPressed();
    if (prev !== next) {
      this.onChange(next);
    }
  }

  private releaseAll(): void {
    const prev = this.isPressed();
    this.keyPressed = false;
    this.manualPressed = false;
    if (prev) {
      this.onChange(false);
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.releaseAll();
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.handleKeyDown);
      window.removeEventListener('keyup', this.handleKeyUp);
      window.removeEventListener('blur', this.handleWindowBlur);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }
}
