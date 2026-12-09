import { Alert, Box, Button, Checkbox, FormControlLabel, TextField, Typography } from '@mui/material';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { MiniAppDetail } from '../types';

type Session = Awaited<ReturnType<typeof api.miniApps.startTest>>;
export default function ZipSitePreview({ data }: { data: MiniAppDetail }) {
  const id = data.app.id;
  const [javascript, setJavascript] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const active = useRef<Session | null>(null); const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; const old = active.current; active.current = null; if (old) void api.miniApps.stopTest(id, old.ticket).catch(() => {}); };
  }, [id]);
  useEffect(() => {
    if (!session) return;
    const timer = window.setInterval(() => {
      if (session.expiresAt <= Date.now()) { active.current = null; setSession(null); setError('La session de test a expiré. Redémarrer le serveur pour poursuivre.'); void api.miniApps.stopTest(id, session.ticket).catch(() => {}); }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [id, session]);
  const start = async () => {
    if (busy) return; setBusy(true); setError('');
    try {
      const result = await api.miniApps.startTest(id, javascript);
      if (!mounted.current) { void api.miniApps.stopTest(id, result.ticket).catch(() => {}); return; }
      active.current = result; setSession(result);
    } catch (error) { if (mounted.current) setError(error instanceof Error ? error.message : 'Démarrage impossible.'); }
    finally { if (mounted.current) setBusy(false); }
  };
  const stop = async () => {
    if (!session || busy) return; setBusy(true); setError('');
    try { await api.miniApps.stopTest(id, session.ticket); active.current = null; if (mounted.current) setSession(null); }
    catch (error) { if (mounted.current) setError(error instanceof Error ? error.message : 'Arrêt impossible.'); }
    finally { if (mounted.current) setBusy(false); }
  };
  return <Box>
    <Typography variant="body2">{data.spec.archive?.files} fichier(s) · {((data.spec.archive?.bytes ?? 0) / 1024 / 1024).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} Mio · Entrée : {data.spec.archive?.entryPoint}</Typography>
    <FormControlLabel control={<Checkbox checked={javascript} disabled={busy || Boolean(session)} onChange={(_, value) => setJavascript(value)} />} label="Activer le JavaScript du site dans l’aperçu isolé" />
    <Typography variant="caption" display="block" sx={{ mb: 1 }}>Activer JavaScript pour un build React/Vite. Les fichiers doivent être compilés et les dépendances incluses dans le ZIP.</Typography>
    {error && <Alert severity="error" sx={{ my: 1 }}>{error}</Alert>}
    <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', my: 1.5 }}>
      {session ? <><Button variant="outlined" color="error" disabled={busy} onClick={() => void stop()}>Arrêter le serveur de test</Button>
        <Button disabled={busy} onClick={() => setRevision((v) => v + 1)}>Actualiser le site</Button><Button component="a" href={session.url} target="_blank" rel="noopener noreferrer">Ouvrir l’aperçu</Button></> : <Button variant="contained" disabled={busy} onClick={() => void start()}>{busy ? 'Démarrage…' : 'Démarrer le serveur de test'}</Button>}
    </Box>
    {session ? <>
      <Alert severity="success" sx={{ mb: 1 }}>Serveur de test démarré · Session jusqu’à {new Date(session.expiresAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</Alert>
      <TextField fullWidth size="small" label="URL temporaire de test" value={new URL(session.url, location.origin).href} slotProps={{ input: { readOnly: true } }}
        helperText="Lien de lecture temporaire : toute personne possédant cette URL peut voir le site pendant la session. Pour partager avec le salon, utiliser le lien de la mini-app." sx={{ mb: 1.5 }} />
      <Box component="iframe" key={revision} title={'Site ZIP : ' + data.app.title} src={session.url} sandbox={session.javascript ? 'allow-scripts' : ''} referrerPolicy="no-referrer"
        sx={{ display: 'block', width: '100%', height: '65dvh', minHeight: 300, border: '1px solid #dce6e5', borderRadius: 2, bgcolor: '#fff' }} />
    </> : <Typography variant="body2" sx={{ p: 3, bgcolor: '#f2f7f6', borderRadius: 2 }}>Démarrez le serveur pour tester votre site. Fermer cet aperçu arrête votre session de test ; les fichiers restent disponibles jusqu’à l’expiration de la mini-app.</Typography>}
  </Box>;
}
