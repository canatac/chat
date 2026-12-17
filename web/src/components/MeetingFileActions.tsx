import { Box, Button, Typography } from '@mui/material';
import { useState } from 'react';
import { api } from '../api';
import type { MeetingArtifact } from '../types';
import MeetingDocumentDialog from './MeetingDocumentDialog';

interface Props {
  file: Pick<MeetingArtifact, 'id' | 'kind' | 'name' | 'mime' | 'size'>;
  hasReport?: boolean;
  onRead?: (file: MeetingArtifact) => void;
  onChanged?: () => void;
}

export default function MeetingFileActions({ file, hasReport, onRead, onChanged }: Props) {
  const [pending, setPending] = useState<'transcript' | 'report'>();
  const [error, setError] = useState('');
  const [result, setResult] = useState<MeetingArtifact>();
  const audio = file.kind === 'recording';
  const read = onRead ?? setResult;
  async function run(kind: 'transcript' | 'report') {
    if (pending) return;
    setError('');
    setPending(kind);
    try {
      const response = kind === 'report' ? await api.derive(file.id, 'cr') : await api.transcribe(file.id);
      onChanged?.();
      read({ ...response.file, kind });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Traitement interrompu. Réessayez depuis les documents.');
    } finally { setPending(undefined); }
  }

  return <>
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mt: 0.5 }}>
      {audio && <Button size="small" disabled={!!pending} onClick={() => void run('transcript')}>Transcrire</Button>}
      {!onRead && !audio && <Button size="small" onClick={() => read(file)}>Lire {file.kind === 'report' ? 'le compte rendu' : 'la transcription'}</Button>}
      {file.kind !== 'report' && <Button size="small" disabled={!!pending} onClick={() => void run('report')}>
        {hasReport ? 'Régénérer le compte rendu' : 'Générer le compte rendu'}
      </Button>}
    </Box>
    {pending && <Typography role="status" variant="caption" component="div">
      {pending === 'transcript' ? 'Transcription en cours…' : audio ? 'Vérification de la transcription et rédaction du compte rendu…' : 'Rédaction du compte rendu…'}
    </Typography>}
    {error && <Typography role="alert" variant="caption" component="div" color="error">{error}</Typography>}
    {result && <MeetingDocumentDialog file={result} onClose={() => setResult(undefined)} />}
  </>;
}
