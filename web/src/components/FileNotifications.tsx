import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import CancelRoundedIcon from '@mui/icons-material/CancelRounded';
import ScheduleRoundedIcon from '@mui/icons-material/ScheduleRounded';
import { Alert, Box, Button, LinearProgress, Snackbar, Typography } from '@mui/material';
import { useState } from 'react';
import { saveFile } from '../api';
import { chatColors } from '../theme';
import type { FileNotice, MeetingArtifact } from '../types';
import type { FileFeed } from '../useFileNotices';
import { TranscriptionProgress, useTranscriptions } from './TranscriptionProgress';

const time = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
const statusText = {
  added: ['Dépôt du fichier', 'Fichier ajouté', 'Échec du dépôt'],
  queued: ['Analyse en attente', 'Fichier analysé', 'Analyse interrompue'],
  analysis: ['Extraction du texte', 'Fichier analysé', 'Échec de l’analyse'],
  upload: ['Réception des derniers morceaux', 'Enregistrement reçu', 'Envoi de l’enregistrement interrompu'],
  assembly: ['Assemblage de l’enregistrement', 'Enregistrement disponible', 'Échec de l’assemblage'],
  transcription: ['Transcription en cours', 'Transcription terminée', 'Échec de la transcription'],
  summary: ['Rédaction du résumé', 'Résumé disponible', 'Échec du résumé'],
  report: ['Rédaction du compte rendu', 'Compte rendu disponible', 'Échec du compte rendu'],
};

function label(item: FileNotice) {
  return statusText[item.stage][item.state === 'running' ? 0 : item.state === 'done' ? 1 : 2];
}

function StatusIcon({ state }: Pick<FileNotice, 'state'>) {
  if (state === 'running') return <ScheduleRoundedIcon color="primary" fontSize="small" />;
  return state === 'done'
    ? <CheckCircleRoundedIcon color="success" titleAccess="Succès" fontSize="small" />
    : <CancelRoundedIcon color="error" titleAccess="Échec" fontSize="small" />;
}

export function FileToast({ feed, onOpen }: { feed: FileFeed; onOpen: () => void }) {
  const item = feed.toast;
  if (!item) return null;
  return <Snackbar key={item.id} open autoHideDuration={5500} onClose={feed.dismiss}
    anchorOrigin={{ vertical: 'top', horizontal: 'right' }} sx={{ mt: { xs: 7, sm: 8 } }}>
    <Alert severity={item.state === 'failed' ? 'error' : 'success'} icon={<StatusIcon state={item.state} />}
      role="status" sx={{ alignItems: 'center', maxWidth: '100%', overflowWrap: 'anywhere' }}
      action={<Button color="inherit" size="small" onClick={onOpen}>Voir</Button>}>
      <strong>{label(item)}</strong>
      <Typography variant="body2" sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{item.name}</Typography>
    </Alert>
  </Snackbar>;
}

export default function FileNotifications({ feed, onRead }: { feed: FileFeed; onRead: (file: MeetingArtifact) => void }) {
  const jobs = useTranscriptions();
  const [limit, setLimit] = useState(5);
  const [failed, setFailed] = useState<number>();
  const [saving, setSaving] = useState<number>();
  const rows = [...feed.items].sort((a, b) => Number(!!a.readAt) - Number(!!b.readAt));
  const open = async (item: FileNotice) => {
    setFailed(undefined);
    try {
      if (item.result) onRead(item.result);
      else if (item.fileId) {
        setSaving(item.id);
        await saveFile({ id: item.fileId, name: item.name });
      }
      if (!item.readAt) void feed.read([item.id]);
    } catch { setFailed(item.id); }
    finally { setSaving(undefined); }
  };

  if (!rows.length && !feed.error) return null;
  const count = Math.max(limit, rows.filter(item => item.state === 'running').length);
  return <Box component="section" aria-label="Suivi des fichiers">
    <Typography component="h3" variant="subtitle2" sx={{ px: 0.6, mb: 0.8, color: chatColors.muted }}>Fichiers</Typography>
    {feed.error && <Alert severity="warning" action={<Button onClick={feed.load}>Réessayer</Button>}>Suivi des fichiers indisponible.</Alert>}
    {rows.slice(0, count).map(item => {
      const running = item.state === 'running';
      const job = running && item.stage === 'transcription' && jobs.find(j => j.sourceId === item.fileId);
      const bad = item.state === 'failed';
      return <Box component="article" key={item.id} aria-label={item.name} sx={{ mb: 0.8, py: 1.1, px: 1.3, minWidth: 0,
        borderRadius: '10px', border: '1px solid ' + chatColors.border, bgcolor: item.readAt ? chatColors.surface : chatColors.accentSoft }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.7 }}>
          <StatusIcon state={item.state} />
          <Typography role="status" variant="body2" sx={{ fontWeight: 700, color: bad ? 'error.dark' : running ? chatColors.accent : 'success.dark' }}>
            {label(item)}
          </Typography>
          {!item.readAt && <Box sx={{ ml: 'auto', bgcolor: chatColors.accent, width: 7, height: 7, flexShrink: 0, borderRadius: '50%' }} />}
        </Box>
        <Typography variant="body2" sx={{ mt: 0.5, overflowWrap: 'anywhere', fontWeight: 600 }}>{item.name}</Typography>
        {job ? <TranscriptionProgress job={job} /> : running && <LinearProgress aria-label={label(item)} sx={{ my: 1.1, borderRadius: 2, height: 5 }} />}
        {bad && <Typography variant="body2" sx={{ my: 0.5 }}>
          {!item.fileId ? 'Ouvrez le panneau d’appel pour vérifier les morceaux reçus.'
            : item.stage === 'transcription' ? 'Vérifiez l’audio et relancez la transcription depuis les documents.'
              : 'Vérifiez le fichier dans l’espace documentaire avant de relancer le traitement.'}
        </Typography>}
        {failed === item.id && <Alert severity="error">Téléchargement impossible.</Alert>}
        <Typography component="time" dateTime={new Date(item.updatedAt).toISOString()} variant="caption" color="text.secondary">
          {time.format(item.updatedAt)}
        </Typography>
        {!running && <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mx: -0.75, '& button': { minHeight: 36, textTransform: 'none', color: chatColors.accent } }}>
          {item.fileId && <Button size="small" disabled={saving === item.id} onClick={() => void open(item)}>
            {item.result?.kind === 'transcript' ? 'Lire la transcription' : item.result?.kind === 'report' ? 'Lire le compte rendu'
              : item.result ? 'Lire le résumé' : saving === item.id ? 'Téléchargement…' : 'Télécharger'}
          </Button>}
          {!item.readAt && <Button size="small" onClick={() => void feed.read([item.id])}>Marquer comme lu</Button>}
        </Box>}
      </Box>;
    })}
    {rows.length > count && <Button size="small" sx={{ mb: 1, textTransform: 'none' }} onClick={() => setLimit(count + 10)}>Afficher plus de fichiers</Button>}
  </Box>;
}
