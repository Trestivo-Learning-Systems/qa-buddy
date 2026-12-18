import { signInForCheck } from './dashboard-login.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { ZipWriter, TextReader, Uint8ArrayWriter } from '@zip.js/zip.js';
import { readFile } from 'node:fs/promises';

assert(
  process.env.GITHUB_ACTIONS === 'true' || process.env.QA_BUDDY_DISPOSABLE === '1',
  'Use a disposable installation. This check creates a demo campaign.',
);
const url = process.env.PACK_DASHBOARD_URL || 'http://127.0.0.1:4175';
const file = (name, content) => ({
  name,
  mimeType: 'application/octet-stream',
  buffer: Buffer.from(content),
});
async function archive(name, files) {
  const zip = new ZipWriter(new Uint8ArrayWriter());
  for (const [path, text] of Object.entries(files)) await zip.add(path, new TextReader(text));
  return file(name, await zip.close());
}

const word = await archive('word.docx', {
  'word/document.xml':
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl>' +
    [
      ['ID', 'Steps', 'Expected Result'],
      ['W1', 'Click Add to cart', '$13.75'],
    ]
      .map(
        (cells) =>
          '<w:tr>' +
          cells.map((cell) => '<w:tc><w:p><w:r><w:t>' + cell + '</w:t></w:r></w:p></w:tc>').join('') +
          '</w:tr>',
      )
      .join('') +
    '</w:tbl></w:body></w:document>',
});
const excel = await archive('sheet.xlsx', {
  'xl/workbook.xml':
    '<workbook xmlns:r="urn:r"><sheets><sheet name="Shop" r:id="rId2"/><sheet name="Hidden" state="hidden" r:id="rId2"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels':
    '<Relationships><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
  'xl/sharedStrings.xml': '<sst><si><t>Steps</t></si><si><t>Expected Result</t></si></sst>',
  'xl/worksheets/sheet2.xml':
    '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row><c r="C2" t="inlineStr"><is><t>Pack Coffee Co.</t></is></c></row></sheetData></worksheet>',
});
const browser = await chromium.launch();
const page = await browser.newPage();
await signInForCheck(page, url);
const errors = [];
page.on('pageerror', (err) => errors.push(err.message));
page.setDefaultTimeout(15000);
const picker = page.locator('#migrationFiles');
const counts = page.locator('#migrationCounts');
const open = async () => {
  await page.goto(url);
  await page.locator('#stats strong').first().waitFor();
  await page.click('#migrate');
};
try {
  await page.setContent('<p>see Subtotal</p>');
  const pdf = file('cart.pdf', await page.pdf());
  await open();
  await page.setInputFiles('#uftData', 'tests/fixtures/uft/synthetic.csv');
  await page.setInputFiles('#uftFolder', 'tests/fixtures/uft/Demo');
  await counts.filter({ hasText: '1 Ready' }).waitFor();
  assert.equal(await page.inputValue('#caseEdit'),
    'click @id:Guest | fill @id:Query = Demo | click @id:Find | exact-name @id:Record = QA-123');
  await open();
  await picker.setInputFiles([
    word,
    excel,
    pdf,
    file('duplicate.csv', 'Steps,Expected\nClick Add to cart,$13.75'),
    file('qa.tsv', 'Title\tSteps\tExpected\nCheck cart\tInspect cart\t'),
    file('bad.csv', 'wrong,columns\nx,y'),
  ]);
  await page.locator('#migrationNotice').filter({ hasText: 'bad.csv' }).waitFor();
  assert.equal(
    await counts.textContent(),
    '3 Ready · 1 Review · 1 Duplicate · 0 Added',
    await page.locator('#migration').innerText(),
  );
  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    assert(await page.locator('#migration').evaluate((el) => el.scrollWidth <= el.clientWidth));
  }
  await page.selectOption('#caseFilter', 'Review');
  await page.fill('#caseEdit', 'click Add to cart');
  await page.click('#reviewCase');
  assert.match(await page.innerText('#caseIssue'), /assertion/);
  await page.fill('#caseEdit', 'see Coffee beans');
  await page.click('#reviewCase');
  await page.selectOption('#caseFilter', '');
  assert.match(await counts.textContent(), /^4 Ready/);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#saveMigration')]);
  const saved = file('migration.json', await readFile(await download.path()));
  await page.reload();
  await open();
  await picker.setInputFiles(saved);
  await counts.filter({ hasText: '4 Ready' }).waitFor();
  await page.click('#nextBatch');
  await page.click('#applyBatch');
  const script = 'click Add to cart | see $13.75\nsee Pack Coffee Co.\nsee Subtotal\nsee Coffee beans';
  assert.equal(await page.inputValue('[name=docs]'), script);
  await page.click('#migrateDocs');
  await counts.filter({ hasText: '4 Added' }).waitFor();
  await picker.setInputFiles(
    file('bulk.txt', Array.from({ length: 100 }, (_, i) => 'see Item ' + i).join('\n')),
  );
  await counts.filter({ hasText: '100 Ready' }).waitFor();
  const [manifest] = await Promise.all([page.waitForEvent('download'), page.click('#saveManifest')]);
  const manifestData = JSON.parse(await readFile(await manifest.path(), 'utf8'));
  assert.equal(manifestData.plans.length, 7);
  // This dialog appends to the four scenarios already in setup, so the first
  // plan has the remaining capacity rather than a fresh plan's full 16.
  assert.equal(manifestData.plans[0].scenarios, 12);
  await page.click('#planBatches');
  await page.locator('#migrationNotice').filter({ hasText: 'Plan 1 of 7' }).waitFor();
  await page.click('#nextBatch');
  assert.match(await page.innerText('#batchCount'), /12 selected.*16\/16/);
  await page.click('#closeMigration');
  await page.setInputFiles('#file', file('invalid.csv', 'Bad header'));
  await page.locator('#importStatus').filter({ hasText: 'Include Steps' }).waitFor();
  assert.equal(await page.inputValue('[name=docs]'), script);
  await page.selectOption('#setup [name=mode]', 'standard');
  await page.getByRole('button', { name: /draft checks/i }).click();
  await page.locator('#script').waitFor();
  assert.equal(await page.inputValue('#script'), script);
  await page.fill('#testName', 'Migrated cart checks');
  await page.click('#saveTest');
  await page.locator('#saveStatus').filter({ hasText: 'Saved Migrated cart checks' }).waitFor();
  const library = await (await page.request.get(url + '/api/library')).json();
  assert(library.some((test) => test.name === 'Migrated cart checks' && test.script === script));
  await page.getByRole('button', { name: /choose delivery/i }).click();
  await page.getByRole('button', { name: /run campaign/i }).click();
  await page.locator('#detail .badge.passed').waitFor();
  assert.match(await page.innerText('#detail'), /4 passed · 0 failed/);
  assert.deepEqual(errors, []);
  console.log(
    'QA migration passed. Mixed imports, review, restore, batch limits and four demo checks verified.',
  );
} catch (error) {
  console.error(
    errors,
    await page.locator('#migrationNotice').textContent(),
    await page.locator('#error').textContent(),
  );
  throw error;
} finally {
  await browser.close();
}
