/**
 * Production-only deterrence against casual DevTools inspection, right-click,
 * view-source, save, and print shortcuts. Active only when `import.meta.env.PROD`.
 */
export function installProductionSecurity() {
  if (!import.meta.env.PROD) return;

  // Disable right-click context menu globally
  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
  });

  // Disable common DevTools / source / save / print shortcuts
  document.addEventListener('keydown', (e) => {
    const key = e.key.toLowerCase();
    const ctrlOrMeta = e.ctrlKey || e.metaKey;

    if (
      key === 'f12' ||
      (ctrlOrMeta && e.shiftKey && (key === 'i' || key === 'j' || key === 'c' || key === 'k')) ||
      (ctrlOrMeta && (key === 'u' || key === 's' || key === 'p'))
    ) {
      e.preventDefault();
      e.stopPropagation();
    }
  });

  // Detect docked DevTools by viewport delta and cover the page while open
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

  const checkDevTools = () => {
    const threshold = 170;
    const widthDiff = window.outerWidth - window.innerWidth;
    const heightDiff = window.outerHeight - window.innerHeight;
    if (widthDiff > threshold || heightDiff > threshold) {
      showOverlay();
    } else {
      hideOverlay();
    }
  };

  window.setInterval(checkDevTools, 800);
  window.addEventListener('resize', checkDevTools);
}
