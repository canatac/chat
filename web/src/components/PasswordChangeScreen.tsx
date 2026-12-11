import { Alert, Box, Button, Card, Stack, TextField, Typography } from '@mui/material';
import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { chatColors } from '../theme';
import type { PasswordChangeChallenge } from '../types';

interface Props {
  challenge: PasswordChangeChallenge;
  identifier: string;
  onDone: () => void;
  onCancel: () => void;
}

export default function PasswordChangeScreen({ challenge, identifier, onDone, onCancel }: Props) {
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mismatch = confirmation.length > 0 && password !== confirmation;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || password !== confirmation || password.length < 8) return;
    setBusy(true); setError('');
    try { await api.completeTemporaryPassword(challenge.changeToken, password); setPassword(''); setConfirmation(''); onDone(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Changement impossible.'); }
    finally { setBusy(false); }
  }
  return <Box sx={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', bgcolor: chatColors.background, p: 2 }}>
    <Card variant="outlined" sx={{ width: '100%', maxWidth: 440, p: { xs: 2.5, sm: 4 }, borderRadius: 3 }}>
      <Stack component="form" spacing={2} onSubmit={(event) => void submit(event)}>
        <Typography component="h1" variant="h5" sx={{ fontWeight: 700 }}>Choisissez votre mot de passe</Typography>
        <Alert severity="info">Votre mot de passe est temporaire. Choisissez un mot de passe personnel avant d’accéder au salon.</Alert>
        <input type="text" name="username" autoComplete="username" value={identifier} readOnly hidden />
        <TextField label="Nouveau mot de passe" type="password" autoComplete="new-password" required value={password}
          disabled={busy} onChange={(event) => setPassword(event.target.value)} helperText="8 caractères minimum"
          slotProps={{ htmlInput: { minLength: 8, maxLength: 72 } }} />
        <TextField label="Confirmer le nouveau mot de passe" type="password" autoComplete="new-password" required value={confirmation}
          disabled={busy} onChange={(event) => setConfirmation(event.target.value)} error={mismatch}
          helperText={mismatch ? 'Les deux mots de passe doivent correspondre.' : undefined}
          slotProps={{ htmlInput: { minLength: 8, maxLength: 72 } }} />
        {error && <Alert severity="error">{error}</Alert>}
        <Button type="submit" variant="contained" disabled={busy || mismatch || password.length < 8 || !confirmation}>
          {busy ? 'Enregistrement…' : 'Enregistrer mon mot de passe'}
        </Button>
        <Button disabled={busy} onClick={onCancel}>Revenir à la connexion</Button>
      </Stack>
    </Card>
  </Box>;
}
