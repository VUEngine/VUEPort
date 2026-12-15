/**
 * An audio device the browser lists but cannot open (a monitor's DisplayPort output while the monitor sleeps) used to
 * leave the picture black: the audio clocks emulation, and no click helps. Chrome resolves resume() and reports an
 * error, Firefox leaves resume() pending. The emulator now runs the machine without sound, on an output-less sink where
 * the browser has setSinkId (Chrome), otherwise on the worker's silent clock (Firefox, Safari), says so, and brings the
 * sound back once the device works. Here the real context is kept suspended while the "device" is dead, so neither its
 * clock nor the worklet moves, as on the broken machine.
 *
 * Usage: node tests/dead-audio-device-probe.mjs (after `yarn build`)
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(__dirname, '..', 'dist');

let failures = 0;
const check = (label, ok, detail = '') => {
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}${ok || !detail ? '' : `: ${detail}`}`);
    if (!ok) {
        failures++;
    }
};

if (!existsSync(path.join(dist, 'index.html'))) {
    console.log('\nskipped: dist is not built\n');
    process.exit(0);
}

const TYPES = {
    '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
    '.json': 'application/json', '.wasm': 'application/wasm', '.map': 'application/json',
    '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon',
};
const ROM = Buffer.alloc(8 * 131072);
{
    const header = ROM.length - 544;
    ROM.write('VUEPORT PROBE'.padEnd(20, ' '), header, 'ascii');
    ROM.write('VU', header + 25, 'ascii');
    ROM.write('VPRB', header + 27, 'ascii');
    ROM[header + 31] = 1;
}

const server = createServer(async (request, response) => {
    const url = request.url === '/' ? '/index.html' : request.url.split('?')[0];
    if (url === '/probe.vb') {
        response.writeHead(200, {
            'content-type': 'application/octet-stream',
            'access-control-allow-origin': '*',
        });
        response.end(ROM);
        return;
    }
    try {
        const body = await readFile(path.join(dist, url));
        response.writeHead(200, {
            'content-type': TYPES[path.extname(url)] ?? 'application/octet-stream',
        });
        response.end(body);
    } catch {
        response.writeHead(404).end();
    }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

let puppeteer;
try {
    puppeteer = (await import(require.resolve('puppeteer', { paths: [__dirname, process.cwd()] }))).default;
} catch {
    console.log('\nThis probe drives a real browser and needs puppeteer.\n');
    server.close();
    process.exit(1);
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const PICTURE = '.vp-screen-picture > canvas'
    + ':not(.vp-screen-overlay):not(.vp-screen-glow):not(.vp-screen-placeholder)';
const running = text => /\d/.test(text) && !text.startsWith('0%');

// the probe plays the browser's part in blocking audio itself; Chrome's own autoplay policy, which carries over from
// page to page within one browser, would only make the outcome depend on the order of the scenarios
const browser = await puppeteer.launch({ args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });

/**
 * `chrome`: setSinkId exists and resume() resolves without the clock moving; otherwise there is no setSinkId and
 * resume() stays pending until the device works. `clicked`: the page has had a gesture before the game starts, as when
 * it is opened from the library; without one it waits for a click first, as the second player's window does.
 */
async function scenario(title, { chrome, clicked }) {
    console.log(`\n${title}`);
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));

    await page.setRequestInterception(true);
    page.on('request', request => {
        if (request.url().includes('api.vueport.net/')) {
            request.respond({
                status: 200, contentType: 'application/json',
                headers: { 'access-control-allow-origin': '*' }, body: '[]',
            });
            return;
        }
        request.continue();
    });

    await page.evaluateOnNewDocument(({ chrome, clicked }) => {
        // the texts are compared in English, whatever this machine's language
        Object.defineProperty(navigator, 'languages', { value: ['en-US'] });
        Object.defineProperty(navigator, 'language', { value: 'en-US' });

        // Puppeteer runs every evaluate as a gesture, so activation is the probe's to say (see blocked-audio-probe.mjs)
        let active = clicked;
        for (const type of ['pointerdown', 'keydown', 'touchstart']) {
            window.addEventListener(type, () => { active = true; }, true);
        }
        Object.defineProperty(navigator, 'userActivation', {
            configurable: true,
            value: { get hasBeenActive() { return active; }, get isActive() { return false; } },
        });

        window.__dead = true;
        window.__sinks = [];
        const realResume = AudioContext.prototype.resume;
        const realSuspend = AudioContext.prototype.suspend;
        const waiting = [];
        AudioContext.prototype.resume = function resume() {
            if (!window.__dead || this.__sinkNone) {
                return realResume.call(this);
            }
            if (chrome) {
                return Promise.resolve(); // settles, plays nothing
            }
            return new Promise(resolve => waiting.push(() => resolve(realResume.call(this))));
        };
        if (chrome) {
            AudioContext.prototype.setSinkId = async function setSinkId(sink) {
                window.__sinks.push(typeof sink === 'string' ? sink : sink.type);
                this.__sinkNone = typeof sink === 'object' && sink.type === 'none';
                if (!this.__sinkNone && window.__dead) {
                    await realSuspend.call(this);
                }
            };
        } else {
            delete AudioContext.prototype.setSinkId;
        }
        // the output works again, which the browser announces as a device change
        window.__revive = () => {
            window.__dead = false;
            for (const resume of waiting.splice(0)) {
                resume();
            }
            navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
        };

        // toasts go away by themselves, so every one shown is kept
        window.__toasts = [];
        setInterval(() => {
            for (const toast of document.querySelectorAll('.vp-toast')) {
                const entry = `${toast.className}|${toast.textContent}`;
                if (!window.__toasts.includes(entry)) {
                    window.__toasts.push(entry);
                }
            }
        }, 100);
    }, { chrome, clicked });

    const speed = () => page.$eval('.vp-status-value', el => el.textContent ?? '').catch(() => '');
    const runningSoon = async () => {
        let reading = await speed();
        for (let attempt = 0; attempt < 16 && !running(reading); attempt++) {
            await wait(500);
            reading = await speed();
        }
        return reading;
    };
    const toasts = () => page.evaluate(() => window.__toasts);
    const promptHidden = () => page.$eval('.vp-screen-prompt', prompt => prompt.hidden).catch(() => true);

    await page.goto(`${origin}/index.html?rom=${encodeURIComponent(`${origin}/probe.vb`)}`,
        { waitUntil: 'networkidle0' });
    await page.waitForSelector(PICTURE, { timeout: 20000 }).catch(() => undefined);

    if (!clicked) {
        await wait(2500);
        check('an unclicked window first waits for a click, as autoplay may be all that holds it',
            !await promptHidden() && !running(await speed()));
        await page.mouse.click(640, 400);
    }

    let reading = await runningSoon();
    check('the machine runs although the device never plays', running(reading), `speed reads "${reading}"`);
    // the first speed report can beat the core's own word on the switch by a few milliseconds
    const warned = async () => (await toasts())
        .some(toast => toast.includes('vp-toast-warn') && toast.includes('without sound'));
    for (let attempt = 0; attempt < 30 && !(await promptHidden() && await warned()); attempt++) {
        await wait(100);
    }
    check('with no "Click to play" over the picture', await promptHidden());
    check('and says it runs without sound', await warned(), JSON.stringify(await toasts()));
    const sinks = await page.evaluate(() => window.__sinks);
    if (chrome) {
        check('on an output-less sink, keeping the context\'s clock', sinks.at(-1) === 'none', JSON.stringify(sinks));
    } else {
        check('on the worker\'s clock, as there is no sink to choose', sinks.length === 0, JSON.stringify(sinks));
    }

    await page.evaluate(() => window.__revive());
    let back = false;
    for (let attempt = 0; attempt < 20 && !back; attempt++) {
        await wait(250);
        back = (await toasts()).some(toast => toast.includes('Sound is back.'));
    }
    check('once the device works, the sound comes back and says so', back, JSON.stringify(await toasts()));
    if (chrome) {
        const after = await page.evaluate(() => window.__sinks);
        check('on the default device again', after.at(-1) === '', JSON.stringify(after));
    }
    await wait(1500);
    reading = await runningSoon();
    check('and the machine keeps running, clocked by the audio again', running(reading), `speed reads "${reading}"`);

    check('nothing errored throughout', errors.length === 0, errors.slice(0, 3).join(' | '));
    await page.close();
}

await scenario('Chrome: the device errors, setSinkId is there', { chrome: true, clicked: true });
await scenario('Firefox and Safari: resume() hangs, no setSinkId', { chrome: false, clicked: true });
await scenario('Firefox, a window nobody has clicked yet', { chrome: false, clicked: false });

await browser.close();
server.close();

console.log(`\n${failures === 0 ? 'All checks passed.' : `${failures} check(s) failed.`}\n`);
process.exit(failures === 0 ? 0 : 1);
