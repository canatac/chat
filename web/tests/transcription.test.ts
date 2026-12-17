import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAudioFile, transcriptionNotice, transcriptionProgress, type TranscriptionStatus } from '../src/transcription.js';

test('progression pondérée par durée, borne avant publication et durée inconnue', () => {
  const active: TranscriptionStatus = { id: 'suivi', sourceId: 5, source: 'audio', state: 'running', phase: 'processing', completed: 0 };
  assert.equal(transcriptionProgress(active).percent, null);
  const six = { ...active, completed: 1, total: 6, durationSeconds: 600, totalSeconds: 3313 };
  assert.equal(transcriptionProgress(six).percent, 18);
  assert.match(transcriptionProgress(six).details, /1\/6.*10 min 00 s.*55 min 13 s/);
  assert.equal(transcriptionProgress({ ...active, completed: 2, durationSeconds: 1200 }).percent, null);
  assert.equal(transcriptionProgress({ ...six, completed: 6, durationSeconds: 3313 }).percent, 99);
  assert.equal(transcriptionProgress({ ...six, state: 'done' }).percent, 100);
  assert.equal(transcriptionProgress({ ...active, total: 4, completed: 3, source: 'segments' }).percent, 75);
  assert.match(transcriptionNotice({ ...six, state: 'done', gapSeconds: 127, otherRecordings: 1 }), /2 min 07 s avant.*autres enregistrements/);
  assert.match(transcriptionNotice({ ...active, state: 'done', source: 'existing' }), /Aucun nouvel envoi audio/);
});

test('WebM reconnu depuis le type Firefox, l’extension ou l’état du fichier', () => {
  const file = { id: 1, name: 'appel', mime: 'video/webm', createdAt: '', size: 12 };
  assert.ok(isAudioFile(file));
  assert.ok(isAudioFile({ ...file, mime: 'application/octet-stream', name: 'appel.WEBM' }));
  assert.ok(isAudioFile({ ...file, mime: '', analysis: { status: 'media', error: null } }));
  assert.equal(isAudioFile({ ...file, mime: 'text/plain', name: 'Transcription — appel.webm.txt' }), false);
});
