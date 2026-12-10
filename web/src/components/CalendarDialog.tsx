import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import {
  Alert, Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel,
  IconButton, LinearProgress, Link, MenuItem, Stack, TextField, Typography,
} from '@mui/material';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import type { CalendarDraft, CalendarInput, CalendarItem } from '../types';

interface Props {
  messageId?: number;
  item?: CalendarItem;
  onClose: () => void;
  onSaved: (item: CalendarItem) => void;
  onDeleted?: () => void;
  onShowAgenda?: (item: CalendarItem) => void;
}

function fields(value: CalendarInput): CalendarInput {
  const { title, description, kind, localStart, allDay, timeZone, durationMinutes } = value;
  return { title, description, kind, localStart, allDay, timeZone, durationMinutes };
}

export function calendarWhen(item: Pick<CalendarItem, 'allDay' | 'localStart' | 'startsAt' | 'timeZone'>): string {
  if (item.allDay) return new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'UTC' })
    .format(new Date(item.localStart.slice(0, 10))) + ' · journée entière';
  return new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeStyle: 'short', timeZone: item.timeZone }).format(item.startsAt) +
    ' · ' + item.timeZone;
}

export default function CalendarDialog({ messageId, item, onClose, onSaved, onDeleted, onShowAgenda }: Props) {
  const [drafts, setDrafts] = useState<CalendarDraft[]>([]);
  const [selected, setSelected] = useState('');
  const [form, setForm] = useState<CalendarInput | undefined>(item ? fields(item) : undefined);
  const [loading, setLoading] = useState(messageId !== undefined);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [revision, setRevision] = useState(0);
  const [added, setAdded] = useState<string>();
  const draft = drafts.find(({ id }) => id === selected);
  const existing = draft?.existing;
  const editable = !item || item.canEdit;

  useEffect(() => {
    if (messageId === undefined) return;
    const request = new AbortController();
    setLoading(true); setError('');
    void api.calendar.drafts(messageId, request.signal).then(({ drafts: values }) => {
      if (request.signal.aborted) return;
      setDrafts(values);
      setSelected(values[0]?.id ?? '');
      setForm(values[0] ? fields(values[0]) : undefined);
    }).catch((cause) => {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : 'Impossible de lire la notification.');
    }).finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [messageId, revision]);

  function change<K extends keyof CalendarInput>(key: K, value: CalendarInput[K]) {
    setForm((current) => current && { ...current, [key]: value });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form || saving) return;
    setError(''); setSaving(true);
    try {
      const result = item ? await api.calendar.edit(item.id, form) : await api.calendar.add(messageId!, selected, form);
      setAdded('created' in result && result.created ? selected : undefined);
      if (!item) setDrafts((current) => current.map((value) => value.id === selected ? { ...value, existing: result.item } : value));
      onSaved(result.item);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Enregistrement impossible.'); }
    finally { setSaving(false); }
  }

  async function remove() {
    if (!item || saving) return;
    setSaving(true); setError('');
    try { await api.calendar.delete(item.id); onDeleted?.(); onClose(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Suppression impossible.'); }
    finally { setSaving(false); }
  }

  return <Dialog open onClose={saving ? undefined : onClose} fullWidth maxWidth="sm" aria-labelledby="calendar-dialog-title">
    <Box component="form" onSubmit={(event) => void save(event)} sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', pr: 2 }}>
        <DialogTitle id="calendar-dialog-title" sx={{ flex: 1 }}>{item ? 'Échéance ou événement' : 'Ajouter au calendrier'}</DialogTitle>
        <IconButton aria-label="Fermer la proposition de calendrier" onClick={onClose} disabled={saving}><CloseRoundedIcon /></IconButton>
      </Box>
      {loading && <LinearProgress aria-label="Lecture des dates de la notification" />}
      <DialogContent dividers sx={{ display: 'grid', gap: 2 }}>
        {error && <Alert severity="error" action={!form && <Button onClick={() => setRevision((value) => value + 1)}>Réessayer</Button>}>{error}</Alert>}
        {!loading && !error && !form && <Alert severity="info">Aucune date exploitable détectée. Ce rappel demande une date plus précise.</Alert>}
        {drafts.length > 1 && <TextField select label="Date à ajouter" value={selected} disabled={saving} onChange={(event) => {
          const next = drafts.find(({ id }) => id === event.target.value)!;
          setSelected(next.id); setForm(fields(next)); setError('');
        }}>
          {drafts.map((value) => <MenuItem key={value.id} value={value.id} sx={{ whiteSpace: 'normal' }}>
            {value.title} · {value.localStart.slice(0, 10)}{value.existing ? ' · déjà ajouté' : ''}
          </MenuItem>)}
        </TextField>}
        {existing ? <>
          <Alert severity="success">{added === selected ? 'Ajouté à l’agenda du salon.' : 'Déjà dans l’agenda du salon.'} Les rappels du même élément ne créent pas de doublon.</Alert>
          <Typography sx={{ fontWeight: 700 }}>{existing.title}</Typography>
          <Typography>{calendarWhen(existing)}</Typography>
          {draft && (existing.startsAt !== draft.startsAt || existing.allDay !== draft.allDay) && <Alert severity="info">
            Le rappel propose {calendarWhen(draft)}. La date de l’agenda reste celle affichée ci-dessus ; sa fiche permet de la modifier.
          </Alert>}
          {onShowAgenda && <Button variant="outlined" onClick={() => onShowAgenda(existing)}>Voir dans l’agenda</Button>}
        </> : form && <>
          {draft && <Typography variant="body2" color="text.secondary">
            Date repérée : {draft.sourceText}. Vérifiez les informations avant d’ajouter cet élément à l’agenda du salon.
          </Typography>}
          {draft && draft.warnings.length > 0 && <Alert severity="warning"><Stack spacing={0.5}>
            {draft.warnings.map((warning) => <Typography key={warning} variant="body2">{warning}</Typography>)}
          </Stack></Alert>}
          {draft && draft.startsAt < Date.now() && <Alert severity="info">La date proposée est passée. Vous pouvez la corriger.</Alert>}
          <TextField label="Titre" value={form.title} required disabled={!editable || saving} onChange={(event) => change('title', event.target.value)}
            slotProps={{ htmlInput: { maxLength: 160 } }} />
          <TextField select label="Type" value={form.kind} disabled={!editable || saving} onChange={(event) => change('kind', event.target.value as CalendarInput['kind'])}>
            <MenuItem value="deadline">Échéance</MenuItem><MenuItem value="event">Événement</MenuItem>
          </TextField>
          <FormControlLabel label="Journée entière" control={<Checkbox checked={form.allDay} disabled={!editable || saving}
            onChange={(event) => {
              const allDay = event.target.checked;
              setForm({ ...form, allDay, localStart: form.localStart.slice(0, 10) + (allDay ? 'T00:00' : 'T09:00') });
            }} />} />
          <TextField label={form.allDay ? 'Date' : 'Date et heure'} type={form.allDay ? 'date' : 'datetime-local'}
            value={form.allDay ? form.localStart.slice(0, 10) : form.localStart} required disabled={!editable || saving}
            onChange={(event) => change('localStart', event.target.value + (form.allDay ? 'T00:00' : ''))}
            slotProps={{ inputLabel: { shrink: true }, htmlInput: { min: form.allDay ? '1900-01-01' : '1900-01-01T00:00', max: form.allDay ? '9998-12-31' : '9998-12-31T23:59' } }} />
          <TextField label="Fuseau horaire" value={form.timeZone} required disabled={!editable || saving} onChange={(event) => change('timeZone', event.target.value)}
            helperText="La date et l’heure sont exprimées dans ce fuseau." slotProps={{ htmlInput: { maxLength: 100 } }} />
          {form.kind === 'event' && !form.allDay && <TextField label="Durée (minutes)" type="number" value={form.durationMinutes} required
            disabled={!editable || saving} onChange={(event) => change('durationMinutes', Number(event.target.value))}
            slotProps={{ htmlInput: { min: 1, max: 1440 } }} />}
          <TextField label="Notes" value={form.description} multiline minRows={2} maxRows={5} disabled={!editable || saving}
            onChange={(event) => change('description', event.target.value)} slotProps={{ htmlInput: { maxLength: 4000 } }} />
        </>}
        {(existing?.sourceUrl ?? item?.sourceUrl ?? draft?.sourceUrl) && <Link href={existing?.sourceUrl ?? item?.sourceUrl ?? draft?.sourceUrl}
          target="_blank" rel="noopener noreferrer">Ouvrir la source</Link>}
        {removing && <Alert severity="warning" action={<Button color="inherit" disabled={saving} onClick={() => void remove()}>Confirmer le retrait</Button>}>
          Retirer cet élément de l’agenda du salon ?
        </Alert>}
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, p: 2 }}>
        {item?.canEdit && <Button color="error" disabled={saving} onClick={() => setRemoving(!removing)} sx={{ mr: 'auto' }}>Retirer de l’agenda</Button>}
        <Button onClick={onClose} disabled={saving}>Fermer</Button>
        {form && !existing && editable && <Button type="submit" variant="contained" disabled={loading || saving || !form.title.trim() || !form.localStart}>
          {saving ? 'Enregistrement…' : item ? 'Enregistrer' : 'Ajouter au calendrier'}
        </Button>}
      </DialogActions>
    </Box>
  </Dialog>;
}
