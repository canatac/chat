import PlaneActions from './PlaneActions';
import DownloadOutlinedIcon from '@mui/icons-material/DownloadOutlined';
import { Alert, Box, Button, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import { api, saveFile } from '../api';
import type { RecentRecording } from '../types';
import type { ChatSocket } from '../ws';

const date = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

export default function RecentRecordings({ socket, meetingId }: { socket: ChatSocket | null; meetingId?: number }) {
  const [recordings, setRecordings] = useState<RecentRecording[]>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState('');
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const refresh = () => setRevision((n) => n + 1);
    // Le navigateur d'un autre participant peut envoyer la fin après la clôture.
    const unsubscribe = socket?.onMessage((event) => { if (event.type === 'docsChanged') refresh(); });
    const timer = window.setTimeout(refresh, 4000);
    return () => { unsubscribe?.(); window.clearTimeout(timer); };
  }, [socket]);

  useEffect(() => {
    const request = new AbortController();
    void api.calls.recentRecordings(request.signal).then(({ recordings }) => {
      if (request.signal.aborted) return;
      setUnavailable(false);
      setRecordings(recordings);
    }).catch(() => {
      if (!request.signal.aborted) setUnavailable(true);
    });
    return () => request.abort();
  }, [revision]);

  async function download(row: RecentRecording, key: string) {
    setBusy(key);
    setError('');
    try {
      if (row.file) await saveFile(row.file);
      else if (row.copyId) await api.calls.downloadCopy(row.callId, row.copyId, row.segments);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Téléchargement impossible.');
    } finally { setBusy(undefined); }
  }

  const rows = recordings?.filter((row) => !meetingId || row.meetingId === meetingId);
  return (
    <Box component="section" aria-label="Enregistrements récents" sx={{ mt: 2, minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <Typography variant="subtitle2">Enregistrements récents</Typography>
        <Button size="small" onClick={() => { setError(''); setRevision((n) => n + 1); }}>Actualiser</Button>
      </Box>
      {error && <Alert severity="warning">{error}</Alert>}
      {unavailable && <Alert severity="warning">Impossible d’actualiser les enregistrements récents.</Alert>}
      {!unavailable && rows?.length === 0 && <Typography variant="body2" color="text.secondary">Aucun enregistrement récent disponible.</Typography>}
      {rows?.map((row) => {
        const key = row.callId + '-' + row.createdAt;
        const size = ((row.file?.size ?? row.bytes) / 1048576).toLocaleString('fr-FR', { maximumFractionDigits: 2 });
        return <Box key={key} sx={{ py: 1, borderTop: 1, borderColor: 'divider', overflowWrap: 'anywhere' }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>{row.title || 'Appel n°' + row.callId} · {date.format(row.createdAt)}</Typography>
          <Typography variant="body2" color="text.secondary">Enregistré par {row.owner} · {size} Mio</Typography>
          {row.file ? <Typography variant="body2">{row.file.name}</Typography> :
            <Typography variant="body2" color={row.state === 'assembling' ? 'text.secondary' : 'warning.dark'}>
              {row.state === 'missing' ? 'Le fichier est absent ou incomplet. Contactez l’administrateur.'
                : row.state === 'assembling' ? 'Assemblage en cours…'
                  : row.segments + (row.segments === 1 ? ' segment reçu. ' : ' segments reçus. ') + (row.copyId
                    ? 'La fin peut manquer. Réessayez l’envoi dans l’onglet d’origine si possible. La copie reste privée.'
                    : 'Fichier en attente. Demandez à ' + row.owner + ' de vérifier l’envoi dans son onglet d’appel.')}
            </Typography>}
          <PlaneActions callId={row.callId} />
          {(row.file || row.copyId) && <Button size="small" startIcon={<DownloadOutlinedIcon />}
            disabled={!!busy} onClick={() => void download(row, key)}>
            {busy === key ? 'Préparation…' : row.file ? 'Télécharger' : 'Récupérer une copie'}
          </Button>}
        </Box>;
      })}
    </Box>
  );
}
