// JavaScript: flow-bridge/controller.cjs — Node.js on Windows
// Chrome is launched with a dedicated persistent profile; no Google cookies are exported.
const { chromium } = require('playwright-core');
const readline = require('node:readline');
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID, createHash } = require('node:crypto');
const { spawn } = require('node:child_process');

const base = process.env.LOCALAPPDATA || process.env.APPDATA;
if (!base) { console.error('LOCALAPPDATA ou APPDATA não está disponível.'); process.exit(1); }
const profile = path.join(base, 'OmniStoryStudio', 'FlowChromeProfile');
const chromeCandidates = [
  process.env.OMNI_CHROME_PATH,
  process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
  path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'),
].filter(Boolean);
const executablePath = chromeCandidates.find(candidate => fs.existsSync(candidate));
if (!executablePath) { console.error('Google Chrome não foi encontrado. Defina OMNI_CHROME_PATH.'); process.exit(1); }
let context;
async function open(hidden = false) {
  if (context) {
    const existing = context.pages().find(p => /(^|\.)(?:flow\.google\.com|labs\.google)$/.test(new URL(p.url()).hostname));
    if (existing) {
      if (!hidden) await existing.bringToFront();
      return existing;
    }
  }
  const launchArgs = hidden
    ? ['--window-position=-32000,-32000', '--window-size=1280,800']
    : ['--start-maximized'];
  context ||= await chromium.launchPersistentContext(profile, { executablePath, headless: false, chromiumSandbox: true, viewport: null, args: launchArgs });
  context.on('close', () => { context = undefined; });
  const pages = context.pages();
  const page = pages[0] || await context.newPage();
  await page.goto('https://labs.google/fx/tools/flow', { waitUntil: 'domcontentloaded', timeout: 60000 });
  for (const extra of context.pages()) {
    if (extra !== page && extra.url() === 'about:blank') {
      try { await extra.close(); } catch {}
    }
  }
  if (!hidden) await page.bringToFront();
  return page;
}
const projectUrls = new Map();
const home = 'https://flow.google.com/';
const projectUrl = /^https:\/\/flow\.google\.com\/project\/[a-f0-9-]+(?:[/?#]|$)/i;
const editor = page => page.getByRole('textbox', { name: /Descreva seu objetivo|E agora\?|Describe your goal|What next/i });
const send = page => page.getByRole('button', { name: /^(Iniciar geração|Start generation)$/i });

const quotePattern = /custa\s+([\d.,]+)\s+créditos|costs\s+([\d.,]+)\s+credits/i;
const parseAmount = value => Number(value.replace(/\D/g, ''));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function publish(request, payload) {
  const temporary = request.status + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(payload));
  fs.renameSync(temporary, request.status);
}

async function readBalance(page) {
  const account = page.getByRole('button', { name: /^(Detalhes da conta|Account details)$/i });
  try {
    await account.click({ timeout: 3000 });
    const credits = page.getByRole('link', { name: /[\d.,]+.*(?:créditos do Google Flow|Google Flow credits)/i });
    const label = await credits.innerText({ timeout: 3500 });
    const amount = label.match(/[\d.,]+/);
    return amount ? parseAmount(amount[0]) : null;
  } catch {
    return null;
  } finally {
    const close = page.getByRole('button', { name: /Fechar painel da conta|Close account/i });
    if (await close.isVisible()) await close.click().catch(() => {});
  }
}

async function authorize(page, request, quote, balance) {
  const match = (await quote.innerText()).match(quotePattern);
  if (!match) throw new Error('O Flow não exibiu o custo da cena.');
  const cost = parseAmount(match[1] || match[2]);
  const token = randomUUID();
  const file = request.status + '.' + token;
  publish(request, { balance, cost, token, scene: request.index });
  try {
    while (await quote.isVisible()) {
      if (fs.existsSync(file)) {
        const decision = fs.readFileSync(file, 'utf8');
        if (decision !== 'approve' && decision !== 'reject') { await sleep(100); continue; }
        const action = decision === 'approve' ? /^(Aprovar|Approve)$/i : /^(Rejeitar|Reject)$/i;
        await page.getByRole('button', { name: action }).click({ timeout: 4000 });
        if (decision !== 'approve') throw new Error('Geração recusada no painel.');
        await quote.waitFor({ state: 'hidden', timeout: 10000 });
        return balance === null ? null : Math.max(0, balance - cost);
      }
      await sleep(350);
    }
    throw new Error('O pedido de créditos expirou ou foi respondido fora do painel.');
  } finally {
    fs.rmSync(file, { force: true });
    publish(request, { balance });
  }
}

function saveReceipt(file, value) {
  const temp = file + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value));
  fs.renameSync(temp, file);
}
const readReceipt = file => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;

async function saveClip(page, project, tiles, keys, key, output) {
  const temporary = output + '.partial';
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      if (page.url() !== project) await page.goto(project, { waitUntil: 'domcontentloaded' });
      const index = (await keys()).indexOf(key);
      if (index < 0) throw new Error('O clipe ainda não está na galeria do Flow.');
      await tiles.nth(index).getByRole('img', { name: /Miniatura do vídeo|video thumbnail/i }).click({ timeout: 8000 });
      await page.getByRole('button', { name: /^(Baixar mídia|Download media)$/i }).click({ timeout: 8000 });
      const original = page.getByRole('menuitem', { name: /Tamanho original|Original size/i });
      await original.waitFor({ timeout: 8000 });
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 45000 }),
        original.click({ timeout: 8000 }),
      ]);
      await download.saveAs(temporary);
      if (fs.statSync(temporary).size === 0) throw new Error('Download vazio.');
      fs.renameSync(temporary, output);
      return;
    } catch (error) {
      fs.rmSync(temporary, { force: true });
      if (attempt === 3) throw new Error('O vídeo ficou salvo no Flow. Tente a cena novamente para recuperar apenas o download. ' + error.message);
      await page.goto(project, { waitUntil: 'domcontentloaded' });
      await sleep(2200 * attempt);
    }
  }
}

async function waitUploadSettled(popover, basenames, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = await popover.evaluate((root, names) => {
      const opts = [...root.querySelectorAll('[role="option"]')];
      const uploading = [];
      const ready = new Set();
      for (const opt of opts) {
        const title = (opt.querySelector('.asset-title')?.textContent || '').trim();
        const full = (opt.innerText || '').trim().replace(/\s+/g, ' ');
        const busy = /^(?:Enviando|Uploading)\b/i.test(full)
          || Boolean(opt.querySelector('[role="progressbar"], mat-spinner, mat-progress-spinner, mat-progress-bar'));
        if (busy) uploading.push(title || full);
        else if (title) ready.add(title);
      }
      return { uploadingCount: uploading.length, missing: names.filter(name => !ready.has(name)) };
    }, basenames);
    if (status.uploadingCount === 0 && status.missing.length === 0) return;
    await sleep(600);
  }
  throw new Error('O upload das imagens de referência no Flow não concluiu a tempo.');
}

async function clearPromptChips(page) {
  const chips = page.locator('flow-ingredient-bar flow-ingredient-chip');
  for (let i = 0; i < 12; i++) {
    const count = await chips.count();
    if (count === 0) return;
    await chips.first().locator('button.chip-container').click({ timeout: 3000 }).catch(() => {});
    await sleep(250);
    if (await chips.count() >= count) break;
  }
}

async function waitChipsReady(page, minCount, timeoutMs = 20000) {
  const chips = page.locator('flow-ingredient-bar flow-ingredient-chip');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await chips.evaluateAll(nodes => ({
      count: nodes.length,
      busy: nodes.some(node => node.querySelector('[aria-busy="true"]') !== null),
    }));
    if (state.count >= minCount && !state.busy) return state.count;
    await sleep(300);
  }
  throw new Error('O Flow não concluiu a preparação das imagens anexadas ao prompt.');
}

async function attachFiles(page, files) {
  if (!files.length) return;
  await clearPromptChips(page);
  const add = page.getByRole('button', { name: /Adicionar elementos à caixa de comando|Add .*prompt/i });
  const popover = page.locator('flow-add-menu-popover-content');
  const ensurePopover = async () => {
    if (await popover.isVisible().catch(() => false)) return;
    await add.click({ timeout: 8000 });
    await popover.waitFor({ state: 'visible', timeout: 8000 });
  };
  await ensurePopover();
  await popover.locator('[role="option"]').first().waitFor({ timeout: 2500 }).catch(() => {});
  const readyTitles = new Set(await popover.evaluate(root => {
    const titles = [];
    for (const opt of root.querySelectorAll('[role="option"]')) {
      const title = (opt.querySelector('.asset-title')?.textContent || '').trim();
      const full = (opt.innerText || '').trim().replace(/\s+/g, ' ');
      if (title && !/^(?:Enviando|Uploading)\b/i.test(full)) titles.push(title);
    }
    return titles;
  }));
  const toUpload = files.filter(file => !readyTitles.has(path.basename(file)));
  if (toUpload.length) {
    const upload = popover.locator('button').filter({
      hasText: /Fazer upload|Enviar arquivos|Upload media|Upload files|Upload/i,
    }).last();
    await upload.waitFor({ state: 'visible', timeout: 7000 }).catch(() => {
      throw new Error('O menu de anexos do Flow não apresentou a opção de upload.');
    });
    const chooser = page.waitForEvent('filechooser', { timeout: 8000 });
    await Promise.all([chooser.then(file => file.setFiles(toUpload)), upload.click()]);
    await waitUploadSettled(popover, toUpload.map(file => path.basename(file)));
  }
  const chips = page.locator('flow-ingredient-bar flow-ingredient-chip');
  for (const file of files) {
    const name = path.basename(file);
    await ensurePopover();
    const titleFilter = page.locator('.asset-title', { hasText: new RegExp(`^${escapeRegex(name)}$`) });
    let option = popover.locator('[role="option"]')
      .filter({ has: titleFilter })
      .filter({ hasNotText: /^(?:Enviando|Uploading)\b/i })
      .first();
    if (!(await option.count())) {
      const search = popover.locator('input[aria-label*="Pesquisar"], input[aria-label*="Search"]').first();
      if (await search.isVisible().catch(() => false)) {
        await search.fill(name);
        await sleep(500);
      }
      option = popover.locator('[role="option"]')
        .filter({ has: titleFilter })
        .filter({ hasNotText: /^(?:Enviando|Uploading)\b/i })
        .first();
    }
    await option.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {
      throw new Error(`A imagem ${name} foi enviada, mas não ficou disponível para inclusão no comando do Flow.`);
    });
    const chipsBefore = await chips.count();
    await option.click({ timeout: 8000 });
    await sleep(450);
    if (await popover.isVisible().catch(() => false) && (await chips.count()) === chipsBefore) {
      const includeBtn = popover.getByRole('button', { name: /Incluir no comando|Include in prompt|Add to prompt/i }).first();
      if (await includeBtn.isVisible().catch(() => false)) {
        await includeBtn.click({ timeout: 5000 }).catch(() => {});
      }
    }
    await popover.waitFor({ state: 'hidden', timeout: 6000 }).catch(async () => {
      await page.keyboard.press('Escape').catch(() => {});
      await popover.waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {});
    });
    await waitChipsReady(page, chipsBefore + 1);
  }
}

async function clickSendWhenEnabled(page, timeoutMs = 20000) {
  const button = send(page);
  await button.waitFor({ state: 'visible', timeout: 10000 });
  const deadline = Date.now() + timeoutMs;
  while (await button.isDisabled()) {
    if (Date.now() >= deadline) {
      throw new Error('O botão "Iniciar geração" do Flow permaneceu desabilitado após preencher o prompt e anexar as imagens.');
    }
    await sleep(350);
  }
  await button.click({ timeout: 10000 });
}

async function extendNative(page, request, receipt, file, fingerprint, assets, assetFile, tiles, tileKeys, balance) {
  const original = assets[request.source];
  const img = /Miniatura do vídeo|video thumbnail/i;
  let editUrl = receipt?.editUrl || original?.editor;
  if (!editUrl) {
    const key = typeof original === 'string' ? original : original?.key;
    const index = key ? (await tileKeys()).indexOf(key) : -1;
    if (index < 0) throw new Error('O clipe anterior não está associado ao Flow. Nenhuma extensão foi cobrada.');
    await tiles.nth(index).getByRole('img', { name: img }).click();
    await page.getByRole('button', { name: /Baixar mídia|Download media/i }).waitFor({ timeout: 10000 });
    editUrl = page.url();
  } else if (page.url() !== editUrl) {
    await page.goto(editUrl, { waitUntil: 'domcontentloaded' });
  }
  const timecode = page.getByText(/^(Duração total|Total duration):\s*\d+:\d+:\d+$/i);
  const duration = async () => {
    const label = await timecode.innerText({ timeout: 8000 });
    const [, minutes, seconds] = label.match(/(\d+):(\d+):(\d+)/) || [];
    return Number(minutes) * 60 + Number(seconds);
  };
  if (!receipt) {
    if (Math.abs((await duration()) - request.prior) > 0.65) throw new Error('A duração do vídeo anterior no Flow mudou.');
    await page.getByRole('button', { name: /^Adicionar clipe$|^Add clip$/i }).click();
    await page.getByRole('menuitem', { name: /^Estender$|^Extend$/i }).click();
    await page.getByRole('textbox', { name: /Qual.*próxima etapa|What.*next/i }).fill(
      'Continue exatamente do último quadro, mantendo personagem, câmera e som. ' + request.prompt);
    if (request.references.length > 3) throw new Error('O Flow aceita até três imagens por extensão.');
    if (request.references.length) await attachFiles(page, request.references);
    await page.getByRole('button', { name: /Gatilho de configura|settings trigger/i }).click();
    const slider = page.getByRole('slider', { name: /Aumentar duração|extend duration/i });
    const value = () => slider.evaluate(element => Number(element.getAttribute('aria-valuenow') ?? element.value));
    const current = await value();
    if (!Number.isInteger(current)) throw new Error('Não foi possível ler o controle de duração do Flow.');
    for (let i = 0; i < Math.abs(current - request.duration); i++) {
      await slider.press(current < request.duration ? 'ArrowRight' : 'ArrowLeft');
    }
    if (await value() !== request.duration) throw new Error('O Flow não aceitou a duração configurada.');
    const price = page.getByRole('link', { name: /^[\d.,]+\s+(?:créditos|credits)$/i });
    // The cost label refreshes after the slider value changes.
    await price.waitFor({ timeout: 8000 });
    await sleep(800);
    const label = await price.innerText({ timeout: 8000 });
    const cost = parseAmount(label);
    if (!Number.isSafeInteger(cost) || cost < 0) throw new Error('O Flow não informou o custo da extensão.');
    const token = randomUUID();
    const decisionFile = request.status + '.' + token;
    publish(request, { balance, cost, token, scene: request.index });
    try {
      const deadline = Date.now() + 120000;
      while (!fs.existsSync(decisionFile) && Date.now() < deadline) await sleep(350);
      if (!fs.existsSync(decisionFile)) throw new Error('A confirmação da extensão expirou.');
      let decision = fs.readFileSync(decisionFile, 'utf8');
      if (!decision) { await sleep(120); decision = fs.readFileSync(decisionFile, 'utf8'); }
      if (decision !== 'approve') throw new Error('Extensão recusada no painel.');
      if (await value() !== request.duration || parseAmount(await price.innerText()) !== cost) {
        throw new Error('A duração ou o custo mudou. A extensão não foi enviada.');
      }
      await page.keyboard.press('Escape');
      if (!await page.getByRole('button', { name: /Sair do modo de extensão|Exit extend mode/i }).isVisible()) {
        throw new Error('O Flow saiu do modo de extensão antes do envio. Nenhum crédito foi aprovado no Google.');
      }
      await clickSendWhenEnabled(page);
      saveReceipt(file, { fingerprint, editUrl, submitted: true });
      if (balance !== null) balance = Math.max(0, balance - cost);
    } finally {
      fs.rmSync(decisionFile, { force: true });
      publish(request, { balance });
    }
  }
  const end = Date.now() + request.timeout * 1000;
  const expected = Math.round(request.prior + request.duration);
  while ((await duration()) < expected && Date.now() < end) await sleep(1600);
  if ((await duration()) !== expected) throw new Error('A extensão não apareceu com a duração esperada. O pedido ficou registrado para recuperação.');
  const temporary = request.output + '.partial';
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await page.getByRole('button', { name: /^(Baixar mídia|Download media)$/i }).click({ timeout: 8000 });
      const originalSize = page.getByRole('menuitem', { name: /Tamanho original|Original size/i });
      await originalSize.waitFor({ timeout: 8000 });
      const [download] = await Promise.all([page.waitForEvent('download', { timeout: 45000 }), originalSize.click()]);
      await download.saveAs(temporary);
      if (!fs.statSync(temporary).size) throw new Error('Download vazio.');
      fs.renameSync(temporary, request.output);
      assets[request.asset] = { editor: page.url() };
      saveReceipt(assetFile, assets);
      return;
    } catch (error) {
      fs.rmSync(temporary, { force: true });
      if (attempt === 3) throw new Error('A extensão ficou no Flow. Tente novamente para recuperar somente o download. ' + error.message);
      await page.goto(editUrl, { waitUntil: 'domcontentloaded' });
      await sleep(2200 * attempt);
    }
  }
}

async function generate(request) {
  const page = await open(true);
  const mapping = path.join(path.dirname(request.status), 'flow-project-url.txt');
  const saved = fs.existsSync(mapping) ? fs.readFileSync(mapping, 'utf8').trim() : '';
  if (projectUrl.test(saved)) projectUrls.set(request.project, saved);
  const destination = projectUrls.get(request.project) || home;
  if (page.url() !== destination) await page.goto(destination, { waitUntil: 'domcontentloaded' });
  const create = page.getByRole('button', { name: /^(Novo projeto|New project)$/i });
  if (!projectUrl.test(page.url())) {
    await create.waitFor({ timeout: 15000 }).catch(() => {
      throw new Error('Abra o Flow no perfil do Studio e confirme que o login está ativo.');
    });
    await create.click();
    await page.waitForURL(projectUrl, { timeout: 30000 });
    projectUrls.set(request.project, page.url());
    fs.writeFileSync(mapping, page.url());
  }
  await editor(page).waitFor({ timeout: 30000 });
  let balance = await readBalance(page);
  publish(request, { balance });
  const project = projectUrls.get(request.project);
  const receiptFile = request.output + '.flow.json';
  const fingerprint = createHash('sha256').update(JSON.stringify([
    request.prompt, request.duration, request.aspect, request.resolution, request.source, request.references,
  ])).digest('hex');
  const rawReceipt = readReceipt(receiptFile);
  if (rawReceipt && !rawReceipt.submitted && !rawReceipt.key) {
    fs.rmSync(receiptFile, { force: true });
  }
  const receipt = rawReceipt && (rawReceipt.submitted || rawReceipt.key) ? rawReceipt : null;
  if (receipt && receipt.fingerprint !== fingerprint) {
    throw new Error('Há uma geração deste clipe no Flow com outras configurações. Recupere o clipe antes de reenviar.');
  }
  if (!receipt && !request.source && request.references.length) await attachFiles(page, request.references);
  const tiles = page.locator('flow-grid-tile-container').filter({
    has: page.getByRole('img', { name: /Miniatura do vídeo|video thumbnail/i }),
  });
  const tileKeys = () => tiles.evaluateAll(nodes => nodes.map(node => {
    const image = node.querySelector('img');
    return image?.getAttribute('src') ? image.src.split('?')[0] : null;
  }));
  const assetFile = path.join(path.dirname(request.status), 'flow-assets.json');
  const assets = readReceipt(assetFile) || {};
  if (request.source) {
    await extendNative(page, request, receipt, receiptFile, fingerprint, assets, assetFile, tiles, tileKeys, balance);
    return;
  }
  const previousTiles = new Set(receipt?.baseline || (await tileKeys()).filter(Boolean));
  const finished = async key => {
    saveReceipt(receiptFile, { fingerprint, baseline: [...previousTiles], key });
    await saveClip(page, project, tiles, tileKeys, key, request.output);
    assets[request.asset] = key;
    saveReceipt(assetFile, assets);
    try { await page.goto(project, { waitUntil: 'domcontentloaded' }); } catch {}
    publish(request, { balance: await readBalance(page) ?? balance });
  };
  if (receipt?.key) {
    await finished(receipt.key);
    return;
  }
  if (!receipt && await page.getByText(quotePattern).count()) {
    throw new Error('O projeto do Flow já tem outra geração aguardando aprovação.');
  }

  if (!receipt) {
    const instructions = [
      'Gere um novo vídeo com uma única saída.',
      'Duração: ' + request.duration + ' segundos. Proporção: ' + request.aspect + '. Resolução: ' + request.resolution + '.',
      request.prompt,
    ].join('\n');
    const box = editor(page);
    await box.click({ timeout: 10000 });
    await box.fill(instructions);
    await clickSendWhenEnabled(page);
    saveReceipt(receiptFile, { fingerprint, baseline: [...previousTiles], submitted: true });
  }
  const deadline = Date.now() + Math.max(180, request.timeout) * 1000;
  while (Date.now() < deadline) {
    if (!projectUrl.test(page.url())) throw new Error('A página do projeto Flow foi fechada ou mudou.');
    const quote = page.getByText(quotePattern);
    if (await quote.count() === 1 && await quote.isVisible()) {
      balance = await authorize(page, request, quote, balance);
      publish(request, { balance });
    }
    const keys = await tileKeys();
    const found = keys.map((key, index) => ({ key, index }))
      .filter(({ key }) => key && !previousTiles.has(key));
    if (found.length > 1) throw new Error('O Flow retornou mais de um vídeo novo. Confira o projeto no Chrome.');
    if (found.length === 1) {
      await finished(found[0].key);
      return;
    }
    if (await page.getByText(/^(Falha na geração|Generation failed|Créditos insuficientes|Not enough credits)/i).count()) {
      throw new Error('O Flow informou falha na geração. Confira o projeto no Chrome.');
    }
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw new Error('O Flow não entregou o vídeo no tempo previsto. Confira a aprovação de créditos e o resultado no Chrome.');
}

const input = readline.createInterface({ input: process.stdin });
input.on('line', async line => {
  try {
    const request = JSON.parse(line);
    if (request.command === 'login') {
      const browser = spawn(executablePath, [`--user-data-dir=${profile}`, '--new-window', 'https://labs.google/fx/tools/flow'], { detached: true, stdio: 'ignore', windowsHide: false });
      browser.unref();
      console.log(JSON.stringify({ id: request.id, ok: true, message: 'Chrome aberto para login manual.' }));
    }
    else if (request.command === 'open') { await open(); console.log(JSON.stringify({ id: request.id, ok: true })); }
    else if (request.command === 'generate') { await generate(request); console.log(JSON.stringify({ id: request.id, ok: true })); }
    else if (request.command === 'status') console.log(JSON.stringify({ id: request.id, ok: true, open: Boolean(context) }));
    else if (request.command === 'shutdown') { if (context) await context.close(); process.exit(0); }
    else console.log(JSON.stringify({ id: request.id, ok: false, error: 'Comando desconhecido.' }));
  } catch (error) { console.log(JSON.stringify({ ok: false, error: error.message })); }
});
input.on('close', async () => { if (context) await context.close(); process.exit(0); });
