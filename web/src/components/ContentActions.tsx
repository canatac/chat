import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded';
import IosShareRoundedIcon from '@mui/icons-material/IosShareRounded';
import WhatsAppIcon from '@mui/icons-material/WhatsApp';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, TextField, Typography } from '@mui/material';
import { useEffect, useId, useState } from 'react';
import { canShareText, whatsappLink, writeClipboard, type TextContent } from '../sharing';
import { chatColors } from '../theme';

const iconStyle = {
  color: chatColors.muted, width: 32, height: 32, borderRadius: '8px',
  '&:hover, &.Mui-focusVisible': { bgcolor: chatColors.accentSoft, color: chatColors.accent },
  '@media (pointer: coarse)': { width: 40, height: 40 },
  '& svg': { fontSize: 18 },
};
const buttonStyle = { textTransform: 'none', fontWeight: 650, minHeight: 40 };

interface Props {
  subject: string;
  getContent: () => TextContent;
}

export function CopyButton({ subject, getContent, withLabel = false }: Props & { withLabel?: boolean }) {
  const titleId = useId();
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState<string>();
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    const content = getContent();
    try {
      await writeClipboard(content);
      setCopied(true);
    } catch {
      setManual(content.text);
    }
  }

  const label = copied ? 'Copié' : 'Copier ' + subject;
  const icon = copied ? <CheckRoundedIcon color="success" /> : <ContentCopyRoundedIcon />;
  return <>
    {withLabel
      ? <Button aria-label={label} onClick={copy} startIcon={icon} sx={buttonStyle}>{copied ? 'Copié' : 'Copier'}</Button>
      : <IconButton title={label} aria-label={label} onClick={copy} sx={iconStyle}>{icon}</IconButton>}
    {manual !== undefined && (
      <Dialog open fullWidth maxWidth="sm" onClose={() => setManual(undefined)} aria-labelledby={titleId}>
        <DialogTitle id={titleId}>Copier manuellement</DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 2 }}>La copie automatique est indisponible. Utilisez Ctrl+C, ⌘C ou un appui long sur le texte.</Typography>
          <TextField autoFocus fullWidth multiline rows={6} label="Texte à copier" value={manual}
            onFocus={(event) => event.target.select()} slotProps={{ input: { readOnly: true } }} />
        </DialogContent>
        <DialogActions><Button onClick={() => setManual(undefined)}>Fermer</Button></DialogActions>
      </Dialog>
    )}
  </>;
}

function ShareDialog({ subject, initial, onClose }: { subject: string; initial: string; onClose: () => void }) {
  const titleId = useId();
  const [text, setText] = useState(initial);
  const [error, setError] = useState(false);
  const link = whatsappLink(text);
  const empty = !text.trim();
  const native = canShareText(text);

  async function share() {
    setError(false);
    try {
      await navigator.share({ text });
      onClose();
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === 'AbortError')) setError(true);
    }
  }

  return (
    <Dialog open onClose={onClose} aria-labelledby={titleId} fullWidth maxWidth="sm"
      slotProps={{ paper: { sx: { m: { xs: 1.5, sm: 4 }, width: '100%', borderRadius: '16px' } } }}>
      <DialogTitle id={titleId} sx={{ fontWeight: 700, pb: 1 }}>Partager {subject}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2.5 }}>
          Vérifiez le texte avant de le partager hors du salon. Les pièces jointes restent dans la chatroom.
        </Typography>
        <TextField label="Texte à partager" value={text} onChange={(event) => { setText(event.target.value); setError(false); }}
          multiline fullWidth rows={6} slotProps={{ htmlInput: { spellCheck: false } }} />
        {!empty && <>
          <Typography variant="body2" sx={{ mt: 1.5, color: chatColors.muted }}>
            {link
              ? 'Le lien transmettra ce texte à WhatsApp dès l’ouverture. Vous choisirez ensuite le destinataire et confirmerez l’envoi.'
              : native
                ? 'Pour ce texte long, choisissez WhatsApp dans le menu de partage ou copiez le texte complet pour le coller.'
                : 'Texte trop long pour un lien prérempli. Copiez le texte complet, puis collez-le dans WhatsApp.'}
          </Typography>
          {error && <Alert severity="warning" sx={{ mt: 1 }}>Partage indisponible. Vous pouvez copier le texte.</Alert>}
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 2 }}>
            {link
              ? <Button variant="contained" disableElevation startIcon={<WhatsAppIcon />} sx={{ ...buttonStyle, bgcolor: chatColors.accent }}
                  onClick={() => window.open(link, '_blank', 'noopener,noreferrer')}>WhatsApp</Button>
              : <Button component="a" href="https://web.whatsapp.com/" target="_blank" rel="noopener noreferrer"
                  variant="outlined" startIcon={<WhatsAppIcon />} sx={buttonStyle}>Ouvrir WhatsApp Web</Button>}
            {native && <Button variant="outlined" startIcon={<IosShareRoundedIcon />} onClick={share}
              sx={buttonStyle}>{link ? 'Autres applications' : 'Choisir une application'}</Button>}
          </Box>
        </>}
      </DialogContent>
      <DialogActions sx={{ justifyContent: 'space-between', px: 2, borderTop: '1px solid ' + chatColors.border }}>
        {!empty && <CopyButton subject="le texte" getContent={() => ({ text })} withLabel />}
        <Button onClick={onClose} sx={{ ...buttonStyle, ml: 'auto' }}>Fermer</Button>
      </DialogActions>
    </Dialog>
  );
}

export default function ContentActions({ subject, getContent }: Props) {
  const [preview, setPreview] = useState<string>();
  const label = 'Partager ' + subject;
  return (
    <Box sx={{ display: 'inline-flex', gap: 0.25, alignItems: 'center' }}>
      <CopyButton subject={subject} getContent={getContent} />
      <IconButton title={label} aria-label={label} aria-haspopup="dialog" sx={iconStyle}
        onClick={() => setPreview(getContent().text)}>
        <IosShareRoundedIcon />
      </IconButton>
      {preview !== undefined && <ShareDialog subject={subject} initial={preview} onClose={() => setPreview(undefined)} />}
    </Box>
  );
}
