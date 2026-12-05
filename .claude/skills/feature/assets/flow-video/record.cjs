// usage: node record.cjs <baseURL> <before|after> <outDir>
// Records Submit grades from a shared frame zero; the submit POST is faked so no data changes.
const { chromium } = require(require('path').join(process.cwd(), 'node_modules', '@playwright/test'));
const fs = require('fs');
const [base, mode, out] = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ baseURL: base, viewport: { width: 960, height: 760 }, recordVideo: { dir: out, size: { width: 960, height: 760 } } });
  const page = await ctx.newPage();
  const t0 = Date.now(); // video starts with the page
  const marks = {};
  const mark = k => { marks[k] = (Date.now() - t0) / 1000; };
  await page.route('**/api/faculty/classes/grade-submission', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const csId = route.request().postDataJSON().csId;
    const res = await route.fetch({ url: `${base}/api/faculty/classes/grade-submission?csId=${csId}`, method: 'GET' });
    const j = await res.json();
    const now = new Date();
    Object.assign(j, { status: 'submitted', deadlineStatus: 'submitted', submittedAt: now.toISOString(), graceUntil: new Date(+now + 864e5).toISOString() });
    await new Promise(r => setTimeout(r, 300));
    mark('done');
    await route.fulfill({ json: j });
  });
  await page.goto('/login');
  await page.fill('input[inputmode="email"]', 'faculty@bicol-u.edu.ph');
  await page.fill('input[type="password"]', 'Faculty123!');
  await page.click('button[type="submit"]');
  await page.waitForURL(u => !/^\/(login|2fa|mfa)/.test(u.pathname));
  await page.goto('/grades');
  await page.locator('select[aria-label^="Class"]').selectOption({ label: 'CLIN401 · CLINIC-4A · Clinical Dentistry I' });
  await page.waitForTimeout(2500);
  // Visible cursor with a click ring.
  await page.evaluate(() => {
    const c = document.createElement('div');
    c.id = 'demo-cursor';
    c.style.cssText = 'position:fixed;z-index:99999;left:480px;top:600px;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:rgba(15,23,42,.85);border:2px solid #fff;box-shadow:0 0 0 2px rgba(15,23,42,.35);pointer-events:none;transition:transform .15s';
    document.body.appendChild(c);
    addEventListener('mousemove', e => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
    addEventListener('mousedown', () => { c.style.transform = 'scale(1.8)'; setTimeout(() => { c.style.transform = ''; }, 180); }, true);
  });
  await page.mouse.move(480, 600);
  const click = async loc => {
    await loc.waitFor(); await page.waitForTimeout(350); const b = await loc.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 18 });
    await page.waitForTimeout(150);
    await loc.click();
  };
  await page.waitForTimeout(300);
  mark('zero');                       // shared frame zero: class picked, cursor resting
  await page.waitForTimeout(1000);
  await click(page.getByRole('button', { name: /^Submit grades$/i }));
  mark('confirm');                    // step 1: the confirmation opens
  await page.waitForTimeout(1300);
  await click(page.locator('[role=dialog] button', { hasText: /^Submit$/ }).last());
  if (mode === 'after') {
    await page.getByRole('heading', { name: 'Confirm It Is You' }).waitFor();
    mark('identity');                 // step 2 (new): marked when the dialog appears
    const pw = page.locator('#identity-check-password');
    await pw.waitFor({ timeout: 6000 }).catch(async e => { await page.screenshot({ path: out + '/dbg.png' }); throw e; });
    await click(pw);
    await pw.pressSequentially('Faculty123!', { delay: 35 });
    await page.waitForTimeout(400);
    await click(page.locator('[role=dialog] button[type=submit]').last());
  }
  await page.waitForTimeout(3500);    // end-state hold
  mark('end');
  await ctx.close(); await browser.close();
  const vid = fs.readdirSync(out).filter(f => f.endsWith('.webm')).map(f => [f, fs.statSync(`${out}/${f}`).mtimeMs]).sort((a, b) => b[1] - a[1])[0][0];
  fs.renameSync(`${out}/${vid}`, `${out}/${mode}.webm`);
  fs.writeFileSync(`${out}/${mode}.json`, JSON.stringify(marks));
  console.log(mode, JSON.stringify(marks));
})();
