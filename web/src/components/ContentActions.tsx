import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded';
import IosShareRoundedIcon from '@mui/icons-material/IosShareRounded';
import WhatsAppIcon from '@mui/icons-material/WhatsApp';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, IconButton, Switch, TextField, Typography } from '@mui/material';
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

interface CopyProps extends Props {
  withLabel?: boolean;
  forWhatsApp?: boolean;
}

export function CopyButton({ subject, getContent, withLabel, forWhatsApp }: CopyProps) {
  const titleId = useId();
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState<string>();
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    const source = getContent();
    const content = forWhatsApp ? { text: source.whatsapp ?? source.text } : source;
    try {
      await writeClipboard(content);
      setCopied(true);
    } catch {
      setManual(content.text);
    }
  }

  const label = copied ? 'Copié' : forWhatsApp ? 'Copier pour WhatsApp' : 'Copier ' + subject;
  const icon = copied ? <CheckRoundedIcon color="success" />
    : forWhatsApp && !withLabel ? <WhatsAppIcon sx={{ color: chatColors.accent }} /> : <ContentCopyRoundedIcon />;
  return <>
    {withLabel
      ? <Button aria-label={label} onClick={copy} startIcon={icon} sx={buttonStyle}>{copied || forWhatsApp ? label : 'Copier'}</Button>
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

function ShareDialog({ subject, initial, onClose }: { subject: string; initial: TextContent; onClose: () => void }) {
  const titleId = useId();
  const hasFormat = !!initial.whatsapp && initial.whatsapp !== initial.text;
  const [formatted, setFormatted] = useState(hasFormat);
  const original = formatted ? initial.whatsapp ?? initial.text : initial.text;
  const [draft, setDraft] = useState<string>();
  const text = draft ?? original;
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
        <Typography variant="body2" color="text.secondary" sx={{ mb: hasFormat ? 1 : 2.5 }}>
          Vérifiez le texte avant de le partager hors du salon. Les pièces jointes restent dans la chatroom.
        </Typography>
        {hasFormat && <Box sx={{ mb: 2 }}>
          {/* Repartir du document après une retouche pourrait réintroduire du texte confidentiel. */}
          <FormControlLabel label="Format WhatsApp" sx={{ ml: -0.5 }}
            control={<Switch size="small" checked={formatted} disabled={draft !== undefined}
              onChange={(_, checked) => { setFormatted(checked); setError(false); }} />} />
          <Typography variant="body2" color="text.secondary">
            {draft !== undefined ? 'Le format est verrouillé pour conserver vos modifications.'
              : formatted ? <>Dans WhatsApp, *texte* devient <strong>texte</strong> et _texte_ devient <em>texte</em>.</>
                : 'Le texte sera partagé sans mise en forme.'}
          </Typography>
        </Box>}
        <TextField label="Texte à partager" value={text} onChange={(event) => {
          setDraft(event.target.value === original ? undefined : event.target.value);
          setError(false);
        }} multiline fullWidth rows={hasFormat ? 8 : 6} slotProps={{ htmlInput: { spellCheck: false } }} />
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
      <DialogActions sx={{ justifyContent: 'space-between', flexWrap: 'wrap', px: 2, borderTop: '1px solid ' + chatColors.border }}>
        {!empty && <CopyButton key={formatted ? 'whatsapp' : 'plain'} subject="le texte"
          forWhatsApp={formatted} withLabel getContent={() => ({ text })} />}
        <Button onClick={onClose} sx={{ ...buttonStyle, ml: 'auto' }}>Fermer</Button>
      </DialogActions>
    </Dialog>
  );
}

export default function ContentActions({ subject, getContent, markdown }: Props & { markdown?: boolean }) {
  const [preview, setPreview] = useState<TextContent>();
  const label = 'Partager ' + subject;
  return (
    <Box sx={{ display: 'inline-flex', gap: 0.25, alignItems: 'center' }}>
      <CopyButton subject={subject} getContent={getContent} />
      {markdown && <CopyButton subject={subject} getContent={getContent} forWhatsApp />}
      <IconButton title={label} aria-label={label} aria-haspopup="dialog" sx={iconStyle}
        onClick={() => setPreview(getContent())}>
        <IosShareRoundedIcon />
      </IconButton>
      {preview !== undefined && <ShareDialog subject={subject} initial={preview} onClose={() => setPreview(undefined)} />}
    </Box>
  );
}
