import PlaneActions from './PlaneActions';
import DownloadOutlinedIcon from '@mui/icons-material/DownloadOutlined';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress, TextField, Typography } from '@mui/material';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, saveBlob } from '../api';
import { renderedContent } from '../sharing';
import type { MeetingArtifact } from '../types';
import MarkdownContent from './MarkdownContent';
import ContentActions from './ContentActions';

export default function MeetingDocumentDialog({ file, notice, onClose }: { file: MeetingArtifact; notice?: string; onClose: () => void }) {
  const [document, setDocument] = useState<{ blob: Blob; text: string }>();
  const [error, setError] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const mark = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const search = query.trim();
  const matches = useMemo(() => {
    const positions: number[] = [];
    if (!search || !document) return positions;
    const value = document.text.toLowerCase();
    const needle = search.toLowerCase();
    let at = value.indexOf(needle);
    while (at !== -1) {
      positions.push(at);
      at = value.indexOf(needle, at + needle.length);
    }
    return positions;
  }, [search, document]);
  const start = matches[index];
  useEffect(() => { mark.current?.scrollIntoView({ block: 'center' }); }, [start, search]);

  useEffect(() => {
    setError(false); setDocument(undefined); setQuery(''); setIndex(0);
    const request = new AbortController();
    void api.downloadFile(file.id, request.signal).then(async (blob) => {
      const text = await blob.text();
      if (!request.signal.aborted) setDocument({ blob, text });
    }).catch(() => { if (!request.signal.aborted) setError(true); });
    return () => request.abort();
  }, [file.id]);

  const title = file.kind === 'report' ? 'Compte rendu' : file.kind === 'summary' ? 'Résumé' : 'Transcription';
  const subject = file.kind === 'report' ? 'le compte rendu' : file.kind === 'summary' ? 'le résumé' : 'la transcription';
  const markdown = file.kind === 'report' || file.kind === 'summary' || file.mime === 'text/markdown';

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="md" aria-labelledby="meeting-document-title">
      <DialogTitle id="meeting-document-title">{title}</DialogTitle>
      {notice && <Typography role="status" variant="body2" sx={{ px: 3, pb: 1 }}>{notice}</Typography>}
      {file.kind === 'transcript' && document && <Box sx={{ display: 'flex', px: 3, pb: 1.5, gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
        <TextField size="small" label="Rechercher dans la transcription" value={query} sx={{ flex: '1 1 240px' }}
          onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && matches.length) setIndex((index + (e.shiftKey ? -1 : 1) + matches.length) % matches.length); }} />
        {search && <Typography variant="caption" role="status">{matches.length ? (index + 1) + ' / ' + matches.length : 'Aucun résultat'}</Typography>}
        {matches.length > 1 && <Button size="small" onClick={() => setIndex((index + 1) % matches.length)}>Suivant</Button>}
        <Button size="small" onClick={() => content.current?.scrollTo({ top: content.current.scrollHeight })}>Fin du texte</Button>
      </Box>}
      <DialogContent ref={content} dividers sx={{ px: { xs: 2, sm: 3 } }}>
        {error && <Alert severity="error">Impossible d’ouvrir le document. Il a peut-être été supprimé.</Alert>}
        {!error && !document && <LinearProgress aria-label="Chargement du document" />}
        {document && (markdown ? (
          <MarkdownContent content={document.text || 'Ce document est vide.'} report={file.kind === 'report' || file.kind === 'summary'} />
        ) : (
          <Box sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.65 }}>
            {start === undefined ? document.text || 'Ce document est vide.' : <>
              {document.text.slice(0, start)}<mark ref={mark}>{document.text.slice(start, start + search.length)}</mark>{document.text.slice(start + search.length)}
            </>}
          </Box>
        ))}
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap' }}>
        <PlaneActions callId={file.callId} />
        {document?.text && <ContentActions subject={subject} markdown={markdown}
          getContent={() => markdown ? renderedContent(content.current) : { text: document.text }} />}
        <Button disabled={!document} startIcon={<DownloadOutlinedIcon />} onClick={() => { if (document) saveBlob(document.blob, file.name); }}>
          Télécharger
        </Button>
        <Button onClick={onClose}>Fermer</Button>
      </DialogActions>
    </Dialog>
  );
}
