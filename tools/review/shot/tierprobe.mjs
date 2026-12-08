// which quality tier the page picked, and its settings: node tierprobe.mjs [extra url params]
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: 'new', args: ['--no-sandbox', ...GL_ARGS, '--window-size=1280,720'] });
const page = await browser.newPage(); await page.setViewport({ width: 1280, height: 720 });
const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 300)); });
await page.goto(`http://127.0.0.1:8123/index.html?cam=-1086,-2.5,-1330,0,0${process.argv[2] || ''}`, { waitUntil: 'load', timeout: 180000 });
await page.waitForFunction('window.__ready === true', { timeout: 240000, polling: 500 });
const r = await page.evaluate(() => { const g = window.__game; return { q: g.quality, pr: g.renderer.getPixelRatio(), msaa: g.renderer.getContext().getContextAttributes().antialias, shadow: g.atmo.sun.shadow.mapSize.x, ssao: g.ssao.enabled, ssaoAlloc: !!g.ssao.pass, grass: !!g.grass, hi: !!g.groundDetail, streetsDist: g.streets.buildDist, gov: !!g.governor }; });
console.log(JSON.stringify(r), errs.slice(0, 3));
await browser.close();
