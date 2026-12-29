// The start panel for GameCenter. The hub makes the room and passes its code in
// the URL, so this asks for little: a callsign and a room code. Practice offline
// is offered for a player who opens the page directly.

export interface GateChoice {
  name: string;
  code: string; // empty => offline practice
}

const NAME_KEY = 'wr.name';
const CODE_LEN = 6;
const CODE_RE = /[^A-HJ-NP-Z2-9]/g;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

function button(className: string, text: string): HTMLButtonElement {
  const node = el('button', className);
  node.type = 'button';
  node.textContent = text;
  return node;
}

function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(CODE_RE, '').slice(0, CODE_LEN);
}

export class Gate {
  private readonly root: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly nameInput: HTMLInputElement;
  private readonly codeInput: HTMLInputElement;
  private readonly statusEl: HTMLElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly practiceBtn: HTMLButtonElement;
  private pending: ((choice: GateChoice) => void) | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    root.classList.add('wr-lobby-root');

    const panel = el('div', 'wr-lobby');
    const title = el('h1', 'wr-lobby-title');
    title.textContent = 'WEB RIVALS';
    const tagline = el('p', 'wr-lobby-tagline');
    tagline.textContent = 'Movement-tech arena shooter. Up to 6 players. Best on a computer with a mouse.';
    panel.append(title, tagline);

    const nameField = el('label', 'wr-field');
    const nameLabel = el('span', 'wr-field-label');
    nameLabel.textContent = 'Callsign';
    const nameInput = el('input', 'wr-input wr-name-input');
    nameInput.type = 'text';
    nameInput.spellcheck = false;
    nameInput.autocomplete = 'off';
    nameInput.maxLength = 16;
    nameInput.placeholder = 'Player';
    nameInput.value = localStorage.getItem(NAME_KEY) || localStorage.getItem('gc_name') || '';
    nameField.append(nameLabel, nameInput);
    panel.append(nameField);

    nameInput.addEventListener('input', () => {
      const clean = nameInput.value.replace(/[\x00-\x1F\x7F]+/g, '').slice(0, 16);
      if (clean !== nameInput.value) nameInput.value = clean;
    });

    const codeRow = el('div', 'wr-join-row');
    const codeInput = el('input', 'wr-input wr-join-input');
    codeInput.type = 'text';
    codeInput.spellcheck = false;
    codeInput.autocomplete = 'off';
    codeInput.maxLength = CODE_LEN;
    codeInput.placeholder = 'ROOM CODE';
    codeInput.setAttribute('aria-label', 'Room code');
    codeInput.addEventListener('input', () => {
      codeInput.value = normalizeCode(codeInput.value);
    });
    codeInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.commit();
      }
    });
    codeRow.append(codeInput);
    panel.append(codeRow);

    const playBtn = button('wr-btn wr-btn-primary', 'PLAY');
    playBtn.addEventListener('click', () => this.commit());
    panel.append(playBtn);

    const practiceBtn = button('wr-btn wr-btn-ghost wr-btn-sm', 'PRACTICE OFFLINE');
    practiceBtn.addEventListener('click', () => this.finish({ name: this.readName(), code: '' }));
    panel.append(practiceBtn);

    const statusEl = el('div', 'wr-status');
    statusEl.setAttribute('role', 'status');
    panel.append(statusEl);

    root.append(panel);

    this.panel = panel;
    this.nameInput = nameInput;
    this.codeInput = codeInput;
    this.statusEl = statusEl;
    this.playBtn = playBtn;
    this.practiceBtn = practiceBtn;
  }

  show(prefillCode: string): Promise<GateChoice> {
    this.root.classList.remove('wr-lobby-hidden');
    this.panel.classList.remove('wr-lobby-busy');
    this.playBtn.disabled = false;
    this.practiceBtn.disabled = false;
    if (prefillCode) this.codeInput.value = normalizeCode(prefillCode);
    window.setTimeout(() => {
      (this.codeInput.value ? this.nameInput : this.codeInput).focus();
    }, 0);
    return new Promise<GateChoice>((resolve) => {
      this.pending = resolve;
    });
  }

  hide(): void {
    this.root.classList.add('wr-lobby-hidden');
    this.setStatus('');
    this.pending = null;
  }

  setStatus(text: string): void {
    this.statusEl.textContent = text;
  }

  setBusy(busy: boolean): void {
    this.panel.classList.toggle('wr-lobby-busy', busy);
    this.playBtn.disabled = busy;
    this.practiceBtn.disabled = busy;
  }

  private readName(): string {
    const clean = (this.nameInput.value || '').replace(/[\x00-\x1F\x7F]+/g, '').trim().slice(0, 16);
    const name = clean.length >= 2 ? clean : 'Player';
    this.nameInput.value = name;
    try {
      localStorage.setItem(NAME_KEY, name);
      localStorage.setItem('gc_name', name);
    } catch {
      // Private mode: the name simply does not persist.
    }
    return name;
  }

  private commit(): void {
    const code = normalizeCode(this.codeInput.value);
    if (code.length !== CODE_LEN) {
      this.codeInput.classList.add('wr-input-bad');
      this.setStatus('A room code has 6 characters.');
      return;
    }
    this.codeInput.classList.remove('wr-input-bad');
    this.finish({ name: this.readName(), code });
  }

  private finish(choice: GateChoice): void {
    const resolve = this.pending;
    if (!resolve) return;
    this.pending = null;
    this.setBusy(true);
    resolve(choice);
  }
}
