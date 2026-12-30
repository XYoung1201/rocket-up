/** 极简 DOM 构建工具：声明式创建元素 + 常用表单控件（分段、开关、滑块、芯片、键值格） */
type Kid = Node | string | number | null | undefined | false;
type Props = Record<string, unknown>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'text') el.textContent = String(v);
    else if (k === 'style') el.setAttribute('style', String(v));
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') (el as any)[k] = v;
    else if (k.startsWith('data-')) el.setAttribute(k, String(v));
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

export const group = (title: string, ...kids: Kid[]) => h('div', { class: 'group' }, h('h3', { text: title }), ...kids);
export const field = (label: string, control: Node) => {
  const el = h('div', { class: 'field' }, h('label', { text: label }), control);
  el.querySelectorAll('input,select').forEach((i) => {
    if (!i.hasAttribute('aria-label')) i.setAttribute('aria-label', label);
  });
  return el;
};
export const note = (html: string, cls = '') => {
  const n = h('div', { class: `note ${cls}` });
  n.innerHTML = html;
  return n;
};

/** 分段选择（二级导航或互斥选项） */
export function seg<T extends string>(items: [T, string][], cur: T, onPick: (v: T) => void): HTMLDivElement {
  const el = h('div', { class: 'seg' });
  for (const [v, label] of items) {
    const b = h('button', { class: v === cur ? 'on' : '', text: label, 'data-v': v, 'aria-pressed': String(v === cur) });
    b.addEventListener('click', () => {
      markChip(el, v);
      onPick(v);
    });
    el.append(b);
  }
  return el;
}

export function chips<T extends string>(items: [T, string, string?][], cur: T | null, onPick: (v: T) => void): HTMLDivElement {
  const el = h('div', { class: 'chips' });
  for (const [v, label, title] of items) {
    const b = h('button', {
      class: `chip${v === cur ? ' on' : ''}`,
      text: label,
      title,
      'data-v': v,
      'aria-pressed': String(v === cur),
    });
    b.addEventListener('click', () => onPick(v));
    el.append(b);
  }
  return el;
}
export function markChip(el: HTMLElement, v: string | null) {
  el.querySelectorAll<HTMLElement>('[data-v]').forEach((x) => {
    x.classList.toggle('on', x.dataset.v === v);
    x.setAttribute('aria-pressed', String(x.dataset.v === v));
  });
}

export function toggle(label: string, sub: string, checked: boolean, onChange: (v: boolean) => void, disabled = false) {
  const inp = h('input', { type: 'checkbox', checked, disabled });
  inp.addEventListener('change', () => {
    if (!inp.matches(':focus-visible')) inp.blur();
    onChange(inp.checked);
  });
  return h(
    'label',
    { class: 'toggle' },
    h('div', {}, label, sub ? h('small', { text: sub }) : null),
    h('span', { class: 'switch' }, inp, h('span')),
  );
}

export function range(
  min: number,
  max: number,
  step: number,
  value: number,
  fmt: (v: number) => string,
  onChange: (v: number) => void,
  live = false,
) {
  const inp = h('input', { type: 'range', min, max, step, value });
  const out = h('b', { text: fmt(value) });
  inp.addEventListener('input', () => {
    out.textContent = fmt(+inp.value);
    if (live) onChange(+inp.value);
  });
  if (!live) inp.addEventListener('change', () => onChange(+inp.value));
  return h('div', { class: 'range' }, inp, out);
}

export function select(options: [string, string][], cur: string, onChange: (v: string) => void, disabled = false) {
  const s = h('select', { disabled });
  for (const [v, l] of options) s.append(h('option', { value: v, text: l, selected: v === cur }));
  s.addEventListener('change', () => onChange(s.value));
  return s;
}

export function num(value: number, step: number, onChange: (v: number) => void, min?: number, max?: number, disabled = false) {
  const i = h('input', { type: 'number', value, step, min, max, disabled });
  i.addEventListener('change', () => onChange(+i.value));
  return i;
}

/** 键值格：label/unit 固定，set(key, value) 只改数值，避免整块重绘 */
export interface KVItem {
  k: string;
  label: string;
  unit?: string;
  wide?: boolean;
}
export function kvGrid(items: KVItem[]) {
  const el = h('div', { class: 'kv' });
  const cells = new Map<string, HTMLElement>();
  for (const it of items) {
    const valSpan = h('span', { text: '—' });
    const b = h('b', {}, valSpan, it.unit ? h('small', { text: it.unit }) : null);
    (b as any)._v = valSpan;
    cells.set(it.k, b);
    el.append(h('div', { class: it.wide ? 'wide' : '' }, h('em', { text: it.label }), b));
  }
  return {
    el,
    set(k: string, v: string, cls = '') {
      const b = cells.get(k);
      if (!b) return;
      const s = (b as any)._v as HTMLElement;
      if (s.textContent !== v) s.textContent = v;
      if (b.className !== cls) b.className = cls;
    },
  };
}

/** 进度条：pct 0..1，centered 为双向条（-1..1） */
export function bar(cls = '') {
  const fill = h('i');
  const l = h('span'),
    r = h('span');
  const el = h('div', { class: `bar ${cls}` }, fill, h('span', {}, l, r));
  return {
    el,
    set(p: number, left: string, right: string, extra = '') {
      if (el.classList.contains('c')) {
        const x = Math.max(-1, Math.min(1, p));
        fill.style.left = x >= 0 ? '50%' : `${50 + x * 50}%`;
        fill.style.width = `${Math.abs(x) * 50}%`;
      } else fill.style.width = `${Math.max(0, Math.min(1, p)) * 100}%`;
      l.textContent = left;
      r.textContent = right;
      el.className = `bar ${cls} ${extra}`;
    },
  };
}

export const f = (v: number, d = 1) => (isFinite(v) ? (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toFixed(d) : '—');
export function fmtMet(t: number) {
  const s = t < 0 ? '-' : '+';
  // 倒计时向上取整，起飞后向下取整，避免先于真实状态显示 T0 或下一秒。
  const a = t < 0 ? Math.max(1, Math.ceil(-t * 10 - 1e-8)) / 10 : Math.floor(t * 10 + 1e-8) / 10;
  const hh = Math.floor(a / 3600),
    mm = Math.floor((a % 3600) / 60),
    ss = a % 60;
  return `T${s}${hh ? String(hh).padStart(2, '0') + ':' : ''}${String(mm).padStart(2, '0')}:${ss.toFixed(1).padStart(4, '0')}`;
}
export function fmtDur(s: number) {
  if (!isFinite(s)) return '—';
  if (s < 120) return `${s.toFixed(0)} s`;
  if (s < 7200) return `${(s / 60).toFixed(1)} min`;
  return `${(s / 3600).toFixed(2)} h`;
}
