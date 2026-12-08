// usage: node sv.mjs <lat> <lon> <heading> <out.png> [pitch=5] [fov=80]
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
const [lat, lon, heading, out, pitch = '5', fov = '80'] = process.argv.slice(2);
const browser = await puppeteer.launch({
  executablePath: '/usr/bin/chromium', headless: 'new', userDataDir: '/home/alejandro/.cache/gavanite-chrome/sv0',
  args: ['--no-sandbox', ...GL_ARGS, '--window-size=1280,800', '--lang=es-ES'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
await page.setUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36');
const url = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lon}&heading=${heading}&pitch=${pitch}&fov=${fov}`;
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
await new Promise(r => setTimeout(r, 3000));
// EU consent page
if (page.url().includes('consent.google')) {
  const clicked = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button, input[type=submit]')].find(e => /rechazar todo|reject all|accept all|aceptar todo/i.test(e.innerText || e.value || ''));
    if (b) { b.click(); return b.innerText || b.value; } return null;
  });
  console.log('consent', clicked);
  await page.waitForNavigation({ timeout: 60000 }).catch(() => {});
  await new Promise(r => setTimeout(r, 3000));
}
await new Promise(r => setTimeout(r, +(process.env.WAIT || 25000)));
await page.screenshot({ path: out });
console.log('url', page.url().slice(0, 200));
await browser.close();
