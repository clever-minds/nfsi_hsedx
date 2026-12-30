/**
 * Production-only deterrence against DevTools inspection, right-click,
 * view-source, save, and print shortcuts. Active only when `import.meta.env.PROD`.
 */
export function installProductionSecurity() {
  if (!import.meta.env.PROD) return;

  // Disable right-click context menu globally (capture phase so nothing bypasses it)
  window.addEventListener(
    'contextmenu',
    (e) => {
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );

  // Disable common DevTools / source / save / print shortcuts (capture phase)
  window.addEventListener(
    'keydown',
    (e) => {
      const key = (e.key || '').toLowerCase();
      const code = e.code || '';
      const keyCode = e.keyCode || 0;
      const ctrlOrMeta = e.ctrlKey || e.metaKey;

      const isF12 = key === 'f12' || code === 'F12' || keyCode === 123;
      const isInspectCombo =
        ctrlOrMeta &&
        (e.shiftKey || e.altKey) &&
        (key === 'i' || key === 'j' || key === 'c' || key === 'k' || code === 'KeyI' || code === 'KeyJ' || code === 'KeyC' || code === 'KeyK');
      const isSourceOrSave =
        ctrlOrMeta && (key === 'u' || key === 's' || key === 'p' || code === 'KeyU' || code === 'KeyS' || code === 'KeyP');

      if (isF12 || isInspectCombo || isSourceOrSave) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    },
    true,
  );

  const OVERLAY_ID = '__lms_devtools_guard__';
  const showOverlay = () => {
    if (document.getElementById(OVERLAY_ID)) return;
    if (!document.body) return;
    const el = document.createElement('div');
    el.id = OVERLAY_ID;
    el.style.cssText =
      'position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:#fff;' +
      'display:flex;align-items:center;justify-content:center;text-align:center;' +
      'font-family:system-ui,sans-serif;padding:24px;';
    el.innerHTML =
      '<div style="max-width:420px">' +
      '<h2 style="font-size:22px;font-weight:700;margin:0 0 8px">Inspect Disabled</h2>' +
      '<p style="font-size:14px;color:#cbd5e1;margin:0">Please close Developer Tools to continue using this platform.</p>' +
      '</div>';
    document.body.appendChild(el);
  };

  const hideOverlay = () => {
    const el = document.getElementById(OVERLAY_ID);
    if (el) el.remove();
  };

  // Detect docked DevTools by viewport delta
  const checkViewport = () => {
    const threshold = 160;
    const widthDiff = window.outerWidth - window.innerWidth;
    const heightDiff = window.outerHeight - window.innerHeight;
    return widthDiff > threshold || heightDiff > threshold;
  };

  // Detect undocked DevTools using a lightweight debugger timing probe
  const checkDebuggerTiming = () => {
    const start = performance.now();
    // eslint-disable-next-line no-debugger
    debugger;
    return performance.now() - start > 100;
  };

  const checkDevTools = () => {
    if (checkViewport() || checkDebuggerTiming()) {
      showOverlay();
    } else {
      hideOverlay();
    }
  };

  // Run immediately after mount and continuously monitor
  window.setTimeout(checkDevTools, 250);
  window.setInterval(checkDevTools, 1000);
  window.addEventListener('resize', () => {
    if (checkViewport()) showOverlay();
    else hideOverlay();
  });
}
