'use strict';

const { chromium } = require('./playwright-core');

const timeEntry = 'https://wd108.myworkday.com/njit/d/task/2998$10895.htmld';
const workdayIdentity = 'https://identity.wd108.myworkday.com';
const dayMs = 86400000;
const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const weekPattern = /^([A-Z][a-z]{2}) (\d{1,2})(?:, (\d{4}))?\s*[–-]\s*(?:([A-Z][a-z]{2}) )?(\d{1,2}), (\d{4})$/;
const hourPattern = /^Hours:\s*(\d+(?:\.\d+)?)$/;

function weekStart(label) {
    const match = weekPattern.exec(label.trim());
    if (!match) return null;
    const [, firstMonth, firstDay, firstYear, lastMonth, lastDay, lastYear] = match;
    const left = month.indexOf(firstMonth);
    const right = lastMonth ? month.indexOf(lastMonth) : left;
    if (left < 0 || right < 0) return null;
    const start = Date.UTC(firstYear ? Number(firstYear) : Number(lastYear) - (left > right ? 1 : 0), left, Number(firstDay));
    const end = Date.UTC(Number(lastYear), right, Number(lastDay));
    return end - start === 6 * dayMs && new Date(start).getUTCDay() === 0 ? start : null;
}

function workdayDate(timestamp, padded) {
    const date = new Date(timestamp);
    const m = String(date.getUTCMonth() + 1);
    const d = String(date.getUTCDate());
    return padded ? m.padStart(2, '0') + '/' + d.padStart(2, '0') + '/' + date.getUTCFullYear() :
        weekday[date.getUTCDay()] + ', ' + m + '/' + d;
}

function parseDate(label) {
    const [m, d, y] = label.split('/').map(Number);
    return Date.UTC(y, m - 1, d);
}

async function calendar(page) {
    const deadline = Date.now() + 6500;
    let reason = 'Workday week did not finish loading.';
    while (Date.now() < deadline) {
        if (new URL(page.url()).origin !== new URL(timeEntry).origin) throw new Error('The NJIT Workday portal is no longer open.');
        const labels = (await page.getByRole('heading', { name: weekPattern }).filter({ visible: true }).allTextContents()).map(x => x.trim());
        const start = labels.length === 1 ? weekStart(labels[0]) : null;
        if (start !== null) {
            const hours = (await page.getByText(hourPattern).filter({ visible: true }).allTextContents())
                .map(x => Number(hourPattern.exec(x.trim())?.[1]));
            reason = 'Workday daily hours did not finish loading.';
            if (hours.length === 7 && hours.every(Number.isFinite)) {
                const headers = await Promise.all(hours.map(async (_, index) => {
                    const label = page.getByText(workdayDate(start + index * dayMs, false), { exact: true }).filter({ visible: true });
                    // Read the current DOM immediately. Workday can replace headers while recalculating hours.
                    return await label.evaluateAll(nodes => {
                        if (nodes.length !== 1) return null;
                        const box = nodes[0].getBoundingClientRect();
                        return box.width > 0 && box.height > 0 ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
                    });
                }));
                reason = 'Workday day columns did not finish loading.';
                if (headers.every((box, index) => box && (index === 0 || headers[index - 1].x < box.x)))
                    return { start, label: labels[0], hours, headers };
            }
        }
        await new Promise(resolve => setTimeout(resolve, 220));
    }
    throw new Error(reason);
}

async function findWeek(page, target) {
    let visible = await calendar(page);
    for (let i = 0; i < 53 && (target < visible.start || target >= visible.start + 7 * dayMs); i++) {
        const oldHeading = page.getByRole('heading', { name: visible.label, exact: true });
        await page.getByRole('button', { name: target < visible.start ? 'Previous Week' : 'Next Week', exact: true }).click({ timeout: 8000 });
        await oldHeading.waitFor({ state: 'hidden', timeout: 8000 });
        visible = await calendar(page);
    }
    if (target < visible.start || target >= visible.start + 7 * dayMs)
        throw new Error('The approved date is outside the available Workday calendar range.');
    return visible;
}

async function locked(page, target) {
    const notices = await page.getByText('Time Period Lockout', { exact: true }).evaluateAll(elements =>
        elements.map(element => {
            for (let node = element, depth = 0; node && depth < 4; node = node.parentElement, depth++) {
                const range = node.innerText.match(/(\d{1,2}\/\d{1,2}\/\d{4})\s*[–-]\s*(\d{1,2}\/\d{1,2}\/\d{4})/);
                if (range) return [range[1], range[2]];
            }
            return null;
        }));
    if (notices.includes(null)) throw new Error('A Workday lockout was shown without readable dates.');
    return notices.some(([begin, end]) => target >= parseDate(begin) && target <= parseDate(end));
}

async function openDay(page, header, target) {
    const dialog = page.getByRole('dialog', { name: 'Enter Time', exact: true });
    // Start below the calendar notices, which can occupy the top of the day column.
    for (const offset of [286, 224, 174, 132, 96]) {
        const point = { x: header.x + header.width / 2, y: header.y + header.height + offset };
        const blank = await page.evaluate(({ x, y }) => {
            const hit = document.elementFromPoint(x, y);
            return Boolean(hit?.closest('td, [role="cell"], [role="gridcell"]') &&
                !hit.closest('button, a, [role="button"], [role="link"], input'));
        }, point);
        if (!blank) continue;
        await page.mouse.click(point.x, point.y);
        try { await dialog.waitFor({ timeout: 2200 }); }
        catch (error) {
            const anotherDialog = await page.getByRole('dialog').first().isVisible();
            if (error.name !== 'TimeoutError' || anotherDialog || new URL(page.url()).origin !== new URL(timeEntry).origin) throw error;
            continue;
        }
        if (!(await dialog.getByText(workdayDate(target, true), { exact: true }).isVisible()) ||
            (await dialog.getByRole('option', { name: /^Worked Time(?:,|$)/ }).count()) !== 1)
            throw new Error('Workday entry date or Worked Time type could not be verified.');
        return dialog;
    }
    throw new Error('Could not open the Workday entry for this date.');
}

async function addDay(page, day, savedCents = 0) {
    const target = Date.parse(day.Date + 'T00:00:00Z');
    if (!Number.isFinite(target) || new Date(target).toISOString().slice(0, 10) !== day.Date ||
        !/^\d+(?:\.\d{1,2})?$/.test(day.Hours) || Number(day.Hours) <= 0 || Number(day.Hours) > 24)
        throw new Error('Sling returned an invalid shift date or duration.');
    if (new URL(page.url()).hostname !== 'wd108.myworkday.com') throw new Error('The NJIT Workday portal is no longer open.');
    const view = await findWeek(page, target);
    const index = (target - view.start) / dayMs;
    if (await locked(page, target)) return 'Locked';
    const currentCents = Math.round(view.hours[index] * 100);
    if (savedCents === 0 && currentCents > 0) return 'Existing hours left as-is';
    if (currentCents !== savedCents) throw new Error('Workday hours changed. Check this date before retrying.');
    const expectedCents = savedCents + Math.round(Number(day.Hours) * 100);
    const dialog = await openDay(page, view.headers[index], target);
    const hours = dialog.getByRole('textbox', { name: 'Hours', exact: true });
    if (Number(await hours.inputValue()) !== 0) throw new Error('The Workday entry already contains hours.');
    await hours.fill(day.Hours);
    if (Number(await hours.inputValue()) !== Number(day.Hours)) throw new Error('Workday did not accept the hours.');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click({ timeout: 8000 });
    await dialog.waitFor({ state: 'hidden', timeout: 12000 });
    for (let i = 0; i < 12; i++) {
        const updated = await calendar(page);
        if (updated.start === view.start && Math.round(updated.hours[index] * 100) === expectedCents) return 'Saved ' + day.Hours + ' h';
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error('Save could not be verified. Check Workday before retrying.');
}

function isNjitWorkdayLogin(url) {
    return url.origin === 'https://login.njit.edu' && !url.username && !url.password &&
        /^\/app\/njit_workdayprod_1\/[a-zA-Z0-9]+\/sso\/saml\/?$/.test(url.pathname);
}

async function autofillLogin(page, login) {
    if (!login?.Ucid || !login.Password || !isNjitWorkdayLogin(new URL(page.url()))) return false;
    const user = page.getByLabel('UCID', { exact: true }).and(page.locator('input'));
    const password = page.getByLabel('Password', { exact: true }).and(page.locator('input[type="password"]'));
    if (await user.count() !== 1 || await password.count() !== 1 ||
        !await user.isVisible() || !await password.isVisible()) return false;
    const userField = await user.elementHandle();
    const passwordField = await password.elementHandle();
    try {
        if (!isNjitWorkdayLogin(new URL(page.url()))) return false;
        const currentUcid = (await userField.inputValue()).trim();
        if (currentUcid && currentUcid !== login.Ucid) return 'existing';
        if (await passwordField.inputValue()) return currentUcid === login.Ucid ? 'ready' : 'existing';
        if (!currentUcid) await userField.fill(login.Ucid, { timeout: 3000 });
        if ((await userField.inputValue()).trim() !== login.Ucid) return 'existing';
        await passwordField.fill(login.Password, { timeout: 3000 });
        return 'ready';
    } catch {
        throw new Error('Workday autofill could not finish. Sign in manually and try again.');
    } finally {
        await userField.dispose().catch(() => {});
        await passwordField.dispose().catch(() => {});
    }
}

async function clickNjitSignInButton(page, name) {
    const action = page.getByRole('button', { name, exact: true });
    if (!isNjitWorkdayLogin(new URL(page.url())) || await action.count() !== 1 || !await action.isVisible())
        return false;
    const button = await action.elementHandle();
    try {
        if (!isNjitWorkdayLogin(new URL(page.url()))) return false;
        await button.click({ timeout: 5000 });
        return true;
    } finally { await button.dispose().catch(() => {}); }
}

async function chooseDuoPush(page, openedOptions) {
    const url = new URL(page.url());
    if (url.protocol !== 'https:' || !/^api-[a-z0-9]+\.duosecurity\.com$/i.test(url.hostname)) return null;
    const pending = page.getByRole('heading', { name: /Check for a Duo Push|Verify with Duo Push|Enter the verification code/i });
    if (await pending.first().isVisible()) return 'waiting';
    const optionName = /^(?:(?:Verified )?Duo Push|Send (?:me )?a Push)(?:$|[\s:·,–-])/i;
    const push = page.getByRole('button', { name: optionName })
        .or(page.getByRole('link', { name: optionName }))
        .or(page.getByRole('option', { name: optionName }));
    const count = await push.count();
    const picker = page.getByRole('heading', { name: 'Select an option to log in', exact: true });
    const choice = count === 0 && await picker.isVisible() ? page.getByText('Duo Push', { exact: true }) : push;
    if (await choice.count() === 1 && await choice.isVisible()) {
        await choice.click({ timeout: 5000 });
        return 'waiting';
    }
    const other = page.getByRole('button', { name: 'Other options', exact: true })
        .or(page.getByRole('link', { name: 'Other options', exact: true }));
    if (!openedOptions && await other.count() === 1 && await other.isVisible()) {
        await other.click({ timeout: 5000 });
        return 'options';
    }
    return null;
}

function isWorkdayTimeout(url) {
    return url.origin === workdayIdentity && /^\/wday\/authgwy\/njit\/upc\/signout\/timeout\/?$/.test(url.pathname);
}

function isRememberDevicePrompt(url) {
    return url.origin === workdayIdentity && url.pathname === '/wday/authgwy/njit/upc/login' &&
        url.searchParams.get('pending') === 'trust';
}

async function rememberWorkdayDevice(page) {
    const heading = page.getByRole('heading', { name: 'Should we remember this device?', exact: true });
    const remember = page.getByRole('checkbox', { name: 'Remember this device', exact: true });
    const submit = page.getByRole('button', { name: 'Submit', exact: true });
    if (!await heading.isVisible() || await remember.count() !== 1 || await submit.count() !== 1 ||
        !await remember.isVisible() || !await submit.isVisible() || !isRememberDevicePrompt(new URL(page.url()))) return false;
    await remember.check({ timeout: 5000 });
    if (!isRememberDevicePrompt(new URL(page.url())) || !await submit.isEnabled()) return false;
    const button = await submit.elementHandle();
    try {
        if (!isRememberDevicePrompt(new URL(page.url()))) return false;
        await button.click({ timeout: 5000 });
        return true;
    } finally { await button.dispose().catch(() => {}); }
}

async function signIn(page, login, report = () => {}) {
    page.setDefaultTimeout(10000);
    report('Opening Workday…');
    const current = new URL(page.url());
    if (!isWorkdayTimeout(current) && !isRememberDevicePrompt(current))
        await page.goto(timeEntry, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const ready = page.getByRole('heading', { name: 'Summary', exact: true });
    let nextTimeoutRetry = 0;
    let returnedHome = false;
    let choseSso = false;
    let loginHandled = false;
    let submitted = false;
    let verified = false;
    let openedOptions = false;
    let waitingForDuo = false;
    let rememberedDevice = false;
    const deadline = Date.now() + 240000;
    while (Date.now() < deadline) {
        const url = new URL(page.url());
        if (url.origin === 'https://wd108.myworkday.com' && await ready.isVisible()) return;
        if (isRememberDevicePrompt(url)) {
            report('Remembering this Edge profile…');
            if (!rememberedDevice) rememberedDevice = await rememberWorkdayDevice(page);
            await new Promise(resolve => setTimeout(resolve, 600));
            continue;
        }
        if (isWorkdayTimeout(url)) {
            report('Reopening Workday sign-in…');
            if (submitted || verified) throw new Error('Workday ended the sign-in session. Try again from Toolbox.');
            const restart = page.getByRole('button', { name: 'Sign In', exact: true })
                .or(page.getByRole('link', { name: 'Sign In', exact: true }));
            if (Date.now() >= nextTimeoutRetry && await restart.count() === 1 && await restart.isVisible()) {
                if (!isWorkdayTimeout(new URL(page.url()))) continue;
                try {
                    await restart.click({ timeout: Math.min(8000, Math.max(1, deadline - Date.now())) });
                } catch (error) {
                    if (error.name !== 'TimeoutError' || !isWorkdayTimeout(new URL(page.url()))) throw error;
                }
                nextTimeoutRetry = Date.now() + 3000;
                returnedHome = false;
                choseSso = false;
                loginHandled = false;
            }
            await new Promise(resolve => setTimeout(resolve, 600));
            continue;
        }
        if (!choseSso && url.origin === workdayIdentity) {
            report('Connecting to NJIT SSO…');
            const sso = page.getByRole('button', { name: 'NJIT SSO', exact: true })
                .or(page.getByRole('link', { name: 'NJIT SSO', exact: true }));
            if (await sso.isVisible()) {
                await sso.click();
                choseSso = true;
            }
        }
        if (!returnedHome && url.hostname === 'wd108.myworkday.com' && /\/home\.htmld$/.test(url.pathname)) {
            await page.goto(timeEntry, { waitUntil: 'domcontentloaded', timeout: 45000 });
            returnedHome = true;
        }
        if (!loginHandled && isNjitWorkdayLogin(url)) {
            if (!login) report('Sign in to NJIT in Edge.');
            else {
                const result = await autofillLogin(page, login);
                if (result === 'ready') {
                    report('Signing in to NJIT…');
                    submitted = await clickNjitSignInButton(page, 'Sign in');
                }
                if (result === 'existing') report('Check the NJIT sign-in form in Edge.');
                loginHandled = result === 'existing' || submitted;
            }
        }
        if (!verified && isNjitWorkdayLogin(new URL(page.url())) &&
            await page.getByRole('heading', { name: 'Verify with NJIT Duo', exact: true }).isVisible()) {
            verified = await clickNjitSignInButton(page, 'Verify');
        }
        if ((submitted || verified) && !waitingForDuo) {
            const duo = await chooseDuoPush(page, openedOptions);
            if (duo === 'options') openedOptions = true;
            if (duo === 'waiting') {
                waitingForDuo = true;
                report('Complete Duo verification to continue.');
            }
        }
        await new Promise(resolve => setTimeout(resolve, 600));
    }
    if (isWorkdayTimeout(new URL(page.url())))
        throw new Error('Workday kept returning to the session timeout page. Try again from Toolbox.');
    throw new Error('Sign-in timed out. Complete NJIT sign-in in Edge and try again.');
}

async function run(context, input, onProgress = () => {}) {
    const results = [];
    let lastStatus;
    const report = message => {
        if (message === lastStatus) return;
        lastStatus = message;
        onProgress(message);
    };
    let page;
    let activeDay;
    let ready = false;
    try {
        page = context.pages()[0] ?? await context.newPage();
        await signIn(page, input.login, report);
        ready = true;
        input.login = null;
        const savedByDate = new Map();
        for (const day of input.days) {
            report('Checking Workday · shift ' + (results.length + 1) + ' of ' + input.days.length);
            activeDay = day.Date;
            const savedCents = savedByDate.get(day.Date) ?? 0;
            const outcome = await addDay(page, day, savedCents);
            if (outcome === 'Saved ' + day.Hours + ' h')
                savedByDate.set(day.Date, savedCents + Math.round(Number(day.Hours) * 100));
            results.push([day.Date, day.Shift, outcome].filter(Boolean).join(' · '));
            activeDay = null;
        }
    } catch (error) {
        const message = activeDay && page && isWorkdayTimeout(new URL(page.url())) ?
            'Session expired. Check this date in Workday before retrying.' :
            error.name === 'TimeoutError' ? 'Workday did not respond as expected. Check Workday before retrying.' : error.message;
        results.push((activeDay ? activeDay + ' · ' : '') + message.split('\n')[0]);
    } finally {
        input.login = null;
    }
    if (ready && input.screenshot && !page.isClosed() && new URL(page.url()).origin === new URL(timeEntry).origin) {
        try {
            if (!await page.getByRole('dialog').first().isVisible()) {
                report('Saving calendar screenshot…');
                await require('node:fs/promises').mkdir(require('node:path').dirname(input.screenshot), { recursive: true });
                await page.screenshot({ path: input.screenshot, type: 'png', timeout: 8000 });
            }
        } catch {
            results.push('Could not save the calendar screenshot.');
        }
    }
    return results.join('\n');
}

async function main() {
    let context;
    const inputLines = require('node:readline').createInterface({ input: process.stdin, crlfDelay: Infinity });
    try {
        for await (const line of inputLines) {
            const input = JSON.parse(line);
            if (!context) {
                try {
                    context = await chromium.launchPersistentContext(input.profile, {
                        channel: 'msedge', headless: false, chromiumSandbox: true,
                        viewport: { width: 1440, height: 950 }, acceptDownloads: false
                    });
                    context.once('close', () => { context = null; });
                } catch {
                    process.stdout.write(JSON.stringify('Could not open the dedicated Edge profile. Close other Toolbox Workday windows and try again.') + '\n');
                    continue;
                }
            }
            const result = await run(context, input, progress => process.stdout.write(JSON.stringify({ progress }) + '\n'));
            process.stdout.write(JSON.stringify(result) + '\n');
        }
    } finally {
        if (context) await context.close();
    }
}

if (require.main === module) main().catch(() => {
    process.stdout.write(JSON.stringify('The Edge helper stopped. Check Workday before retrying.') + '\n');
});

module.exports = { weekStart, addDay, signIn, findWeek, openDay, locked, autofillLogin, chooseDuoPush, run };
