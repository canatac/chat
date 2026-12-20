import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

for (const transient of [true, false]) {
  test(transient ? 'une clôture perdue est réessayée quand un collègue termine l’appel'
    : 'après rechargement, seule la personne qui a lancé REC récupère les morceaux', async ({ browser, page }) => {
    const { createServer } = await import('../../server/dist/app.js');
    const { loadConfig } = await import('../../server/dist/config.js');
    const { DB } = await import('../../server/dist/db.js');
    const { hashPassword } = await import('../../server/dist/auth.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-rec-'));
    const db = new DB(dir);
    const password = 'test-secret-123';
    for (const name of ['Anne', 'Paul']) db.createUser(name, hashPassword(password));
    db.close();
    const ctx = createServer(loadConfig({ CALL_RECORDING_MODE: 'browser', JWT_SECRET: 'test-secret-recording', FILE_STORAGE_MIN_FREE_MB: '0' }), dir);
    const guest = await browser.newPage({ viewport: { width: 320, height: 760 } });
    try {
      await new Promise<void>((done) => ctx.server.listen(0, '127.0.0.1', done));
      const base = 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port;
      const login = async (name: string) => {
        const response = await page.request.post(base + '/api/auth/login', { data: { name, password } });
        return (await response.json()).token as string;
      };
      const token = await login('Anne');
      const other = await login('Paul');
      const audio = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
        '-c:a', 'libopus', '-f', 'webm', 'pipe:1']);
      // Fixture de capture identique pour les navigateurs de CI sans périphérique sonore.
      await page.addInitScript(({ token, bytes }) => {
        localStorage.setItem('chat.token', token);
        navigator.mediaDevices.getUserMedia = async () => new MediaStream();
        Object.defineProperty(window, 'MediaRecorder', { value: class {
          static isTypeSupported() { return true; }
          state = 'inactive';
          mimeType = 'audio/webm';
          onstart?: () => void;
          onstop?: () => void;
          ondataavailable?: (event: { data: Blob }) => void;
          start() { this.state = 'recording'; queueMicrotask(() => this.onstart?.()); }
          stop() {
            this.state = 'inactive';
            queueMicrotask(() => {
              this.ondataavailable?.({ data: new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))]) });
              this.onstop?.();
            });
          }
        } });
      }, { token, bytes: audio.toString('base64') });
      await guest.addInitScript((token) => localStorage.setItem('chat.token', token), other);
      let requests = 0;
      await page.route('**/recording/*/complete', (route) => {
        requests++;
        if (transient) return requests === 1 ? route.abort() : route.continue();
        return route.fulfill({ status: 422, json: { error: 'Interruption simulée.' } });
      });
      const open = async (tab: typeof page) => {
        await tab.goto(base);
        await tab.getByRole('button', { name: "Appel d'équipe", exact: true }).click();
      };
      await open(page);
      await page.getByRole('button', { name: "Démarrer l'appel" }).click();
      await page.getByRole('button', { name: /Enregistrer l'appel/ }).click();
      await expect(page.getByText('REC — Anne')).toBeVisible();
      const warns = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
      await expect.poll(warns).toBe(true);
      const headers = { Authorization: 'Bearer ' + other };
      const callId = ctx.db.lastCall()!.id;
      await guest.request.post(base + '/api/calls/join', { headers, data: { callId } });
      await guest.request.post(base + '/api/calls/end', { headers, data: { callId } });
      const list = (tab: typeof page) => tab.getByRole('region', { name: 'Enregistrements récents' });
      if (transient) {
        await expect(list(page).getByRole('button', { name: 'Télécharger' })).toBeVisible({ timeout: 10000 });
        expect(requests).toBe(2);
        expect(ctx.db.callFiles(callId)).toHaveLength(1);
        expect(await warns()).toBe(false);
      } else {
        await expect(page.getByRole('button', { name: /Réessayer l’envoi/ })).toBeVisible();
        expect(requests).toBe(1);
        await page.reload();
        await page.getByRole('button', { name: "Appel d'équipe", exact: true }).click();
        const download = page.waitForEvent('download');
        await list(page).getByRole('button', { name: 'Récupérer une copie' }).click();
        const copy = await download;
        expect(copy.suggestedFilename()).toMatch(/copie-.*\.webm$/);
        expect(fs.readFileSync(await copy.path())).toEqual(audio);
        expect(ctx.db.callFiles(callId)).toHaveLength(0);
      }
      await open(guest);
      await expect(list(guest).getByText(/Enregistré par Anne/)).toBeVisible();
      await expect(list(guest).getByRole('button', { name: 'Récupérer une copie' })).toHaveCount(0);
      if (transient) await expect(list(guest).getByRole('button', { name: 'Télécharger' })).toBeVisible();
      else await expect(list(guest).getByText(/Demandez à Anne/)).toBeVisible();
      expect(await guest.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    } finally { await guest.close(); await ctx.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
}
