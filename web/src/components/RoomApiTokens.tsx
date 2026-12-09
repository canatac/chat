import { Alert, Box, Button, Chip, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import { api } from '../api';
import type { RoomApiToken } from '../types';

export default function RoomApiTokens({ roomId, archived }: { roomId: number; archived: boolean }) {
  const [tokens, setTokens] = useState<RoomApiToken[]>([]), [name, setName] = useState(''), [days, setDays] = useState(90);
  const [secret, setSecret] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [confirm, setConfirm] = useState<string | null>(null);
  useEffect(() => {
    const request = new AbortController(); setSecret(''); setLoading(true);
    void api.rooms.apiTokens(roomId, request.signal).then(({ tokens }) => setTokens(tokens)).catch((error) => { if (!request.signal.aborted) setError(error instanceof Error ? error.message : 'Chargement impossible.'); }).finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [roomId]);
  const refresh = async () => { const result = await api.rooms.apiTokens(roomId); setTokens(result.tokens); };
  const create = async () => {
    if (busy) return; setBusy(true); setError(''); setNotice('');
    try { const result = await api.rooms.createApiToken(roomId, name.trim(), days); setSecret(result.token); setTokens((old) => [result.integration, ...old]); setName(''); }
    catch (error) { setError(error instanceof Error ? error.message : 'Création impossible.'); }
    finally { setBusy(false); }
  };
  const revoke = async (id: string) => {
    setBusy(true); setError('');
    try { await api.rooms.revokeApiToken(roomId, id); setSecret(''); setConfirm(null); await refresh(); setNotice('Token révoqué. Les nouveaux appels avec ce token sont refusés.'); }
    catch (error) { setError(error instanceof Error ? error.message : 'Révocation impossible.'); }
    finally { setBusy(false); }
  };
  return <Stack gap={1.3} sx={{ p: 1.4, border: '1px solid #dce6e5', borderRadius: 2, bgcolor: '#fff' }}>
    <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 750 }}>API de notification · Applications clientes</Typography>
    <Typography variant="body2">Un token autorise une application à publier des messages dans ce salon et à notifier ses membres. Les messages restent visibles par tout le salon ; seuls les destinataires choisis reçoivent l’alerte. L’application peut lire leurs noms et identifiants.</Typography>
    <Typography variant="caption">Utiliser le token côté serveur de l’application cliente. Le conserver hors du code public et du JavaScript envoyé au navigateur.</Typography>
    {error && <Alert severity="error">{error}</Alert>}{notice && <Alert severity="info">{notice}</Alert>}
    <Stack component="form" direction={{ xs: 'column', sm: 'row' }} gap={1} onSubmit={(event) => { event.preventDefault(); void create(); }}>
      <TextField label="Nom de l’application cliente" size="small" required value={name} disabled={busy || archived} onChange={(event) => setName(event.target.value)} slotProps={{ htmlInput: { maxLength: 80 } }} sx={{ flex: 1 }} />
      <TextField select size="small" label="Validité" value={days} disabled={busy || archived} onChange={(event) => setDays(Number(event.target.value))} sx={{ minWidth: 130 }}>
        {[7, 30, 90, 365].map((n) => <MenuItem key={n} value={n}>{n} jours</MenuItem>)}
      </TextField><Button variant="outlined" type="submit" disabled={busy || archived || !name.trim()}>Créer un access token</Button>
    </Stack>
    {secret && <Alert severity="success"><Stack gap={1}>
      <Typography variant="body2">Token affiché une seule fois. Copie-le maintenant dans la configuration privée de ton application.</Typography>
      <TextField fullWidth size="small" label="Access token créé" value={secret} slotProps={{ input: { readOnly: true } }} />
      <Button onClick={() => { void navigator.clipboard?.writeText(secret).then(() => setNotice('Token copié.')).catch(() => setNotice('Sélectionner le token pour le copier manuellement.')); }}>Copier le token</Button>
    </Stack></Alert>}
    <TextField size="small" label="Endpoint de notification" value={location.origin + '/api/v1/rooms/' + roomId + '/notifications'} slotProps={{ input: { readOnly: true } }} />
    <Typography variant="caption">Authorization: Bearer … · POST JSON : title, message, recipients (« all » ou liste d’identifiants), url facultative. 30 requêtes/min/token, 60/salon et 120/serveur.</Typography>
    {loading && <Typography variant="body2">Chargement des tokens…</Typography>}
    {tokens.map((token) => {
      const active = token.revokedAt === null && token.expiresAt > Date.now();
      return <Box key={token.id} sx={{ p: 1, borderTop: '1px solid #e3e9e9', overflowWrap: 'anywhere' }}>
        <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap"><Typography sx={{ flex: 1, fontWeight: 650 }}>{token.name}</Typography><Chip size="small" label={token.revokedAt !== null ? 'Révoqué' : active ? 'Actif' : 'Expiré'} />
          {active && <Button color="error" size="small" disabled={busy} onClick={() => setConfirm(token.id)}>Révoquer</Button>}
        </Stack>
        <Typography variant="caption">{token.prefix}… · Expire le {new Date(token.expiresAt).toLocaleDateString('fr-FR')} · Dernier usage : {token.lastUsedAt ? new Date(token.lastUsedAt).toLocaleString('fr-FR') : 'aucun'}</Typography>
        {confirm === token.id && <Alert severity="warning">Révoquer le token de cette application ?<Button color="error" disabled={busy} onClick={() => void revoke(token.id)}>Confirmer la révocation</Button><Button disabled={busy} onClick={() => setConfirm(null)}>Annuler</Button></Alert>}
      </Box>;
    })}
  </Stack>;
}
