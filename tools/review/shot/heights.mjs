// Game terrain heights at points: node heights.mjs x,z [x,z ...]   (terrain.heightAt, the ground the game draws)
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
const pts = process.argv.slice(2).map((s) => s.split(',').map(Number));
const [x0, z0] = pts[0];
const browser = await puppeteer.launch({ protocolTimeout: 900000, executablePath: '/usr/bin/chromium', headless: 'new', args: ['--no-sandbox', ...GL_ARGS, '--window-size=400,300'] });
const page = await browser.newPage();
await page.setViewport({ width: 400, height: 300 });
await page.goto(`http://127.0.0.1:8123/index.html?cam=${x0},-2.5,${z0},0,0&pr=1`, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 900000, polling: 1000 });
const h = await page.evaluate((pts) => pts.map(([x, z]) => window.__game.terrain.heightAt(x, z)), pts);
pts.forEach(([x, z], i) => console.log(x, z, h[i].toFixed(2)));
await browser.close();
