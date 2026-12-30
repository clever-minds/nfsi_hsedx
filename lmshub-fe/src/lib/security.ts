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
    { capture: true },
  );

  // Disable common DevTools / source / save / print shortcuts (capture phase)
  window.addEventListener(
    'keydown',
    (e) => {
      const key = e.key.toLowerCase();
      const code = e.code?.toLowerCase() ?? '';
      const ctrlOrMeta = e.ctrlKey || e.metaKey;

      if (
        key === 'f12' ||
        code === 'f12' ||
        (ctrlOrMeta && e.shiftKey && (key === 'i' || key === 'j' || key === 'c' || key === 'k' || code === 'keyi' || code === 'keyj' || code === 'keyc' || code === 'keyk')) ||
        (e.metaKey && e.altKey && (key === 'i' || key === 'j' || key === 'c' || key === 'k')) ||
        (ctrlOrMeta && (key === 'u' || key === 's' || key === 'p' || code === 'keyu' || code === 'keys' || code === 'keyp'))
      ) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    },
    { capture: true },
  );

  // Overlay shown whenever DevTools is detected (docked or undocked)
  const OVERLAY_ID = '__lms_devtools_guard__';
  const showOverlay = () => {
    if (document.getElementById(OVERLAY_ID)) return;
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

  // Check 1: docked DevTools (window chrome delta)
  const isDockedOpen = () => {
    const threshold = 160;
    return (
      window.outerWidth - window.innerWidth > threshold ||
      window.outerHeight - window.innerHeight > threshold
    );
  };

  // Check 2: undocked DevTools (debugger pause timing)
  const isDebuggerPaused = () => {
    const start = performance.now();
    // eslint-disable-next-line no-debugger
    debugger;
    return performance.now() - start > 100;
  };

  const checkDevTools = () => {
    if (isDockedOpen() || isDebuggerPaused()) {
      showOverlay();
    } else {
      hideOverlay();
    }
  };

  window.setInterval(checkDevTools, 1000);
  window.addEventListener('resize', () => {
    if (isDockedOpen()) showOverlay();
    else hideOverlay();
  });
}
