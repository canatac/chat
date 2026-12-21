import type { DatabaseSync } from 'node:sqlite';
import type { SttObserver } from '../llm/stt.js';

interface Counters {
  sent: number;
  bytes: number;
  completed: number;
  seconds: number;
  costUsd: number;
  missingRate: number;
  missingDuration: number;
}

const usd = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 6 });

function summarize(c: Counters, running: number) {
  const costUsd = !c.completed || c.missingRate || c.missingDuration ? null : c.costUsd;
  const costLabel = !c.completed ? (c.sent > 0 && !running ? 'Coût inconnu' : 'Estimation en attente')
    : c.missingRate ? 'Tarif non renseigné' : c.missingDuration ? 'Durée inconnue'
    : c.costUsd > 0 && c.costUsd < 0.000001 ? '< 0,000001 USD' : usd.format(c.costUsd) + ' USD';
  return { ...c, costUsd, costLabel, running, failed: c.sent - c.completed - running };
}

/** Une ligne par prise et micro, quelle que soit la durée de l’appel.
 * Le micro 0 désigne un envoi mixé. Aucun texte ni chemin audio ici. */
export class SttUsage {
  private readonly running = new Map<string, number>();

  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS recording_stt (
      recording_id TEXT NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
      microphone INTEGER NOT NULL,
      sent INTEGER NOT NULL DEFAULT 0,
      bytes INTEGER NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0,
      seconds REAL NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      missing_rate INTEGER NOT NULL DEFAULT 0,
      missing_duration INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (recording_id, microphone)
    )`);
  }

  observe(id: string, microphone: number, rate: number | undefined, changed: () => void): SttObserver {
    const key = id + '/' + microphone;
    return bytes => {
      this.db.prepare(`INSERT INTO recording_stt(recording_id,microphone,sent,bytes) VALUES (?,?,1,?)
        ON CONFLICT(recording_id,microphone) DO UPDATE SET sent=sent+1, bytes=bytes+excluded.bytes`).run(id, microphone, bytes);
      this.running.set(key, (this.running.get(key) ?? 0) + 1);
      changed();
      return result => {
        // Après un redémarrage, les POST interrompus restent des tentatives
        // sans succès confirmé. Un nouvel envoi est compté séparément.
        const remaining = this.running.get(key)! - 1;
        if (remaining) this.running.set(key, remaining);
        else this.running.delete(key);
        if (result) {
          const seconds = result.durationSeconds;
          this.db.prepare(`UPDATE recording_stt SET completed=completed+1, seconds=seconds+?,
            cost_usd=cost_usd+?, missing_rate=missing_rate+?, missing_duration=missing_duration+?
            WHERE recording_id=? AND microphone=?`)
            .run(seconds ?? 0, (seconds ?? 0) / 60 * (rate ?? 0), Number(rate === undefined), Number(seconds === null), id, microphone);
        }
        changed();
      };
    };
  }

  latest(callId: number) {
    const take = this.db.prepare('SELECT id FROM recordings WHERE call_id=? ORDER BY rowid DESC LIMIT 1')
      .get(callId) as { id: string } | undefined;
    return take && this.read(take.id);
  }

  read(recordingId: string) {
    const rows = this.db.prepare(`SELECT s.microphone, COALESCE(u.display_name,u.name) AS name,
      sent, bytes, completed, seconds, cost_usd AS costUsd, missing_rate AS missingRate, missing_duration AS missingDuration
      FROM recording_stt s LEFT JOIN users u ON u.id=s.microphone WHERE s.recording_id=? ORDER BY s.microphone`)
      .all(recordingId) as unknown as (Counters & { microphone: number; name: string | null })[];
    const sum: Counters = { sent: 0, bytes: 0, completed: 0, seconds: 0, costUsd: 0, missingRate: 0, missingDuration: 0 };
    let running = 0;
    const streams = rows.map(({ microphone, name, ...c }) => {
      const current = this.running.get(recordingId + '/' + microphone) ?? 0;
      running += current;
      for (const key of Object.keys(sum) as (keyof Counters)[]) sum[key] += c[key];
      return { microphone, name: microphone ? name ?? 'Micro' : 'Audio mixé', ...summarize(c, current) };
    });
    return { recordingId, streams, total: summarize(sum, running) };
  }

  report(recordingId: string): string {
    const { total: t } = this.read(recordingId);
    if (!t.sent) return ''; // Ne pas inventer de coût pour les prises historiques.
    const duration = t.missingDuration ? 'durée audio incomplète' : t.seconds.toLocaleString('fr-FR') + ' s d’audio cumulé';
    const excluded = t.failed + t.running;
    return '\n\n---\n\n### Transcription vocale (STT)\n\n**Coût STT estimé de la prise** · ' + (t.completed ? t.costLabel : 'Indisponible')
      + '\n\n' + t.completed + ' envoi' + (t.completed === 1 ? '' : 's') + ' transcrit' + (t.completed === 1 ? '' : 's')
      + ' · ' + duration + ' · hors génération du compte rendu.'
      + (excluded ? ' Tentatives sans succès confirmé exclues du calcul (' + excluded + ').' : '') + '\n';
  }
}
