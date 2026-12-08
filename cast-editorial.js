(() => {
  const mediaSelector = '.cast-card__media, .photographer-card__media';
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let down;
  const moved = (event, start) => Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10;

  document.addEventListener('pointerdown', event => {
    const media = event.target.closest(mediaSelector);
    down = !reducedMotion.matches && event.isPrimary && event.button === 0 && media
      ? { media, id: event.pointerId, x: event.clientX, y: event.clientY } : null;
  }, { passive: true });

  document.addEventListener('pointermove', event => {
    if (down?.id === event.pointerId && moved(event, down)) down = null;
  }, { passive: true });
  document.addEventListener('dragstart', () => { down = null; }, { passive: true });
  document.addEventListener('pointercancel', () => { down = null; }, { passive: true });

  document.addEventListener('pointerup', event => {
    const tap = down;
    down = null;
    if (!tap || reducedMotion.matches || tap.id !== event.pointerId
      || tap.media !== event.target.closest(mediaSelector) || moved(event, tap)) return;

    const bounds = tap.media.getBoundingClientRect();
    const corners = document.createElement('span');
    corners.className = 'cast-tap-focus';
    corners.setAttribute('aria-hidden', 'true');
    corners.style.setProperty('--cast-tap-x', `${event.clientX - bounds.left}px`);
    corners.style.setProperty('--cast-tap-y', `${event.clientY - bounds.top}px`);
    tap.media.querySelector('.cast-tap-focus')?.remove();
    tap.media.append(corners);
    corners.addEventListener('animationend', () => corners.remove(), { once: true });
  }, { passive: true });
})();
