(() => {
  const mediaSelector = '.cast-card__media, .photographer-card__media';
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let down;

  document.addEventListener('pointerdown', event => {
    const media = event.target.closest(mediaSelector);
    down = event.isPrimary && event.pointerType === 'touch' && media
      ? { media, id: event.pointerId, x: event.clientX, y: event.clientY } : null;
  }, { passive: true });

  document.addEventListener('pointercancel', () => { down = null; }, { passive: true });

  document.addEventListener('pointerup', event => {
    const tap = down;
    down = null;
    if (!tap || reducedMotion.matches || tap.id !== event.pointerId
      || tap.media !== event.target.closest(mediaSelector)
      || Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 10) return;

    const bounds = tap.media.getBoundingClientRect();
    const corners = document.createElement('span');
    corners.className = 'cast-tap-focus';
    corners.setAttribute('aria-hidden', 'true');
    corners.style.setProperty('--cast-tap-x', `${bounds.right - event.clientX}px`);
    corners.style.setProperty('--cast-tap-y', `${event.clientY - bounds.top}px`);
    tap.media.querySelector('.cast-tap-focus')?.remove();
    tap.media.append(corners);
    setTimeout(() => corners.remove(), 350);
  }, { passive: true });
})();
