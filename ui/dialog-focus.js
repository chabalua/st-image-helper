const FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
].join(',');

export function createDialogFocusManager(dialog, options = {}) {
    let active = false;
    let previousFocus = null;

    const getFocusableElements = () => Array.from(
        dialog?.querySelectorAll?.(FOCUSABLE_SELECTOR) || [],
    ).filter(element => (
        element.getAttribute?.('aria-hidden') !== 'true'
        && !element.hidden
        && !element.closest?.('[hidden]')
    ));

    const onKeyDown = event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            options.onEscape?.();
            return;
        }
        if (event.key !== 'Tab') return;

        const focusable = getFocusableElements();
        if (focusable.length === 0) {
            event.preventDefault();
            dialog?.focus?.();
            return;
        }
        const first = focusable[0];
        const last = focusable.at(-1);
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    };

    const activate = () => {
        if (active) return;
        active = true;
        previousFocus = document.activeElement;
        document.addEventListener?.('keydown', onKeyDown);
        scheduleFrame(() => {
            if (!active) return;
            const target = options.initialFocus?.() || getFocusableElements()[0] || dialog;
            target?.focus?.();
        });
    };

    const restoreFocus = () => {
        previousFocus?.focus?.();
        previousFocus = null;
    };

    const deactivate = ({ restore = true } = {}) => {
        if (!active) return;
        active = false;
        document.removeEventListener?.('keydown', onKeyDown);
        if (restore) restoreFocus();
    };

    return { activate, deactivate, restoreFocus };
}

function scheduleFrame(callback) {
    if (typeof globalThis.requestAnimationFrame === 'function') {
        globalThis.requestAnimationFrame(callback);
    } else {
        globalThis.setTimeout?.(callback, 0);
    }
}
