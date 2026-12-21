import { expect, test, type Locator } from '@playwright/test';
import fs from 'node:fs';
import { createServer as createProvider } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

test('« Compte-rendu du jour #14 » retrouve le WebM de secours déjà transcrit, malgré un appel suivant', async ({ page }) => {
  const { execFileSync } = await import('node:child_process');
  const { createHash } = await import('node:crypto');
  const { createServer } = await import('../../server/dist/app.js');
  const { loadConfig } = await import('../../server/dist/config.js');
  const { DB } = await import('../../server/dist/db.js');
  const { hashPassword } = await import('../../server/dist/auth.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-copy-'));
  const uploads = path.join(root, 'uploads');
  fs.mkdirSync(uploads);
  const db = new DB(root);
  const password = 'password1234';
  const user = db.createUser('Anne', hashPassword(password));
  const owner = db.createUser('Paul', hashPassword(password));
  const other = db.createUser('Martin', hashPassword(password));
  for (let i = 1; i < 14; i++) db.endCall(db.startCall(user.id, 'Autre appel').id);
  const meeting = db.agenda.create(user.id, { title: 'Revue du prototype', agenda: 'Prochaine étape', startsAt: Date.now(),
    durationMinutes: 45, timeZone: 'Europe/Paris', participantIds: [owner.id] });
  db.agenda.removeAttendee(meeting.id, other.id);
  const call = db.startCall(user.id, 'Revue', meeting.id);
  db.insertRecording({ id: 'prise', callId: call.id, userId: owner.id, fileId: null });
  for (const idx of [0, 1]) {
    const part = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + (330 + idx * 220)
      + ':duration=1', '-c:a', 'libopus', '-f', 'webm', 'pipe:1']);
    const name = 'piece-' + idx + '.media';
    fs.writeFileSync(path.join(uploads, name), part);
    db.recordingSegments.add({ idx, recording_id: 'prise', path: name, mime: 'audio/webm; codecs=opus',
      size: part.length, hash: createHash('sha256').update(part).digest('hex') });
  }
  db.endCall(call.id);
  db.endCall(db.startCall(owner.id, 'Appel sans enregistrement').id);
  db.close();
  fs.writeFileSync(path.join(uploads, 'liste.txt'), "file 'piece-0.media'\nfile 'piece-1.media'\n");
  const buffer = execFileSync('ffmpeg', ['-v', 'error', '-f', 'concat', '-safe', '1', '-i', 'liste.txt',
    '-map', '0:a:0', '-vn', '-map_metadata', '-1', '-c:a', 'copy', '-f', 'webm', 'pipe:1'], { cwd: uploads });
  let stt = 0;
  const prompts: string[] = [];
  const provider = createProvider(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('content-type', 'application/json');
    if (req.url?.includes('transcriptions')) {
      stt++;
      res.end(JSON.stringify({ text: 'Les participants confirment la livraison du prototype et valident le calendrier. '
        + 'Dernière décision de la réunion, ouvrir un compte de test.', duration: 2 }));
    } else {
      prompts.push(JSON.parse(body).messages[0].content);
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '# Décisions\n\nCompte de test validé.' } }] }));
    }
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  const url = 'http://127.0.0.1:' + (provider.address() as AddressInfo).port;
  const ctx = createServer(loadConfig({ JWT_SECRET: 'mock-e2e-recovered', FILE_STORAGE_MIN_FREE_MB: '0',
    LLM_BASE_URL: url, LLM_MODEL: 'mock', STT_BASE_URL: url }), root, () => ({
    health: async () => ({ status: 'ok', agent: 'linguard', version: 'test', api: 'v1' }),
    analyze: async (texts: string[]) => ({ texts: texts.map(() => []), model_errors: [] }),
  }));
  try {
    await new Promise<void>((done) => ctx.server.listen(0, '127.0.0.1', done));
    const base = 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port;
    const login = async (name: string) => (await page.request.post(base + '/api/auth/login', { data: { name, password } })).json();
    const { token } = await login('Anne');
    const headers = { Authorization: 'Bearer ' + token };
    const denied = { Authorization: 'Bearer ' + (await login('Martin')).token };
    const upload = await page.request.post(base + '/api/files', {
      headers, multipart: { post: 'false', file: { name: 'appel-14.webm', mimeType: 'audio/webm', buffer } },
    });
    expect(upload.status()).toBe(201);
    const { file } = await upload.json();
    const audio = ctx.db.getFileById(file.id)!;
    await expect.poll(() => ctx.db.transcriptFor(audio)?.document_status).toBe('ready');
    const text = ctx.db.transcriptFor(audio)!;
    expect(text.call_id).toBeNull();
    expect(stt).toBe(1);
    expect(ctx.db.callFiles(14)).toEqual([]);
    await page.addInitScript((value) => localStorage.setItem('chat.token', value), token);
    await page.goto(base);
    await expect(page.getByRole('status').getByText('Connecté', { exact: true })).toBeVisible();
    await page.getByRole('textbox', { name: 'Écrire un message' }).fill('@assistant Compte-rendu du jour #14');
    await page.getByRole('button', { name: 'Envoyer', exact: true }).click();
    await expect(page.getByRole('log').getByText('Compte de test validé.', { exact: true })).toBeVisible({ timeout: 10000 });
    expect(stt).toBe(1);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('ouvrir un compte de test');
    expect(prompts[0]).toContain('Revue du prototype');
    expect(ctx.db.callFiles(14).map(f => f.id)).toEqual([text.id, audio.id]);
    expect(ctx.db.getRecording('prise')?.file_id).toBeNull();
    const history = async (auth: typeof headers) => (await (await page.request.get(base + '/api/messages', { headers: auth })).json()).messages;
    const [report] = (await history(headers)).at(-1).files;
    expect(report).toMatchObject({ callId: 14, sourceFileId: text.id, artifact: 'report' });
    expect((await history(denied)).at(-1).files).toEqual([]);
    for (const id of [audio.id, text.id, report.id]) {
      expect((await page.request.get(base + '/api/files/' + id + '/download', { headers: denied })).status()).toBe(403);
    }
  } finally {
    await ctx.close(); provider.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});

test('sans les segments, choisir le TXT dans les documents prépare une demande sans envoi automatique', async ({ page }) => {
  const { createServer } = await import('../../server/dist/app.js');
  const { loadConfig } = await import('../../server/dist/config.js');
  const { DB } = await import('../../server/dist/db.js');
  const { hashPassword } = await import('../../server/dist/auth.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-choose-text-'));
  const db = new DB(root);
  const password = 'password1234';
  const user = db.createUser('Anne', hashPassword(password));
  db.endCall(db.startCall(user.id, 'Revue').id);
  const text = 'Dernière décision de la réunion. Nous avons décidé de tester la modification sur un poste avant le déploiement.';
  fs.mkdirSync(path.join(root, 'uploads'));
  fs.writeFileSync(path.join(root, 'uploads', 'texte.txt'), text);
  const doc = db.insertFile(db.getBot().id, null, 'Transcription sans lien.txt', 'text/plain', Buffer.byteLength(text),
    'texte.txt', null, null, 'transcript');
  db.close();
  const prompts: string[] = [];
  const provider = createProvider(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    prompts.push(JSON.parse(body).messages[0].content);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'Un seul poste pour le premier test.' } }] }));
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  const ctx = createServer(loadConfig({ JWT_SECRET: 'mock-e2e-choose-text', FILE_STORAGE_MIN_FREE_MB: '0',
    LLM_BASE_URL: 'http://127.0.0.1:' + (provider.address() as AddressInfo).port, LLM_MODEL: 'mock' }), root, () => ({
    health: async () => ({ status: 'ok', agent: 'linguard', version: 'test', api: 'v1' }),
    analyze: async (texts: string[]) => ({ texts: texts.map(() => []), model_errors: [] }),
  }));
  try {
    await new Promise<void>((done) => ctx.server.listen(0, '127.0.0.1', done));
    const base = 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port;
    const login = await page.request.post(base + '/api/auth/login', { data: { name: 'Anne', password } });
    const { token } = await login.json();
    await page.addInitScript((value) => localStorage.setItem('chat.token', value), token);
    await page.goto(base);
    await expect(page.getByRole('status').getByText('Connecté', { exact: true })).toBeVisible();
    const editor = page.getByRole('textbox', { name: 'Écrire un message' });
    const send = page.getByRole('button', { name: 'Envoyer', exact: true });
    await editor.fill('@assistant CR appel #1');
    await send.click();
    await expect(page.getByRole('log').getByText(/Demander le CR dans le chat/)).toBeVisible();
    await page.getByRole('button', { name: 'Espace documentaire', exact: true }).click();
    await page.getByRole('button', { name: 'Actions du fichier Transcription sans lien.txt' }).click();
    await page.getByRole('menuitem', { name: 'Demander le CR dans le chat' }).click();
    await expect(editor).toHaveValue('@assistant Compte rendu');
    await expect(page.getByText(/visibles par le salon après envoi/)).toBeVisible();
    expect(prompts).toEqual([]);
    await send.click();
    await expect(page.getByRole('log').getByText('Un seul poste pour le premier test.', { exact: true })).toBeVisible();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(text);
    expect(ctx.db.getFileById(doc.id)?.call_id).toBeNull();
    const history = await (await page.request.get(base + '/api/messages', { headers: { Authorization: 'Bearer ' + token } })).json();
    expect(history.messages.at(-2).files[0].id).toBe(doc.id);
    expect(history.messages.at(-1).files[0].sourceFileId).toBe(doc.id);
  } finally {
    await ctx.close(); provider.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});

test('le chat permet de reprendre la transcription et de lire le compte rendu jusqu’à la dernière ligne', async ({ page }) => {
  const { createServer } = await import('../../server/dist/app.js');
  const { loadConfig } = await import('../../server/dist/config.js');
  const { DB } = await import('../../server/dist/db.js');
  const { hashPassword } = await import('../../server/dist/auth.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-report-'));
  const password = 'password1234';
  const db = new DB(root);
  const user = db.createUser('Anne', hashPassword(password));
  const call = db.startCall(user.id, 'Point de suivi');
  const msg = db.insertMessage(user.id, 'Enregistrement du point de suivi');
  fs.mkdirSync(path.join(root, 'uploads'), { recursive: true });
  fs.writeFileSync(path.join(root, 'uploads', 'audio.webm'), 'audio test');
  db.insertFile(user.id, msg.id, 'audio.webm', 'video/webm', 10, 'audio.webm', call.id, null, 'recording');
  db.endCall(call.id);
  db.close();
  let stt = 0, llm = 0;
  const provider = createProvider(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('content-type', 'application/json');
    if (req.url?.includes('transcriptions')) {
      stt++;
      if (stt === 1) { res.statusCode = 503; res.end('indisponible'); return; }
      res.end(JSON.stringify({ text: 'Anne présente les résultats de la semaine. La date de lancement est confirmée. Dernière décision de la réunion.'
        + (stt > 2 ? ' Le pipeline est prêt.' : ''), duration: 123 }));
    } else {
      llm++;
      const more = JSON.parse(body).messages.length === 1;
      res.end(JSON.stringify({ choices: [{ finish_reason: more ? 'length' : 'stop',
        message: { content: more ? '# Décision\nLa prochaine li' : 'vraison est validée.\n\nDernière ligne du rapport.' } }] }));
    }
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  const url = 'http://127.0.0.1:' + (provider.address() as AddressInfo).port;
  const ctx = createServer(loadConfig({ JWT_SECRET: 'mock-e2e-report-token', FILE_STORAGE_MIN_FREE_MB: '0',
    LLM_BASE_URL: url, LLM_MODEL: 'mock', STT_BASE_URL: url }), root, () => ({
    health: async () => ({ status: 'ok', agent: 'linguard', version: 'test', api: 'v1' }),
    analyze: async (texts: string[]) => ({ texts: texts.map(() => []), model_errors: [] }),
  }));
  try {
    await new Promise<void>((done) => ctx.server.listen(0, '127.0.0.1', done));
    const base = 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port;
    const login = await page.request.post(base + '/api/auth/login', { data: { name: 'Anne', password } });
    const { token } = await login.json();
    await page.addInitScript((value) => localStorage.setItem('chat.token', value), token);
    await page.goto(base);
    const transcribe = page.getByRole('button', { name: 'Transcrire', exact: true });
    await transcribe.click();
    await expect(page.getByText(/Échec de transcription.*503/)).toBeVisible();
    await transcribe.click();
    const transcript = page.getByRole('dialog', { name: 'Transcription' });
    await expect(transcript.getByText(/Dernière décision de la réunion/)).toBeVisible();
    await transcript.getByRole('button', { name: 'Fermer' }).click();
    await page.getByRole('button', { name: 'Générer le compte rendu' }).click();
    const reader = page.getByRole('dialog', { name: 'Compte rendu' });
    await expect(reader.getByText('La prochaine livraison est validée.')).toBeVisible();
    await expect(reader.getByText('Dernière ligne du rapport.')).toBeVisible();
    expect(stt).toBe(2);
    expect(llm).toBe(2);
    await reader.getByRole('button', { name: 'Fermer' }).click();
    await transcribe.click();
    await expect(transcript.getByText(/Transcription existante ouverte/)).toBeVisible();
    await transcript.getByRole('button', { name: 'Fermer' }).click();
    expect(stt).toBe(2);
    await page.getByRole('button', { name: 'Espace documentaire', exact: true }).click();
    await page.getByRole('button', { name: 'Actions du fichier audio.webm', exact: true }).click();
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('menuitem', { name: 'Retranscrire depuis l’audio' }).click();
    await expect(transcript.getByText(/Nouvelle transcription.*2 min 03 s/)).toBeVisible();
    await transcript.getByRole('textbox', { name: 'Rechercher dans la transcription' }).fill('PIPELINE');
    await expect(transcript.locator('mark')).toHaveText('pipeline');
    await transcript.getByRole('button', { name: 'Fin du texte' }).click();
    await transcript.getByRole('button', { name: 'Fermer' }).click();
    expect(stt).toBe(3);
    await expect(page.getByText('Format non pris en charge')).toHaveCount(0);
  } finally {
    await ctx.close(); provider.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});

test('la progression suit les secondes traitées, même après un rechargement du salon', async ({ page }) => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  test.skip(spawnSync('ffmpeg', ['-version']).status !== 0, 'ffmpeg requis pour produire la piste de test');
  const { createServer } = await import('../../server/dist/app.js');
  const { loadConfig } = await import('../../server/dist/config.js');
  const { DB } = await import('../../server/dist/db.js');
  const { hashPassword } = await import('../../server/dist/auth.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-progress-'));
  const password = 'password1234';
  const db = new DB(root);
  const user = db.createUser('Anne', hashPassword(password));
  const msg = db.insertMessage(user.id, 'Enregistrement du point de suivi');
  fs.mkdirSync(path.join(root, 'uploads'), { recursive: true });
  const input = path.join(root, 'uploads', 'audio.webm');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=250', '-t', '90', '-c:a', 'libopus', input]);
  db.insertFile(user.id, msg.id, 'audio.webm', 'video/webm', fs.statSync(input).size, 'audio.webm');
  db.close();
  let requests = 0;
  let finish!: () => void;
  const gate = new Promise<void>((done) => { finish = done; });
  const provider = createProvider(async (req, res) => {
    for await (const _chunk of req) { /* lire tout le fichier */ }
    if (++requests === 2) await gate;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ text: 'Partie ' + requests }));
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  const ctx = createServer(loadConfig({ JWT_SECRET: 'mock-e2e-progress', STT_CHUNK_MINUTES: '1', FILE_STORAGE_MIN_FREE_MB: '0',
    STT_BASE_URL: 'http://127.0.0.1:' + (provider.address() as AddressInfo).port }), root);
  try {
    await new Promise<void>((done) => ctx.server.listen(0, '127.0.0.1', done));
    const base = 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port;
    const login = await page.request.post(base + '/api/auth/login', { data: { name: 'Anne', password } });
    const { token } = await login.json();
    await page.addInitScript((value) => localStorage.setItem('chat.token', value), token);
    await page.goto(base);
    await page.getByRole('button', { name: 'Transcrire', exact: true }).click();
    const progress = page.getByRole('progressbar', { name: 'Transcription audio' });
    await expect(progress).toHaveAttribute('aria-valuenow', '66', { timeout: 15000 });
    await expect(progress).toHaveAttribute('aria-valuetext', /1\/2.*1 min 00 s.*1 min 30 s/);
    await page.reload();
    await expect(progress).toHaveAttribute('aria-valuenow', '66');
    await page.getByRole('button', { name: 'Espace documentaire', exact: true }).click();
    const inDrawer = page.getByRole('progressbar', { name: 'Transcription de audio.webm' });
    await expect(inDrawer).toHaveAttribute('aria-valuenow', '66');
    await page.getByRole('button', { name: 'Fermer l’espace documentaire' }).click();
    await page.getByRole('button', { name: 'Espace documentaire', exact: true }).click();
    await expect(inDrawer).toHaveAttribute('aria-valuenow', '66');
    await inDrawer.locator('..').screenshot({ path: test.info().outputPath('progression.png') });
    finish();
    await expect(inDrawer).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Détails de Transcription/ })).toBeVisible();
    expect(requests).toBe(2);
  } finally {
    finish();
    await ctx.close(); provider.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});

test('un CR daté dans le salon réutilise la bonne STT et reste lisible par les seuls invités', async ({ page, browser }) => {
  const shares: ShareData[] = [];
  await page.exposeFunction('captureShare', (data: ShareData) => { shares.push(data); });
  await page.addInitScript(() => {
    let value = '';
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (text: string) => { value = text; }, readText: async () => value,
    } });
    Object.defineProperty(navigator, 'canShare', { value: () => true });
    Object.defineProperty(navigator, 'share', { value: (data: ShareData) =>
      (window as unknown as { captureShare(data: ShareData): Promise<void> }).captureShare(data) });
  });
  const { DatabaseSync } = await import('node:sqlite');
  const { createServer } = await import('../../server/dist/app.js');
  const { loadConfig } = await import('../../server/dist/config.js');
  const { DB } = await import('../../server/dist/db.js');
  const { hashPassword } = await import('../../server/dist/auth.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-dated-report-'));
  const password = 'password1234';
  const db = new DB(root);
  const user = db.createUser('Anne', hashPassword(password));
  const other = db.createUser('Martin', hashPassword(password));
  const started = Date.parse('2026-12-16T13:05:00Z');
  const meeting = db.agenda.create(user.id, { title: 'Revue du projet', agenda: 'Décisions', startsAt: started,
    durationMinutes: 45, timeZone: 'Europe/Paris', participantIds: [] });
  db.agenda.removeAttendee(meeting.id, other.id);
  const call = db.startCall(user.id, 'Revue du projet', meeting.id);
  const audio = db.insertFile(user.id, null, 'appel.webm', 'audio/webm', 10, 'appel.webm', call.id, null, 'recording');
  fs.mkdirSync(path.join(root, 'uploads'), { recursive: true });
  function transcript(callId: number, version: string, recording?: number) {
    const text = 'Point de suivi de cette semaine. La date de lancement sera fixée à la fin de la réunion. Dernière décision de la réunion. ' + version;
    const filename = version + '.txt';
    fs.writeFileSync(path.join(root, 'uploads', filename), text);
    return db.insertFile(db.getBot().id, null, filename, 'text/plain', Buffer.byteLength(text), filename, callId, null, 'transcript', recording);
  }
  transcript(call.id, 'version-obsolete', audio.id);
  db.endCall(call.id);
  const later = db.startCall(user.id, 'Autre appel');
  transcript(later.id, 'autre-reunion');
  db.endCall(later.id);
  const latest = transcript(call.id, 'pipeline-valide', audio.id);
  db.insertRecording({ id: 'take-1', callId: call.id, userId: user.id, fileId: audio.id });
  db.sttUsage.observe('take-1', user.id, 0.0032, () => {})(320044)({ durationSeconds: 10 });
  const footer = db.sttUsage.report('take-1');
  // Une prise plus récente ne doit pas changer le coût du TXT sélectionné.
  db.insertRecording({ id: 'take-2', callId: call.id, userId: user.id, fileId: null });
  db.sttUsage.observe('take-2', user.id, 0.0032, () => {})(3200044)({ durationSeconds: 100 });
  db.close();
  const sql = new DatabaseSync(path.join(root, 'chat.db'));
  const update = sql.prepare('UPDATE calls SET started_at = ?, ended_at = ? WHERE id = ?');
  update.run(started, started + 2_700_000, call.id);
  update.run(started + 86_400_000, started + 87_000_000, later.id);
  sql.prepare('UPDATE files SET created_at = ? WHERE id = ?').run(started + 90_000_000, latest.id);
  sql.close();
  let stt = 0;
  const prompts: string[] = [];
  // Certains modèles enveloppent le Markdown complet dans un bloc de code.
  const report = [
    '```markdown', '# Revue du projet', '**Décisions**', '- Accepter la livraison',
    '| Action | Responsable |\n| --- | --- |\n| Tester | Anne |',
    'Note validée. '.repeat(350), 'La livraison du pipeline est validée.', '```',
  ].join('\n\n');
  const provider = createProvider(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('content-type', 'application/json');
    if (req.url?.includes('transcriptions')) { stt++; res.statusCode = 500; res.end('{}'); return; }
    prompts.push(JSON.parse(body).messages[0].content);
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: report } }] }));
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  const url = 'http://127.0.0.1:' + (provider.address() as AddressInfo).port;
  const ctx = createServer(loadConfig({ JWT_SECRET: 'mock-e2e-report-token', ADMIN_NAMES: 'Anne', FILE_STORAGE_MIN_FREE_MB: '0',
    LLM_BASE_URL: url, LLM_MODEL: 'mock', STT_BASE_URL: url, AGENDA_TIME_ZONE: 'Europe/Paris' }), root, () => ({
    health: async () => ({ status: 'ok', agent: 'linguard', version: 'test', api: 'v1' }),
    analyze: async (texts: string[]) => ({ texts: texts.map(() => []), model_errors: [] }),
  }));
  const observer = await browser.newPage();
  try {
    await new Promise<void>((done) => ctx.server.listen(0, '127.0.0.1', done));
    const base = 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port;
    async function enter(tab: typeof page, name: string) {
      const login = await tab.request.post(base + '/api/auth/login', { data: { name, password } });
      const { token } = await login.json();
      await tab.addInitScript((value) => localStorage.setItem('chat.token', value), token);
      await tab.goto(base);
      await expect(tab.getByRole('status').getByText('Connecté', { exact: true })).toBeVisible();
      return { Authorization: 'Bearer ' + token };
    }
    const auth = await enter(page, 'Anne');
    const headers = await enter(observer, 'Martin');
    const editor = page.getByRole('textbox', { name: 'Écrire un message' });
    await editor.fill("**@assistant** Fais le compte-rendu du call d'hier 16/12/2026, rien d'autre");
    await page.getByRole('button', { name: 'Envoyer', exact: true }).click();
    const lastLine = 'La livraison du pipeline est validée.';
    const checkReport = async (container: Locator) => {
      await expect(container.getByRole('heading', { name: 'Revue du projet', level: 1 })).toBeVisible();
      await expect(container.locator('strong').getByText('Décisions', { exact: true })).toBeVisible();
      await expect(container.getByRole('listitem').filter({ hasText: 'Accepter la livraison' })).toBeVisible();
      await expect(container.getByRole('cell', { name: 'Tester' })).toBeVisible();
      await expect(container.getByText(lastLine, { exact: true })).toBeVisible();
      await expect(container.getByText(/0,000533 USD/)).toBeVisible();
      await expect(container.locator('pre')).toHaveCount(0);
    };
    const chat = page.getByRole('log', { name: 'Messages', exact: true });
    await checkReport(chat);
    await expect(observer.getByRole('log').getByText('Document réservé aux participants de la réunion.')).toBeVisible();
    await expect(observer.getByText(lastLine)).toHaveCount(0);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('pipeline-valide');
    expect(prompts[0]).toContain('2026-12-16T14:05');
    expect(prompts[0]).not.toMatch(/version-obsolete|autre-reunion/);
    const history = await (await page.request.get(base + '/api/messages', { headers: auth })).json();
    const bot = history.messages.at(-1);
    expect(bot.content).toBe(report + footer);
    expect(prompts[0]).not.toContain('Coût STT');
    await expect(observer.getByText(/0,000533 USD/)).toHaveCount(0);
    expect(bot.files[0]).toMatchObject({ artifact: 'report', callId: call.id, sourceFileId: latest.id });
    await page.reload();
    await checkReport(chat);
    await chat.getByRole('article').filter({ hasText: lastLine }).getByRole('button', { name: 'Partager le message' }).click();
    const fromChat = page.getByRole('dialog', { name: 'Partager le message' });
    const chatText = await fromChat.getByRole('textbox', { name: 'Texte à partager' }).inputValue();
    await fromChat.getByRole('button', { name: 'Fermer' }).click();
    await chat.getByRole('button', { name: 'Lire le compte rendu', exact: true }).click();
    const reader = page.getByRole('dialog', { name: 'Compte rendu' });
    await checkReport(reader);
    await reader.getByRole('button', { name: 'Copier pour WhatsApp' }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(chatText);
    await reader.getByRole('button', { name: 'Partager le compte rendu' }).click();
    const preview = page.getByRole('dialog', { name: 'Partager le compte rendu' });
    const text = await preview.getByRole('textbox', { name: 'Texte à partager' }).inputValue();
    expect(text).toBe(chatText);
    expect(text).toContain('*Revue du projet*\n\n*Décisions*\n\n- Accepter la livraison');
    expect(text).toContain('*Action* : Tester\n*Responsable* : Anne');
    expect(text).toContain(lastLine);
    expect(text).toContain('0,000533 USD');
    expect(text).not.toMatch(/```|##|\*\*Décisions\*\*/);
    expect(text.length).toBeGreaterThan(4000);
    await expect(preview.getByRole('link', { name: 'Ouvrir WhatsApp Web' })).toHaveAttribute('href', 'https://web.whatsapp.com/');
    await expect(preview.getByRole('button', { name: 'WhatsApp', exact: true })).toHaveCount(0);
    await preview.getByRole('button', { name: 'Copier pour WhatsApp' }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
    await preview.getByRole('button', { name: 'Choisir une application' }).click();
    await expect.poll(() => shares).toEqual([{ text }]);
    await expect(preview).toHaveCount(0);
    await reader.getByRole('button', { name: 'Fermer' }).click();
    for (const route of ['/messages', '/messages/around/' + bot.id]) {
      const hidden = await observer.request.get(base + '/api' + route, { headers });
      expect(await hidden.text()).not.toContain(lastLine);
    }
    for (const id of [bot.files[0].id, latest.id]) {
      expect((await observer.request.get(base + '/api/files/' + id + '/download', { headers })).status()).toBe(403);
    }
    await observer.request.post(base + '/api/messages', { headers, data: { content: '@assistant CR du call du 16/12/2026' } });
    await expect(observer.getByRole('log').getByText(/Aucun appel accessible dans ce salon/)).toBeVisible();
    expect(prompts).toHaveLength(1);
    expect(stt).toBe(0);
  } finally {
    await observer.close(); await ctx.close(); provider.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});
