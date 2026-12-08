const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync('cast-editorial.js', 'utf8');

function fixture(reduced = false) {
  const listeners = new Map();
  const properties = new Map();
  const overlays = [];
  const media = {
    href: 'https://drive.google.com/drive/folders/synthetic',
    closest: () => media,
    getBoundingClientRect: () => ({ left: 20, top: 30 }),
    querySelector: () => overlays.at(-1),
    append: overlay => overlays.push(overlay),
  };
  vm.runInNewContext(source, {
    matchMedia: () => ({ matches: reduced }),
    document: {
      addEventListener(name, fn, opts) {
        assert.equal(opts.passive, true, name);
        listeners.set(name, fn);
      },
      createElement: () => ({
        style: { setProperty: (key, value) => properties.set(key, value) },
        setAttribute: (key, value) => properties.set(key, value),
        addEventListener: (name, fn) => { properties.set(name, fn); },
        remove() { overlays.splice(overlays.indexOf(this), 1); },
      }),
    },
  });
  const send = (name, data = {}) => listeners.get(name)({
    target: media, clientX: 100, clientY: 110, pointerType: 'mouse',
    isPrimary: true, pointerId: 1, button: 0,
    preventDefault: () => assert.fail('Drive navigation must stay native'),
    ...data,
  });
  return { send, overlays, properties, media };
}

test('mouse and touch activate the same four-corner focus without redirect changes', () => {
  for (const pointerType of ['mouse', 'touch']) {
    const { send, overlays, properties, media } = fixture();
    send('pointerdown', { pointerType });
    send('pointerup', { pointerType });
    assert.equal(overlays.length, 1);
    assert.equal(overlays[0].className, 'cast-tap-focus');
    assert.equal(properties.get('--cast-tap-x'), '80px');
    assert.equal(properties.get('--cast-tap-y'), '80px');
    assert.equal(properties.get('aria-hidden'), 'true');
    assert.equal(media.href, 'https://drive.google.com/drive/folders/synthetic');
    properties.get('animationend')();
    assert.equal(overlays.length, 0);
  }
});

test('background, non-primary buttons, drag, cancellation and reduced motion never show focus', () => {
  for (const run of [
    send => send('pointerdown', { target: { closest: () => null } }),
    send => send('pointerdown', { button: 2 }),
    send => { send('pointerdown'); send('pointermove', { clientX: 120 }); },
    send => { send('pointerdown'); send('dragstart'); },
    send => { send('pointerdown'); send('pointercancel'); },
  ]) {
    const { send, overlays } = fixture();
    run(send);
    send('pointerup');
    assert.equal(overlays.length, 0);
  }
  const { send, overlays } = fixture(true);
  send('pointerdown');
  send('pointerup');
  assert.equal(overlays.length, 0);
});
