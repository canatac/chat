import AppsOutlinedIcon from '@mui/icons-material/AppsOutlined';
import { Box, Button, Chip, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import type { MiniAppSummary } from '../types';

export const miniAppKind = { site: 'Site statique', 'zip-site': 'Site ZIP', form: 'Questionnaire', availability: 'Disponibilités' };
export default function MiniAppCard({ app, onOpen }: { app: MiniAppSummary; onOpen?: (id: string) => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 60000); return () => window.clearInterval(timer); }, []);
  const expired = app.expiresAt <= now || ['expired', 'deleted'].includes(app.state);
  return <Box sx={{ minWidth: 0, p: 1.5, my: 1, border: '1px solid #b9d5d1', borderRadius: 2, bgcolor: '#fff' }}>
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}><AppsOutlinedIcon color="primary" /><Typography sx={{ flex: 1, minWidth: 0, fontWeight: 700, overflowWrap: 'anywhere' }}>{app.title}</Typography>
      <Chip size="small" label={expired ? app.state === 'deleted' ? 'Supprimée' : 'Expirée' : app.state === 'closed' ? 'Réponses closes' : miniAppKind[app.kind]} /></Box>
    {app.description && <Typography variant="body2" sx={{ mt: 0.75, overflowWrap: 'anywhere' }}>{app.description}</Typography>}
    <Typography variant="caption" display="block" sx={{ mt: 0.75 }}>{expired ? 'Contenu et réponses effacés.' : `Expiration : ${new Date(app.expiresAt).toLocaleString('fr-FR')}`}{!expired && ['form', 'availability'].includes(app.kind) ? ` · ${app.responseCount} réponse(s)` : ''}</Typography>
    <Button size="small" sx={{ mt: 0.5 }} variant="outlined" disabled={expired || !onOpen} onClick={() => onOpen?.(app.id)}>Ouvrir la mini-app</Button>
  </Box>;
}
