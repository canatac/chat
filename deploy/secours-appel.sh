#!/usr/bin/env bash
# Depuis le répertoire Compose, avec le compte qui administre cette instance.
# Sans argument : diagnostic. Avec salon/appel : copie privée hors de la chatroom.
set -euo pipefail
umask 077

inspecter_appel() {
  docker compose exec -T chat node --no-warnings --input-type=module - "$@" <<'JS'
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';

const [room, call, take] = process.argv.slice(2);
const data = path.resolve(process.env.DATA_DIR || './data');
const time = (ms) => new Date(ms).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' });
const roomPath = (id) => id === '1' ? data : path.join(data, 'rooms', id);
const query = `SELECT c.id AS callId, c.started_at, c.ended_at, r.id, r.created_at, r.file_id,
  f.path, f.size, f.mime FROM calls c LEFT JOIN recordings r ON r.call_id=c.id
  LEFT JOIN files f ON f.id=r.file_id`;
const media = (dir, row) => {
  if (!row?.path || path.basename(row.path) !== row.path) return null;
  const file = path.join(dir, 'uploads', row.path);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size > 0 && stat.size === row.size ? file : null;
};
function read(id) {
  const dir = roomPath(id);
  const db = new DatabaseSync(path.join(dir, 'chat.db'), { readOnly: true });
  try {
    const rows = call
      ? db.prepare(query + ' WHERE c.id=? AND (? IS NULL OR r.created_at=?)').all(Number(call), take ? Number(take) : null, Number(take || 0))
      : db.prepare(query + ' WHERE c.started_at>=? ORDER BY c.id DESC, r.created_at').all(Date.now() - 48 * 3600000);
    const parts = db.prepare('SELECT idx,path,size,mime,hash,created_at FROM recording_segments WHERE recording_id=? ORDER BY idx');
    return rows.map(row => ({ ...row, file: media(dir, row), parts: row.id ? parts.all(row.id) : [] }));
  } finally { db.close(); }
}

async function recover() {
  if (!room) {
    if (!fs.existsSync(path.join(data, 'chat.db'))) throw Error('Base principale introuvable. Vérifier DATA_DIR dans le conteneur chat.');
    const rooms = path.join(data, 'rooms');
    const ids = ['1', ...(fs.existsSync(rooms) ? fs.readdirSync(rooms).filter(n => /^[1-9]\d*$/.test(n) && n !== '1') : [])];
    console.log('Appels des dernières 48 h (heure de Paris)');
    for (const id of ids) {
      if (!fs.existsSync(path.join(roomPath(id), 'chat.db'))) continue;
      for (const row of read(id)) {
        const { parts, file } = row;
        const available = file ? 0 : parts.filter(p => media(roomPath(id), p)).length;
        const state = file ? 'fichier disponible n°' + row.file_id : !row.id ? 'aucune prise déclarée'
          : (row.file_id ? 'fichier absent ou taille incorrecte, ' : '') + available + '/' + parts.length + ' segments présents';
        const bytes = file ? row.size : parts.reduce((n, p) => n + p.size, 0);
        const info = [time(row.created_at ?? row.started_at), 'salon ' + id, 'appel ' + row.callId,
          state, (bytes / 1048576).toFixed(2) + ' Mio', row.mime || parts[0]?.mime || ''];
        if (!file && parts.length) info.push('dernier dépôt ' + time(parts.at(-1).created_at));
        console.log(info.join(' · '));
        if (file || available === parts.length && available > 0) console.log('  Pour exporter : bash ~/secours-appel.sh ' + [id, row.callId, row.created_at].join(' '));
      }
    }
    return;
  }
  const rows = read(room);
  if (rows.length !== 1) throw Error('Prise introuvable ou plusieurs prises. Utiliser les trois numéros du diagnostic.');
  const row = rows[0];
  const parts = row.file ? [row] : row.parts;
  if (!parts.length) throw Error('Aucun audio disponible pour cette prise.');
  // Garder les diagnostics sur stderr, stdout transporte uniquement les octets WebM.
  console.error('Heure de Paris · début de l’appel ' + time(row.started_at) +
    ' · lancement de REC ' + time(row.created_at) +
    (row.parts.length ? ' · dernier dépôt ' + time(row.parts.at(-1).created_at) : '') +
    (row.ended_at ? ' · fin de l’appel ' + time(row.ended_at) : ' · appel encore ouvert'));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'secours-appel-'));
  try {
    const sources = [];
    for (const [i, part] of parts.entries()) {
      const file = media(roomPath(room), part);
      if (!file || (!row.file && part.idx !== i)) throw Error('Segment absent ou incomplet au rang ' + (i + 1));
      if (!row.file) {
        const hash = createHash('sha256');
        for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
        if (hash.digest('hex') !== part.hash) throw Error('Empreinte incorrecte au rang ' + (i + 1));
      }
      const name = 'piece-' + i + '.media';
      fs.symlinkSync(file, path.join(temp, name));
      sources.push("file '" + name + "'");
    }
    if (!row.file) console.error('Copie de ' + parts.length + ' segments vérifiés. La fin de la prise peut manquer.');
    const webm = parts.every(p => /^(audio|video)\/webm(;|$)/i.test(p.mime));
    if (webm && parts.length === 1) {
      await pipeline(fs.createReadStream(path.join(temp, 'piece-0.media')), process.stdout);
      return;
    }
    fs.writeFileSync(path.join(temp, 'liste.txt'), sources.join('\n') + '\n');
    // Un WAV en flux peut déclarer une taille inconnue. La copie WebM est toujours décodée strictement en sortie.
    const wav = parts.every(p => /^audio\/(x-)?wav(;|$)/i.test(p.mime));
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...(wav ? [] : ['-xerror']), '-threads', '1',
      '-format_whitelist', 'concat,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,ogg,wav,flac,aac',
      '-protocol_whitelist', 'file', '-f', 'concat', '-safe', '1', '-i', 'liste.txt',
      '-map', '0:a:0', '-vn', '-map_metadata', '-1', '-threads', '1',
      ...(webm ? ['-c:a', 'copy'] : ['-c:a', 'libopus', '-b:a', '64k']),
      '-f', 'webm', 'pipe:1'], { cwd: temp, stdio: ['ignore', 'inherit', 'inherit'], timeout: 900000 });
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}
recover().catch(error => { console.error(error.message); process.exitCode = 1; });
JS
}

if (( $# == 0 )); then
  inspecter_appel
  exit
fi
if (( $# != 2 && $# != 3 )); then echo 'Usage : bash secours-appel.sh [salon appel [prise]]' >&2; exit 2; fi
for id in "$@"; do [[ $id =~ ^[1-9][0-9]*$ ]] || { echo 'Numéro invalide.' >&2; exit 2; }; done

dossier=$(mktemp -d "$HOME/secours-salon-$1-appel-$2.XXXXXXXX")
fichier="$dossier/appel-$2.webm"
trap 'rm -f -- "$dossier/en-cours"' EXIT
inspecter_appel "$@" > "$dossier/en-cours"
test -s "$dossier/en-cours"
duree=$(docker compose exec -T chat ffmpeg -nostdin -v error -xerror -threads 1 -protocol_whitelist pipe \
  -f matroska -i pipe:0 -map 0:a:0 -vn -af 'asetpts=N/SR/TB' -progress pipe:1 -f null - < "$dossier/en-cours" \
  | sed -n 's/^out_time=//p' | tail -1)
[[ $duree =~ ^[0-9]+:[0-9]+:[0-9]+ ]] || { echo 'Aucune durée audio vérifiable.' >&2; exit 1; }
mv "$dossier/en-cours" "$fichier"
printf 'Copie privée vérifiée : %s\nDurée décodée : %s\n' "$fichier" "$duree"
