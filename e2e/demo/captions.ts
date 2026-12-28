import type { Page } from '@playwright/test';

/** Shows (or replaces) a caption bar at the bottom centre of the page, then waits `ms` so it can be read. */
export async function caption(page: Page, text: string, ms = 2200): Promise<void> {
  await page.evaluate((t) => {
    let bar = document.getElementById('demo-caption');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'demo-caption';
      bar.style.cssText =
        'position:fixed;left:50%;bottom:36px;transform:translateX(-50%);z-index:2147483647;pointer-events:none;' +
        'background:rgba(15,18,25,0.82);color:#fff;font:600 28px/1.3 system-ui,sans-serif;padding:14px 28px;' +
        'border-radius:12px;max-width:90vw;text-align:center;';
      document.body.appendChild(bar);
    }
    bar.textContent = t;
  }, text);
  await page.waitForTimeout(ms);
}

/** Adds a 20 px dot that follows the mouse: Playwright's video shows no cursor. Call before navigating. */
export async function showCursor(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const add = () => {
      if (document.getElementById('demo-cursor')) return;
      const dot = document.createElement('div');
      dot.id = 'demo-cursor';
      dot.style.cssText =
        'position:fixed;left:0;top:0;width:20px;height:20px;margin:-10px 0 0 -10px;border-radius:50%;' +
        'background:rgba(255,80,60,0.75);border:2px solid #fff;box-shadow:0 0 6px rgba(0,0,0,.5);' +
        'z-index:2147483647;pointer-events:none;';
      document.body.appendChild(dot);
      // On window, in the capture phase and registered first: a drag handler may stop the event before the document sees it.
      for (const type of ['mousemove', 'pointermove']) {
        window.addEventListener(
          type,
          (e) => {
            const m = e as MouseEvent;
            dot.style.transform = `translate(${m.clientX}px, ${m.clientY}px)`;
          },
          true,
        );
      }
    };
    if (document.body) add();
    else document.addEventListener('DOMContentLoaded', add);
  });
}
