(function() {
  const colorRegex = /background-color\s*:\s*(#242526|rgba\s*\(\s*36\s*,\s*37\s*,\s*38\s*,\s*1\.?0*\s*\)|rgba\s*\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*1\.?0*\s*\)|#([0-9a-fA-F]{6}))\s*;/gi;

  function isLightGray(r, g, b) {
    return r >= 50 && r <= 150 && g >= 50 && g <= 150 && b >= 50 && b <= 150 &&
           Math.abs(r - g) <= 20 && Math.abs(g - b) <= 20 && Math.abs(r - b) <= 20;
  }

  function processStyles() {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta?.getAttribute('content')?.toLowerCase().trim() !== '#242526') return;
    meta?.setAttribute('content', '#000000');

    document.querySelectorAll('style').forEach(style => {
      if (style.sheet?.cssRules) {
        try {
          Array.from(style.sheet.cssRules).forEach(rule => {
            const bg = rule.style?.backgroundColor.replace(/\s+/g, '').toLowerCase();
            if (bg === '#242526' || bg === 'rgba(36,37,38,1)' || bg === 'rgba(36,37,38,1.0)') {
              rule.style.backgroundColor = '#000000';
            } else if (bg.startsWith('rgba(')) {
              const match = bg.match(/rgba\((\d+),(\d+),(\d+),1\.?0*\)/);
              if (match && isLightGray(...match.slice(1).map(Number))) {
                rule.style.backgroundColor = '#121212';
              }
            } else if (bg.startsWith('#') && bg.length === 7) {
              const [r, g, b] = [1, 3, 5].map(i => parseInt(bg.slice(i, i + 2), 16));
              if (isLightGray(r, g, b)) rule.style.backgroundColor = '#121212';
            }
          });
        } catch (e) {}
      }

      if (style.innerHTML) {
        style.innerHTML = style.innerHTML.replace(colorRegex, (m, g, r, g2, b, hex) => {
          if (g === '#242526' || g === 'rgba(36,37,38,1.0)') return 'background-color:#000000;';
          if (r && g2 && b && isLightGray(+r, +g2, +b)) return 'background-color:#121212;';
          if (hex && isLightGray(...[0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)))) {
            return 'background-color:#121212;';
          }
          return m;
        });
      }
    });

    document.querySelectorAll('[style*="background-color"]').forEach(el => {
      const style = el.getAttribute('style').replace(colorRegex, (m, g, r, g2, b, hex) => {
        if (g === '#242526' || g === 'rgba(36,37,38,1.0)') return 'background-color:#000000;';
        if (r && g2 && b && isLightGray(+r, +g2, +b)) return 'background-color:#121212;';
        if (hex && isLightGray(...[0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)))) {
          return 'background-color:#121212;';
        }
        return m;
      });
      if (style !== el.getAttribute('style')) el.setAttribute('style', style);
    });
  }

  processStyles();

  new MutationObserver(mutations => {
    if (mutations.some(m =>
      (m.type === 'childList' && Array.from(m.addedNodes).some(n =>
        n.tagName === 'STYLE' || (n.nodeType === 1 && n.hasAttribute('style')) ||
        (n.tagName === 'META' && n.getAttribute('name') === 'theme-color'))) ||
      (m.type === 'characterData' && m.target.parentNode?.tagName === 'STYLE') ||
      (m.type === 'attributes' && (m.attributeName === 'style' ||
        (m.target.tagName === 'META' && m.attributeName === 'content'))))
    ) processStyles();
  }).observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['style', 'content']
  });
})();
// Fallback for Facebook's light theme. The script above only turns Facebook's
// own dark theme pure black; when Facebook is light, invert the whole page
// instead (white -> black) and turn pictures and videos back. The filter goes
// on <html> only: on the root it doesn't break fixed bars (on any other element
// it would). Facebook's dark theme looks better, so this steps aside as soon
// as Facebook is dark.
(function() {
  if (window.__sabiAmoledInvert) return;
  window.__sabiAmoledInvert = true;

  const STYLE_ID = '__sabi_amoled_invert';
  const FLIP = 'invert(1) hue-rotate(180deg)';
  const CSS = `
    html { filter: ${FLIP} !important; background: #fff !important; }
    /* Turned back so they look normal: media, and Sabi's own buttons and screens. */
    /* (Not CSS background images: Facebook uses those for small dark icons,
       which have to be inverted with the page to stay visible.) */
    img, video, canvas, iframe, embed, object, svg image,
    #__sabi_settings, #__sabi_gear, #__sabi_timeline, #custom-settings-btn {
      filter: ${FLIP} !important;
    }
  `;

  // Facebook's theme from its own page background (the filter doesn't
  // change computed colors, so this keeps working while inverted).
  const facebookIsLight = () => {
    for (const el of [document.body, document.documentElement]) {
      if (!el) continue;
      const m = getComputedStyle(el).backgroundColor.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/);
      if (!m || (m[4] !== undefined && +m[4] === 0)) continue; // transparent: look further up
      const [r, g, b] = [m[1], m[2], m[3]].map(Number);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b > 128;
    }
    return true; // no background set: browsers draw white
  };

  const setBars = () => {
    // The app colors the system bars from theme-color; black to match.
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta && meta.getAttribute('content') !== '#000000') meta.setAttribute('content', '#000000');
  };

  const update = () => {
    const style = document.getElementById(STYLE_ID);
    if (facebookIsLight()) {
      if (!style) {
        const s = document.createElement('style');
        s.id = STYLE_ID;
        s.textContent = CSS;
        (document.head || document.documentElement).appendChild(s);
      }
      setBars();
    } else if (style) {
      style.remove();
    }
  };

  update();
  // Facebook swaps its theme and its <head> without reloading; a cheap
  // check now and then catches both.
  setInterval(update, 1500);
})();
