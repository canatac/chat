import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from '@mui/material';
import { useRef, useState } from 'react';
import { api } from '../api';
import type { RoomMember, TemporaryPassword } from '../types';

interface Props {
  roomId: number;
  member: RoomMember;
  onClose: () => void;
  onGenerated: (member: RoomMember) => void;
}

export default function TemporaryPasswordDialog({ roomId, member, onClose, onGenerated }: Props) {
  const [result, setResult] = useState<TemporaryPassword>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copyNote, setCopyNote] = useState('');
  const secret = useRef<HTMLInputElement>();
  async function generate() {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const issued = await api.rooms.temporaryPassword(roomId, member.id);
      setResult(issued); onGenerated(issued.member);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Réinitialisation impossible.'); }
    finally { setBusy(false); }
  }
  async function copy() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(result!.temporaryPassword);
      setCopyNote('Mot de passe temporaire copié.');
    } catch {
      secret.current?.focus(); secret.current?.select();
      setCopyNote('Le mot de passe est sélectionné. Copiez-le avec Ctrl+C ou Cmd+C.');
    }
  }
  return <Dialog open fullWidth maxWidth="sm" onClose={busy ? undefined : onClose} aria-labelledby="temporary-password-title">
    <DialogTitle id="temporary-password-title">Réinitialiser le mot de passe</DialogTitle>
    <DialogContent dividers>
      <Stack spacing={2}>
        <Typography sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{member.name}</Typography>
        {result ? <>
          <Alert severity="success">Le mot de passe temporaire est créé. Copiez-le avant de fermer : il ne sera plus affiché.</Alert>
          <TextField label="Identifiant de connexion" value={result.login} slotProps={{ input: { readOnly: true } }} />
          <TextField label="Mot de passe temporaire" value={result.temporaryPassword} inputRef={secret} autoComplete="off"
            slotProps={{ input: { readOnly: true }, htmlInput: { spellCheck: false } }} />
          <Typography variant="body2">Valable jusqu’au {new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }).format(result.expiresAt)}.</Typography>
          <Typography variant="body2">Transmettez-le à l’utilisateur. Il devra choisir son mot de passe personnel, puis se connecter pour accéder au salon.</Typography>
          {copyNote && <Alert severity="info" role="status">{copyNote}</Alert>}
        </> : <>
          <Typography>Un mot de passe temporaire valable 24 heures sera généré pour ce compte.</Typography>
          <Alert severity="warning">L’ancien mot de passe sera remplacé et les sessions actuelles seront fermées.</Alert>
          <Typography variant="body2">Le compte, ses messages, ses fichiers et ses invitations aux réunions sont conservés.</Typography>
        </>}
        {error && <Alert severity="error">{error}</Alert>}
      </Stack>
    </DialogContent>
    <DialogActions sx={{ flexWrap: 'wrap', gap: 1, p: 2 }}>
      <Button disabled={busy} onClick={onClose}>{result ? 'Fermer' : 'Annuler'}</Button>
      {result ? <Button variant="contained" onClick={() => void copy()}>Copier le mot de passe temporaire</Button>
        : <Button variant="contained" disabled={busy} onClick={() => void generate()}>{busy ? 'Génération…' : 'Générer le mot de passe temporaire'}</Button>}
    </DialogActions>
  </Dialog>;
}
