import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import {
  Alert, Box, Button, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel,
  IconButton, LinearProgress, MenuItem, Stack, TextField, Typography,
} from '@mui/material';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import type { CalendarHistoryDraft, CalendarHistoryResult, CalendarInput, CalendarItem } from '../types';
import { calendarWhen } from './CalendarDialog';

type Fields = Omit<CalendarInput, 'description'>;
type Proposal = CalendarHistoryDraft & { fields: Fields; result?: CalendarHistoryResult; ignored?: boolean };
const MAX_PROPOSALS = 200;
const MAX_PAGES_PER_SCAN = 20;
const sourceDate = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });

function fields(draft: CalendarHistoryDraft): Fields {
  const { title, kind, localStart, allDay, timeZone, durationMinutes } = draft;
  return { title, kind, localStart, allDay, timeZone, durationMinutes };
}

interface Props {
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
  onShowMessage: (id: number) => void;
  onShowAgenda: (item: CalendarItem) => void;
}

export default function CalendarHistoryDialog({ open, onClose, onChanged, onShowMessage, onShowAgenda }: Props) {
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<string>();
  const [period, setPeriod] = useState<'all' | 'future' | 'past'>('all');
  const [scanning, setScanning] = useState(false);
  const [importing, setImporting] = useState(false);
  const [scanned, setScanned] = useState(0);
  const [duplicates, setDuplicates] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState('');
  const [imported, setImported] = useState(0);
  const [firstAdded, setFirstAdded] = useState<CalendarItem>();
  const cursor = useRef<{ before?: number; through?: number }>({});
  const active = useRef<AbortController>();
  const seen = useRef<Set<string>>(new Set());
  const started = useRef(false);

  async function scanMore(initial = false) {
    const request = new AbortController();
    active.current?.abort();
    active.current = request;
    setScanning(true); setError('');
    let remaining = MAX_PROPOSALS - (initial ? 0 : proposals.length);
    try {
      for (let page = 0; page < MAX_PAGES_PER_SCAN && remaining >= 6; page++) {
        let response;
        try { response = await api.calendar.scanHistory({ ...cursor.current, draftLimit: Math.min(100, remaining) }, request.signal); }
        catch (cause) {
          if (!(cause instanceof ApiError) || cause.status !== 429 || request.signal.aborted) throw cause;
          await new Promise((resolve) => setTimeout(resolve, 750));
          if (request.signal.aborted) return;
          response = await api.calendar.scanHistory({ ...cursor.current, draftLimit: Math.min(100, remaining) }, request.signal);
        }
        if (request.signal.aborted) return;
        const fresh: Proposal[] = [];
        let grouped = response.duplicates;
        for (const draft of response.proposals) {
          if (seen.current.has(draft.groupKey)) { grouped++; continue; }
          seen.current.add(draft.groupKey);
          fresh.push({ ...draft, fields: fields(draft) });
        }
        cursor.current = { before: response.nextBefore, through: response.through };
        setProposals((current) => [...current, ...fresh]);
        setScanned((value) => value + response.scanned);
        setDuplicates((value) => value + grouped);
        setHasMore(response.hasMore);
        remaining -= fresh.length;
        if (!response.hasMore) break;
      }
    } catch (cause) {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : 'Impossible de lire l’historique.');
    } finally { if (active.current === request) setScanning(false); }
  }

  useEffect(() => {
    if (open && !started.current) { started.current = true; void scanMore(true); }
    return () => {
      active.current?.abort();
      if (cursor.current.through === undefined) started.current = false;
    };
  }, [open]);

  async function importSelection() {
    const pending = proposals.filter((proposal) => selected.has(proposal.id) && !proposal.result && !proposal.ignored);
    if (!pending.length || importing || scanning) return;
    setImporting(true); setError('');
    try {
      for (let offset = 0; offset < pending.length; offset += 20) {
        const batch = pending.slice(offset, offset + 20);
        const { results } = await api.calendar.importHistory(batch.map((proposal) => ({
          messageId: proposal.messageId, draftId: proposal.id, changes: proposal.fields,
        })));
        const byId = new Map(results.map((result) => [result.draftId, result]));
        setProposals((current) => current.map((proposal) => byId.has(proposal.id) ? { ...proposal, result: byId.get(proposal.id) } : proposal));
        setSelected((current) => new Set([...current].filter((id) => !byId.has(id))));
        const added = results.filter(({ status }) => status === 'created');
        setImported((value) => value + added.length);
        const first = added.find(({ item }) => item)?.item;
        if (first) setFirstAdded((current) => current ?? first);
        onChanged();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Import impossible. Les lots déjà confirmés sont conservés.');
    } finally { setImporting(false); }
  }

  function change<K extends keyof Fields>(id: string, key: K, value: Fields[K]) {
    setProposals((current) => current.map((proposal) => proposal.id === id
      ? { ...proposal, fields: { ...proposal.fields, [key]: value } } : proposal));
  }

  const visible = proposals.filter((proposal) => period === 'all' || (proposal.startsAt < Date.now()) === (period === 'past'));
  const pendingVisible = visible.filter((proposal) => !proposal.result && !proposal.ignored);
  const capacityReached = proposals.length > MAX_PROPOSALS - 6;

  return <Dialog open={open} fullWidth maxWidth="md" onClose={importing ? undefined : onClose} aria-labelledby="calendar-history-title">
    <Box sx={{ display: 'flex', alignItems: 'center', pr: 1 }}>
      <DialogTitle id="calendar-history-title" sx={{ flex: 1 }}>Calendrier depuis l’historique</DialogTitle>
      <IconButton aria-label="Fermer l’import de l’historique" disabled={importing} onClick={onClose}><CloseRoundedIcon /></IconButton>
    </Box>
    {(scanning || importing) && <LinearProgress aria-label={scanning ? 'Analyse de l’historique' : 'Import de la sélection'} />}
    <DialogContent dividers sx={{ display: 'grid', gap: 2 }}>
      <Alert severity="info">
        Les messages humains, les réponses de l’assistante et les notifications sont parcourus du plus récent au plus ancien.
        Vérifiez le contexte avant d’importer. Les dates relatives sont calculées depuis l’envoi de chaque message.
      </Alert>
      <Typography role="status" variant="body2">{scanned} messages parcourus · {proposals.length} propositions · {duplicates} doublons ou éléments déjà présents</Typography>
      {error && <Alert severity="error">{error}</Alert>}
      {imported > 0 && <Alert severity="success">{imported} élément(s) ajouté(s) à l’agenda du salon.</Alert>}
      {firstAdded && <Box><Button onClick={() => onShowAgenda(firstAdded)}>Voir la première date importée</Button></Box>}
      <Stack direction="row" useFlexGap flexWrap="wrap" spacing={1} alignItems="center">
        <TextField select size="small" label="Période des propositions" value={period} disabled={importing}
          onChange={(event) => setPeriod(event.target.value as typeof period)} sx={{ minWidth: 190 }}>
          <MenuItem value="all">Toutes les dates</MenuItem><MenuItem value="future">À venir</MenuItem><MenuItem value="past">Passées</MenuItem>
        </TextField>
        <Button size="small" disabled={!pendingVisible.length || importing} onClick={() => setSelected((current) =>
          new Set([...current, ...pendingVisible.map(({ id }) => id)]))}>Sélectionner les propositions affichées</Button>
        <Button size="small" disabled={!selected.size || importing} onClick={() => setSelected(new Set())}>Tout désélectionner</Button>
        <Button size="small" disabled={!selected.size || scanning || importing} onClick={() => {
          setProposals((current) => current.map((proposal) => selected.has(proposal.id) ? { ...proposal, ignored: true } : proposal));
          setSelected(new Set());
        }}>Écarter la sélection de cette analyse</Button>
      </Stack>
      {visible.map((proposal) => <Box key={proposal.id} component="section" aria-label={'Proposition : ' + proposal.fields.title}
        sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 2, p: { xs: 1.25, sm: 2 }, minWidth: 0 }}>
        <Stack spacing={1}>
          <FormControlLabel sx={{ m: 0, alignItems: 'flex-start', '& .MuiFormControlLabel-label': { overflowWrap: 'anywhere' } }}
            label={proposal.fields.title} control={<Checkbox disabled={importing || !!proposal.result || proposal.ignored} checked={selected.has(proposal.id)}
              onChange={(event) => setSelected((current) => {
                const next = new Set(current); if (event.target.checked) next.add(proposal.id); else next.delete(proposal.id); return next;
              })} />} />
          <Typography variant="body2">{proposal.result?.item ? calendarWhen(proposal.result.item)
            : proposal.fields.allDay ? proposal.fields.localStart.slice(0, 10) + ' · journée entière'
              : proposal.fields.localStart.replace('T', ' à ') + ' · ' + proposal.fields.timeZone}
            {proposal.fields.localStart === proposal.localStart && proposal.startsAt < Date.now() ? ' · date passée' : ''}</Typography>
          <Typography variant="caption" color="text.secondary">
            {proposal.senderName} · message du {sourceDate.format(proposal.messageCreatedAt)}
          </Typography>
          {proposal.ignored ? <Chip sx={{ alignSelf: 'flex-start' }} size="small" label="Écarté de cette analyse" /> : proposal.result ? <Chip sx={{ alignSelf: 'flex-start' }} color="success" size="small"
            label={proposal.result.status === 'created' ? 'Ajouté' : 'Déjà dans l’agenda'} />
            : proposal.warnings.length > 0 && <Alert severity="warning"><Stack spacing={0.5}>
              {proposal.warnings.map((warning) => <Typography key={warning} variant="body2">{warning}</Typography>)}
            </Stack></Alert>}
          <Stack direction="row" useFlexGap flexWrap="wrap" spacing={1}>
            <Button size="small" disabled={importing} onClick={() => onShowMessage(proposal.messageId)}>Voir le message d’origine</Button>
            <Button size="small" disabled={importing} onClick={() => setExpanded(expanded === proposal.id ? undefined : proposal.id)}
              aria-expanded={expanded === proposal.id}>{expanded === proposal.id ? 'Réduire' : 'Contexte et corrections'}</Button>
          </Stack>
          {expanded === proposal.id && <>
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 180, overflowY: 'auto' }}>{proposal.description}</Typography>
            {!proposal.result && !proposal.ignored && <Stack spacing={1}>
              <TextField label="Titre proposé" value={proposal.fields.title} disabled={importing}
                onChange={(event) => change(proposal.id, 'title', event.target.value)} slotProps={{ htmlInput: { maxLength: 160 } }} />
              <TextField select label="Type proposé" value={proposal.fields.kind} disabled={importing}
                onChange={(event) => change(proposal.id, 'kind', event.target.value as Fields['kind'])}>
                <MenuItem value="deadline">Échéance</MenuItem><MenuItem value="event">Événement</MenuItem>
              </TextField>
              <FormControlLabel label="Journée entière" control={<Checkbox checked={proposal.fields.allDay} disabled={importing}
                onChange={(event) => setProposals((current) => current.map((value) => value.id === proposal.id ? {
                  ...value, fields: { ...value.fields, allDay: event.target.checked,
                    localStart: value.fields.localStart.slice(0, 10) + (event.target.checked ? 'T00:00' : 'T09:00') },
                } : value))} />} />
              <TextField label="Date proposée" type={proposal.fields.allDay ? 'date' : 'datetime-local'} disabled={importing}
                value={proposal.fields.allDay ? proposal.fields.localStart.slice(0, 10) : proposal.fields.localStart}
                onChange={(event) => change(proposal.id, 'localStart', event.target.value + (proposal.fields.allDay ? 'T00:00' : ''))}
                slotProps={{ inputLabel: { shrink: true } }} />
              <TextField label="Fuseau proposé" value={proposal.fields.timeZone} disabled={importing}
                onChange={(event) => change(proposal.id, 'timeZone', event.target.value)} slotProps={{ htmlInput: { maxLength: 100 } }} />
              {proposal.fields.kind === 'event' && !proposal.fields.allDay && <TextField label="Durée proposée (minutes)" type="number" disabled={importing}
                value={proposal.fields.durationMinutes} onChange={(event) => change(proposal.id, 'durationMinutes', Number(event.target.value))}
                slotProps={{ htmlInput: { min: 1, max: 1440 } }} />}
            </Stack>}
          </>}
        </Stack>
      </Box>)}
      {!scanning && !proposals.length && !error && <Typography>Aucune nouvelle proposition dans les messages parcourus.</Typography>}
      {capacityReached && hasMore && <Alert severity="info">Ce lot contient jusqu’à 200 propositions. Traitez-les puis libérez les propositions traitées pour poursuivre.</Alert>}
      <Stack direction="row" useFlexGap flexWrap="wrap" spacing={1}>
        {scanning ? <Button onClick={() => active.current?.abort()}>Arrêter l’analyse</Button>
          : hasMore && !capacityReached && <Button disabled={importing} onClick={() => void scanMore()}>Continuer vers les messages plus anciens</Button>}
        {proposals.some(({ result, ignored }) => result || ignored) && <Button disabled={scanning || importing}
          onClick={() => setProposals((current) => current.filter(({ result, ignored }) => !result && !ignored))}>
          Libérer les propositions traitées
        </Button>}
        <Button disabled={scanning || importing} onClick={() => {
          cursor.current = {}; seen.current = new Set(); setProposals([]); setSelected(new Set()); setScanned(0); setDuplicates(0);
          setHasMore(true); setImported(0); setFirstAdded(undefined); void scanMore(true);
        }}>Nouvelle analyse</Button>
      </Stack>
    </DialogContent>
    <DialogActions sx={{ flexWrap: 'wrap', gap: 1, p: 2 }}>
      <Button disabled={importing} onClick={onClose}>Fermer</Button>
      <Button variant="contained" disabled={scanning || importing || !selected.size} onClick={() => void importSelection()}>
        {importing ? 'Import en cours…' : 'Importer la sélection (' + selected.size + ')'}
      </Button>
    </DialogActions>
  </Dialog>;
}
