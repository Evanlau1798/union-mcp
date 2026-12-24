import { useEffect } from 'react';

// Some mobile keyboards shrink the layout, others only the visual viewport.
// Keep one observer for nested dialogs and the active workspace composer.
export function useKeyboardViewport() {
  useEffect(() => {
    const viewport = window.visualViewport;
    const html = document.documentElement;
    let frame = 0;
    function clear() {
      if (!html.hasAttribute('data-keyboard')) return;
      html.removeAttribute('data-keyboard');
      html.style.removeProperty('--visible-height');
      html.style.removeProperty('--visible-top');
    }
    function update() {
      frame = 0;
      const active = document.activeElement;
      const dialog = active?.closest('[data-slot="dialog-content"],[data-slot="alert-dialog-content"]');
      const composer = active?.closest('.wk[data-current] :is(.chat-box,.au-editor)');
      if ((!dialog && !composer) || (viewport && viewport.scale !== 1)) return clear();
      if (viewport && window.innerHeight - viewport.height > 100 && (dialog || window.innerWidth < 768)) {
        html.style.setProperty('--visible-height', viewport.height + 'px');
        html.style.setProperty('--visible-top', viewport.offsetTop + 'px');
        html.dataset.keyboard = dialog ? 'dialog' : 'work';
      } else clear();
      if (dialog && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) {
        active.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      }
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(update);
    }
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
      clear();
    };
  }, []);
}
