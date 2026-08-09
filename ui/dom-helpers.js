/**
 * Image Helper v46 — Safe DOM Utility Functions
 * All DOM construction uses createElement/textContent — never innerHTML.
 * All IDs prefixed with ih46-.
 */

import { EXT_DOM_PREFIX } from '../lib/constants.js';

/**
 * Create an element with attributes and children (safe).
 * @param {string} tag - HTML tag name
 * @param {Object|null} attrs - Attributes/properties to set
 * @param {...(Node|string)} children - Child nodes or text
 * @returns {HTMLElement}
 */
export function el(tag, attrs, ...children) {
    const element = document.createElement(tag);

    if (attrs) {
        for (const [key, value] of Object.entries(attrs)) {
            if (key === 'className') {
                if (Array.isArray(value)) {
                    const classes = value.flatMap(c => (typeof c === 'string' ? c.split(' ') : c)).filter(Boolean);
                    element.classList.add(...classes);
                } else if (typeof value === 'string') {
                    element.className = value;
                }
            } else if (key === 'dataset') {
                for (const [dk, dv] of Object.entries(value)) {
                    element.dataset[dk] = dv;
                }
            } else if (key === 'style' && typeof value === 'object') {
                Object.assign(element.style, value);
            } else if (key.startsWith('on') && typeof value === 'function') {
                const event = key.slice(2).toLowerCase();
                element.addEventListener(event, value);
            } else if (key === 'htmlFor') {
                element.htmlFor = value;
            } else if (typeof value === 'boolean') {
                if (value) element.setAttribute(key, '');
                else element.removeAttribute(key);
            } else if (value != null) {
                element.setAttribute(key, String(value));
            }
        }
    }

    for (const child of children) {
        if (child == null) continue;
        if (typeof child === 'string') {
            element.appendChild(document.createTextNode(child));
        } else if (child instanceof Node) {
            element.appendChild(child);
        }
    }

    return element;
}

/**
 * Create a text node safely.
 * @param {string} str
 * @returns {Text}
 */
export function text(str) {
    return document.createTextNode(String(str ?? ''));
}

/**
 * Create a Font Awesome icon element.
 * @param {string} faClass - e.g. 'fa-grip', 'fa-gear'
 * @param {string} [style='fa-solid'] - e.g. 'fa-regular'
 * @returns {HTMLElement}
 */
export function icon(faClass, style = 'fa-solid') {
    return el('i', {
        className: [style, faClass],
        'aria-hidden': 'true',
    });
}

/**
 * Create a status badge.
 * @param {string} label - Badge text
 * @param {'connected'|'error'|'warning'|'neutral'} variant
 * @returns {HTMLElement}
 */
export function badge(label, variant = 'neutral') {
    const dot = el('span', { className: 'ih46-badge-dot' });
    const lbl = el('span', null, label);
    return el('span', {
        className: `ih46-badge ih46-badge-${variant}`,
        role: 'status',
    }, dot, lbl);
}

/**
 * Create a styled button.
 * @param {string} label - Button text
 * @param {Function} onClick - Click handler
 * @param {'primary'|'secondary'|'ghost'|'danger'} [variant='secondary']
 * @param {Object} [opts] - Additional options
 * @returns {HTMLButtonElement}
 */
export function button(label, onClick, variant = 'secondary', opts = {}) {
    const classes = ['ih46-btn', `ih46-btn-${variant}`];
    if (opts.small) classes.push('ih46-btn-sm');
    if (opts.iconOnly) classes.push('ih46-btn-icon');
    if (opts.className) classes.push(opts.className);

    const btn = /** @type {HTMLButtonElement} */ (el('button', {
        className: classes,
        type: 'button',
        'aria-label': opts.ariaLabel || label,
        title: opts.title || (opts.iconOnly ? label : null),
    }));

    if (opts.icon) {
        btn.appendChild(icon(opts.icon));
    }

    if (!opts.iconOnly) {
        btn.appendChild(text(label));
    }

    if (opts.disabled) {
        btn.disabled = true;
    }

    if (typeof onClick === 'function') {
        btn.addEventListener('click', onClick);
    }
    return btn;
}

/**
 * Create a compact accessible icon action. Imported-resource toolbars use this
 * helper so add/edit/delete controls always keep a visible tooltip and label.
 * @param {string} label
 * @param {Function} onClick
 * @param {'primary'|'secondary'|'ghost'|'danger'} [variant='ghost']
 * @param {Object} [opts]
 */
export function iconButton(label, onClick, variant = 'ghost', opts = {}) {
    return button(label, onClick, variant, {
        ...opts,
        iconOnly: true,
        ariaLabel: opts.ariaLabel || label,
        title: opts.title || label,
    });
}

/**
 * Create an accessible toggle switch.
 * @param {boolean} checked - Initial state
 * @param {Function} onChange - Change handler (receives boolean)
 * @param {string} label - Label text
 * @param {Object} [opts]
 * @returns {HTMLLabelElement}
 */
export function toggle(checked, onChange, label, opts = {}) {
    const id = opts.id || `${EXT_DOM_PREFIX}-toggle-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    const input = /** @type {HTMLInputElement} */ (el('input', {
        type: 'checkbox',
        id: id,
        'aria-label': label,
    }));
    input.checked = !!checked;

    const thumb = el('span', { className: 'ih46-toggle-thumb' });
    const track = el('span', { className: 'ih46-toggle-track' }, thumb);
    const lbl = el('span', { className: 'ih46-toggle-label' }, label);

    const wrapper = /** @type {HTMLLabelElement} */ (el('label', {
        className: 'ih46-toggle',
        htmlFor: id,
    }, input, track, lbl));

    input.addEventListener('change', () => {
        if (typeof onChange === 'function') {
            onChange(input.checked);
        }
    });

    return wrapper;
}

/**
 * Create a form input element.
 * @param {string} type - Input type
 * @param {string} value - Initial value
 * @param {Function} onChange - Input handler
 * @param {Object} [attrs] - Extra attributes
 * @returns {HTMLInputElement}
 */
export function input(type, value, onChange, attrs = {}) {
    const classes = ['ih46-input'];
    if (attrs.className) classes.push(attrs.className);

    const inp = /** @type {HTMLInputElement} */ (el('input', {
        type,
        value: String(value ?? ''),
        className: classes,
        ...attrs,
        // Remove className from attrs to avoid double-setting
    }));

    // Set specific input attributes
    if (attrs.placeholder) inp.placeholder = attrs.placeholder;
    if (attrs.min != null) inp.min = String(attrs.min);
    if (attrs.max != null) inp.max = String(attrs.max);
    if (attrs.step != null) inp.step = String(attrs.step);
    if (attrs.readonly) inp.readOnly = true;

    inp.addEventListener('input', (e) => {
        if (typeof onChange === 'function') {
            onChange(inp.value, e);
        }
    });

    return inp;
}

/**
 * Create a select dropdown.
 * @param {Array<{value: string, label: string}>} options
 * @param {string} value - Currently selected value
 * @param {Function} onChange - Change handler (receives value)
 * @param {Object} [attrs]
 * @returns {HTMLSelectElement}
 */
export function select(options, value, onChange, attrs = {}) {
    const sel = /** @type {HTMLSelectElement} */ (el('select', {
        className: ['ih46-input', 'ih46-select'],
        ...attrs,
    }));

    for (const opt of options) {
        const { value: optValue, label: optLabel, ...rest } = opt;
        const option = el('option', { value: optValue, ...rest }, optLabel);
        if (optValue === value) {
            option.selected = true;
        }
        sel.appendChild(option);
    }

    sel.addEventListener('change', () => {
        if (typeof onChange === 'function') {
            onChange(sel.value);
        }
    });

    return sel;
}

/**
 * Create a card container.
 * @param {string} title - Card heading
 * @param {...Node} children - Card body contents
 * @returns {HTMLElement}
 */
export function card(title, ...children) {
    const heading = el('h3', { className: 'ih46-card-title' });
    if (title) {
        heading.appendChild(text(title));
    }

    const c = el('div', { className: 'ih46-card' });
    if (title) {
        c.appendChild(heading);
    }

    for (const child of children) {
        if (child) c.appendChild(child);
    }

    return c;
}

/**
 * Create a card with an icon in the title.
 * @param {string} faIcon - Font Awesome icon class
 * @param {string} title - Card heading
 * @param {...Node} children
 * @returns {HTMLElement}
 */
export function cardWithIcon(faIcon, title, ...children) {
    const iconEl = icon(faIcon);
    iconEl.classList.add('ih46-card-icon');

    const heading = el('h3', { className: 'ih46-card-title' }, iconEl, text(title));
    const c = el('div', { className: 'ih46-card' }, heading);

    for (const child of children) {
        if (child) c.appendChild(child);
    }

    return c;
}

/**
 * Create a collapsible disclosure section.
 * @param {string} label - Trigger label
 * @param {Node|Function} children - Content node or function returning node
 * @param {boolean} [defaultOpen=false]
 * @returns {HTMLElement}
 */
export function disclosure(label, children, defaultOpen = false) {
    const id = `${EXT_DOM_PREFIX}-disc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    const chevron = icon('fa-chevron-right');
    chevron.classList.add('ih46-disclosure-chevron');

    const triggerBtn = el('button', {
        className: 'ih46-disclosure-trigger',
        'aria-expanded': String(defaultOpen),
        'aria-controls': id,
        type: 'button',
    }, chevron, text(label));

    const body = el('div', {
        className: 'ih46-disclosure-body',
        id: id,
        role: 'region',
    });

    const wrapper = el('div', {
        className: 'ih46-disclosure',
        'aria-expanded': String(defaultOpen),
    }, triggerBtn, body);

    // Populate body
    const populateBody = () => {
        if (typeof children === 'function') {
            const content = children();
            if (content instanceof Node) body.appendChild(content);
        } else if (children instanceof Node) {
            body.appendChild(children);
        }
    };

    if (defaultOpen) {
        populateBody();
    }

    let populated = defaultOpen;

    triggerBtn.addEventListener('click', () => {
        const isOpen = wrapper.getAttribute('aria-expanded') === 'true';
        const newState = !isOpen;

        wrapper.setAttribute('aria-expanded', String(newState));
        triggerBtn.setAttribute('aria-expanded', String(newState));

        if (newState && !populated) {
            populateBody();
            populated = true;
        }
    });

    triggerBtn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            triggerBtn.click();
        }
    });

    return wrapper;
}

/**
 * Create a form group (label + control).
 * @param {string} labelText
 * @param {Node} control
 * @param {Object} [opts]
 * @returns {HTMLElement}
 */
export function formGroup(labelText, control, opts = {}) {
    const group = el('div', { className: 'ih46-form-group' });

    if (labelText) {
        const labelEl = el('label', { className: 'ih46-label' }, text(labelText));
        const canAssociateLabel = ['INPUT', 'SELECT', 'TEXTAREA'].includes(control?.tagName);
        if (canAssociateLabel) {
            const controlId = opts.htmlFor
                || control.id
                || `${EXT_DOM_PREFIX}-field-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            control.id = controlId;
            labelEl.htmlFor = controlId;
        }
        if (opts.hint) {
            labelEl.appendChild(el('span', { className: 'ih46-label-hint' }, opts.hint));
        }
        if (opts.htmlFor && !canAssociateLabel) {
            labelEl.setAttribute('for', opts.htmlFor);
        }
        group.appendChild(labelEl);
    }

    group.appendChild(control);
    return group;
}

/**
 * Create a form row (horizontal layout of form groups).
 * @param {...Node} groups
 * @returns {HTMLElement}
 */
export function formRow(...groups) {
    const row = el('div', { className: 'ih46-form-row' });
    for (const g of groups) {
        if (g) row.appendChild(g);
    }
    return row;
}

/**
 * Create an empty state placeholder.
 * @param {string} faIcon
 * @param {string} message
 * @returns {HTMLElement}
 */
export function emptyState(faIcon, message) {
    return el('div', { className: 'ih46-empty' },
        icon(faIcon, 'fa-solid ih46-empty-icon'),
        el('p', { className: 'ih46-empty-text' }, message),
    );
}

/**
 * Create a separator.
 * @returns {HTMLElement}
 */
export function separator() {
    return el('hr', { className: 'ih46-separator' });
}

/**
 * Create a banner/alert.
 * @param {string} message
 * @param {'warning'|'error'|'info'} variant
 * @param {string} [faIcon]
 * @returns {HTMLElement}
 */
export function banner(message, variant = 'info', faIcon) {
    const iconMap = {
        warning: 'fa-triangle-exclamation',
        error: 'fa-circle-xmark',
        info: 'fa-circle-info',
    };
    const ic = icon(faIcon || iconMap[variant] || iconMap.info);
    ic.classList.add('ih46-banner-icon');

    return el('div', {
        className: `ih46-banner ih46-banner-${variant}`,
        role: 'alert',
    }, ic, el('span', null, message));
}

/**
 * Create a loading spinner.
 * @param {'sm'|'md'|'lg'} [size='md']
 * @returns {HTMLElement}
 */
export function spinner(size = 'md') {
    const classes = ['ih46-spinner'];
    if (size === 'sm') classes.push('ih46-spinner-sm');
    if (size === 'lg') classes.push('ih46-spinner-lg');
    return el('div', { className: classes, role: 'status', 'aria-label': 'Đang tải...' },
        el('span', { className: 'ih46-sr-only' }, 'Đang tải...'),
    );
}

/**
 * Create a progress bar.
 * @param {number} percent - 0 to 100, or -1 for indeterminate
 * @returns {{container: HTMLElement, setProgress: (p: number) => void}}
 */
export function progressBar(percent = 0) {
    const bar = el('div', { className: 'ih46-progress-bar' });
    const container = el('div', {
        className: 'ih46-progress',
        role: 'progressbar',
        'aria-valuemin': '0',
        'aria-valuemax': '100',
    }, bar);

    const setProgress = (p) => {
        if (p < 0) {
            container.classList.add('ih46-progress-indeterminate');
            container.removeAttribute('aria-valuenow');
        } else {
            container.classList.remove('ih46-progress-indeterminate');
            bar.style.width = `${Math.min(100, Math.max(0, p))}%`;
            container.setAttribute('aria-valuenow', String(Math.round(p)));
        }
    };

    setProgress(percent);
    return { container, setProgress };
}

/**
 * Clear all children of an element.
 * @param {HTMLElement} element
 */
export function clearChildren(element) {
    while (element.firstChild) {
        element.removeChild(element.firstChild);
    }
}
