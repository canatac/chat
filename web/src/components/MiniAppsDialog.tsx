import AppsOutlinedIcon from '@mui/icons-material/AppsOutlined';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import CloseIcon from '@mui/icons-material/Close';
import { Alert, Box, Button, Checkbox, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControl, FormControlLabel, FormGroup, FormLabel, IconButton, MenuItem, Radio, RadioGroup, TextField, Typography } from '@mui/material';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import type { MiniAppAnswers, MiniAppDetail, MiniAppQuestion, MiniAppSummary } from '../types';
import type { ChatSocket } from '../ws';
import MiniAppCard, { miniAppKind } from './MiniAppCard';
import ZipSitePreview from './ZipSitePreview';

interface Props {
  open: boolean; appId?: string; roomId: number; socket: ChatSocket | null;
  onSelect: (id?: string) => void; onClose: () => void;
  onSchedule: (draft: Awaited<ReturnType<typeof api.miniApps.agenda>>) => void;
}
const durations = [{ value: 24, label: '24 heures' }, { value: 72, label: '3 jours' }, { value: 168, label: '7 jours' }, { value: 720, label: '30 jours' }];
const responseText = (value: unknown) => Array.isArray(value) ? value.join(', ') : value === null || value === undefined ? '—' : String(value);
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Opération impossible.';

function QuestionInput({ question: q, value, disabled, onChange }: { question: MiniAppQuestion; value: MiniAppAnswers[string]; disabled: boolean; onChange: (value: MiniAppAnswers[string]) => void }) {
  if (q.type === 'single-choice') return <FormControl required={q.required} disabled={disabled}>
    <FormLabel>{q.label}</FormLabel><RadioGroup value={value ?? ''} onChange={(_, next) => onChange(next)}>
      {q.options.map((option) => <FormControlLabel key={option} value={option} control={<Radio />} label={option} />)}
    </RadioGroup></FormControl>;
  if (q.type === 'multiple-choice') return <FormControl required={q.required} disabled={disabled}>
    <FormLabel>{q.label}</FormLabel><FormGroup>{q.options.map((option) => <FormControlLabel key={option} label={option} control={<Checkbox
      checked={Array.isArray(value) && value.includes(option)} onChange={(_, checked) => {
        const values = Array.isArray(value) ? value : []; onChange(checked ? [...values, option] : values.filter((v) => v !== option));
      }} />} />)}</FormGroup></FormControl>;
  return <TextField fullWidth label={q.label} required={q.required} disabled={disabled} value={value ?? ''}
    type={q.type === 'number' ? 'number' : q.type === 'date' ? 'date' : 'text'} multiline={q.type === 'long-text'} minRows={q.type === 'long-text' ? 3 : undefined}
    slotProps={{ inputLabel: q.type === 'date' ? { shrink: true } : undefined, htmlInput: { maxLength: q.type === 'long-text' ? 2000 : 500 } }}
    onChange={(event) => onChange(q.type === 'number' ? event.target.value === '' ? null : Number(event.target.value) : event.target.value)} />;
}

export default function MiniAppsDialog({ open, appId, roomId, socket, onSelect, onClose, onSchedule }: Props) {
  const [apps, setApps] = useState<MiniAppSummary[]>([]);
  const [data, setData] = useState<MiniAppDetail | null>(null);
  const [html, setHtml] = useState('');
  const [answers, setAnswers] = useState<MiniAppAnswers>({});
  const [prompt, setPrompt] = useState('');
  const [zip, setZip] = useState<File | null>(null);
  const [ttlHours, setTtlHours] = useState(168);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [responseLimit, setResponseLimit] = useState(20);
  const dirty = useRef(false); const currentId = useRef(appId); currentId.current = appId;
  const ttlInitialized = useRef(false);

  const loadList = useCallback(async (signal?: AbortSignal) => {
    const result = await api.miniApps.list(signal);
    if (!signal?.aborted) {
      setApps(result.apps);
      if (!ttlInitialized.current) { ttlInitialized.current = true; setTtlHours(result.defaultTtlHours); }
    }
  }, []);
  const loadDetail = useCallback(async (signal?: AbortSignal) => {
    if (!appId) return;
    const result = await api.miniApps.get(appId, signal);
    if (signal?.aborted || currentId.current !== appId) return;
    setData(result);
    if (!dirty.current) setAnswers(result.ownAnswers ?? {});
    if (result.spec.kind === 'site') {
      const page = await api.miniApps.page(appId, signal);
      if (!signal?.aborted && currentId.current === appId) setHtml(page);
    }
  }, [appId]);
  useEffect(() => {
    if (!open) return;
    const request = new AbortController(); setError(null); setNotice(null); setConfirmDelete(false); setResponseLimit(20);
    dirty.current = false; setData(null); setHtml(''); setAnswers({}); setLoading(true);
    void (appId ? loadDetail(request.signal) : loadList(request.signal)).catch((error) => {
      if (!request.signal.aborted) setError(errorMessage(error));
    }).finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [open, appId, loadDetail, loadList]);
  useEffect(() => {
    if (!open) return;
    const update = () => { void (appId ? loadDetail() : loadList()).catch((error) => {
      if (currentId.current !== appId) return;
      setError(errorMessage(error));
      if (error instanceof ApiError && [403, 404, 410].includes(error.status)) { setData(null); setHtml(''); setAnswers({}); }
    }); };
    const unsubscribe = socket?.onMessage((event) => { if (event.type === 'miniAppsChanged') update(); });
    const timer = window.setInterval(update, 30_000);
    return () => { unsubscribe?.(); window.clearInterval(timer); };
  }, [open, appId, socket, loadDetail, loadList]);
  useEffect(() => {
    if (!open || !data) return;
    const timer = window.setInterval(() => {
      if (data.app.expiresAt <= Date.now()) { setData(null); setHtml(''); setAnswers({}); setError('Cette mini-app a expiré. Son contenu et ses réponses sont effacés.'); }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [open, data?.app.expiresAt]);

  const change = (id: string, value: MiniAppAnswers[string]) => { dirty.current = true; setAnswers((old) => ({ ...old, [id]: value })); };
  const mutate = async (operation: () => Promise<MiniAppDetail>, message: string) => {
    if (busy || !appId) return;
    const target = appId; setBusy(true); setError(null); setNotice(null);
    try {
      const result = await operation();
      if (currentId.current === target) { dirty.current = false; setData(result); setAnswers(result.ownAnswers ?? {}); setNotice(message); }
    } catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  };
  const generate = async () => {
    if (busy || !prompt.trim()) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await api.miniApps.generate(prompt.trim(), ttlHours);
      if (result.question) setNotice(result.question);
      else if (result.app) { onSelect(result.app.id); void loadList().catch(() => {}); }
    } catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  };
  const importZip = async () => {
    if (!zip || busy) return; setBusy(true); setError(null); setNotice(null);
    try { const result = await api.miniApps.importZip(zip, ttlHours); setZip(null); onSelect(result.app.id); void loadList().catch(() => {}); }
    catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  };
  const download = async () => {
    if (!appId) return;
    try {
      const blob = await api.miniApps.export(appId); const url = URL.createObjectURL(blob);
      const link = document.createElement('a'); link.href = url; link.download = 'reponses-mini-app.csv'; link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { setError(errorMessage(error)); }
  };
  const downloadSite = () => {
    if (!html || !data || data.app.expiresAt <= Date.now()) return;
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = 'index.html'; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const shareUrl = appId ? (() => { const url = new URL(location.pathname, location.origin); url.searchParams.set('room', String(roomId)); url.searchParams.set('miniapp', appId); return url.href; })() : '';
  const formDisabled = busy || data?.app.state !== 'active' || (data?.app.expiresAt ?? 0) <= Date.now();
  const formatSlot = (time: number) => new Intl.DateTimeFormat('fr-FR', { dateStyle: 'full', timeStyle: 'short', timeZone: data?.spec.timeZone }).format(time);

  return <Dialog open={open} onClose={onClose} fullWidth maxWidth={appId ? 'lg' : 'md'} slotProps={{ paper: { sx: { m: { xs: 1, sm: 3 }, width: { xs: 'calc(100% - 16px)', sm: '100%' }, maxHeight: 'calc(100dvh - 24px)' } } }}>
    <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
      {appId ? <IconButton aria-label="Retour aux mini-apps" disabled={busy} onClick={() => onSelect(undefined)}><ArrowBackIcon /></IconButton> : <AppsOutlinedIcon color="primary" />}
      <Typography component="span" sx={{ flex: 1, minWidth: 0, fontWeight: 700, overflowWrap: 'anywhere' }}>{data?.app.title ?? 'Mini-apps temporaires'}</Typography>
      <IconButton aria-label="Fermer les mini-apps" onClick={onClose}><CloseIcon /></IconButton>
    </DialogTitle>
    <DialogContent dividers sx={{ minWidth: 0 }}>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {notice && <Alert severity="info" sx={{ mb: 2 }}>{notice}</Alert>}
      {loading && <Box sx={{ textAlign: 'center', py: 4 }}><CircularProgress aria-label="Chargement des mini-apps" /></Box>}
      {!appId && <>
        <Typography sx={{ mb: 2 }}>Créez une page web, un questionnaire ou un sondage de disponibilités pour ce salon. Chaque app expire automatiquement ; son contenu et ses réponses sont alors effacés.</Typography>
        <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap', mb: 1.5 }}>
          <Button size="small" disabled={busy} onClick={() => setPrompt('Crée un site statique pour présenter notre projet, ses objectifs et les prochaines étapes, à partir des échanges du salon.')}>Site statique</Button>
          <Button size="small" disabled={busy} onClick={() => setPrompt('Crée un questionnaire pour préparer notre prochain rendez-vous : objectif, sujets à aborder et attentes des participants.')}>Questionnaire</Button>
          <Button size="small" disabled={busy} onClick={() => setPrompt('Crée un sondage de disponibilités pour un appel de 30 minutes. Propose six créneaux pendant les jours ouvrés de la semaine prochaine.')}>Disponibilités</Button>
        </Box>
        <TextField fullWidth multiline minRows={3} label="Décrire la mini-app à créer" value={prompt} disabled={busy}
          onChange={(event) => setPrompt(event.target.value)} slotProps={{ htmlInput: { maxLength: 4000 } }}
          helperText="On peut aussi écrire directement à @assistant dans le chat : « Crée un sondage… »" />
        <Box sx={{ display: 'flex', gap: 1, mt: 1.5, mb: 3, flexWrap: 'wrap' }}>
          <TextField select label="Durée de vie" size="small" sx={{ minWidth: 150 }} value={ttlHours} disabled={busy} onChange={(event) => setTtlHours(Number(event.target.value))}>
            {!durations.some((item) => item.value === ttlHours) && <MenuItem value={ttlHours}>{ttlHours} heures</MenuItem>}
            {durations.map((item) => <MenuItem value={item.value} key={item.value}>{item.label}</MenuItem>)}
          </TextField>
          <Button variant="contained" disabled={busy || !prompt.trim()} onClick={() => void generate()}>{busy ? 'Création en cours…' : 'Créer la mini-app'}</Button>
        </Box>
        <Box sx={{ p: 2, mb: 3, border: '1px solid #dce6e5', borderRadius: 2 }}>
          <Typography component="h2" sx={{ fontWeight: 700, mb: 1 }}>Importer un site web ZIP</Typography>
          <Typography variant="body2" sx={{ mb: 1.5 }}>HTML, CSS, JavaScript, images et polices, avec un index.html. Pour React/Vite, importer le build dist. La durée choisie ci-dessus s’applique aussi au site importé.</Typography>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button component="label" variant="outlined" disabled={busy}>Choisir un ZIP<input type="file" accept=".zip,application/zip" aria-label="Site web ZIP" hidden onChange={(event) => { setZip(event.target.files?.[0] ?? null); event.target.value = ''; }} /></Button>
            <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{zip?.name ?? 'Aucun fichier sélectionné'}</Typography>
            <Button variant="contained" disabled={busy || !zip} onClick={() => void importZip()}>{busy && zip ? 'Import en cours…' : 'Importer le site'}</Button>
          </Box>
          <Typography variant="caption" display="block" sx={{ mt: 1 }}>20 Mio ZIP · 50 Mio décompressés · 500 entrées · 10 Mio par fichier (HTML/CSS : 1 Mio).</Typography>
        </Box>
        <Typography component="h2" sx={{ fontWeight: 700 }}>Apps du salon</Typography>
        {!loading && !apps.length && <Typography variant="body2" sx={{ py: 2 }}>Aucune mini-app pour le moment.</Typography>}
        {apps.map((app) => <MiniAppCard key={app.id} app={app} onOpen={onSelect} />)}
      </>}
      {data && appId && <>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', mb: 1 }}>
          <Chip label={miniAppKind[data.spec.kind]} size="small" />{['form', 'availability'].includes(data.spec.kind) && <Chip label={data.app.state === 'closed' ? 'Réponses closes' : `${data.app.responseCount} réponse(s)`} size="small" />}
          <Typography variant="caption">Expire le {new Date(data.app.expiresAt).toLocaleString('fr-FR')}</Typography>
        </Box>
        <Typography sx={{ whiteSpace: 'pre-wrap', mb: 2, overflowWrap: 'anywhere' }}>{data.spec.description}</Typography>
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', mb: 2, flexWrap: 'wrap' }}>
          <TextField label="Lien réservé aux membres du salon" size="small" value={shareUrl} sx={{ flex: 1, minWidth: 150 }} slotProps={{ input: { readOnly: true } }} />
          <Button onClick={() => { void navigator.clipboard?.writeText(shareUrl).then(() => setNotice('Lien copié. Il nécessite l’accès au salon.')).catch(() => setNotice('Sélectionner le lien pour le copier.')); }}>Copier le lien</Button>
          {data.spec.kind === 'site' && <Button disabled={!html} onClick={downloadSite}>Télécharger le HTML</Button>}
        </Box>
        {data.spec.kind === 'site' && (html ? <Box component="iframe" title={'Site temporaire : ' + data.app.title} srcDoc={html}
          sandbox="allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" sx={{ display: 'block', width: '100%', height: '65dvh', minHeight: 300, border: '1px solid #dce6e5', borderRadius: 2, bgcolor: '#fff' }} /> : <Typography>Chargement du site…</Typography>)}
        {open && data.spec.kind === 'zip-site' && <ZipSitePreview key={appId} data={data} />}
        {data.spec.kind === 'form' && <Box component="form" onSubmit={(event) => { event.preventDefault(); void mutate(() => api.miniApps.respond(appId, answers), 'Réponse enregistrée.'); }}>
          <Box sx={{ display: 'grid', gap: 2.5 }}>{data.spec.questions!.map((q) => <QuestionInput key={q.id} question={q} value={answers[q.id]} disabled={formDisabled} onChange={(value) => change(q.id, value)} />)}</Box>
          <Button type="submit" variant="contained" sx={{ mt: 2 }} disabled={formDisabled}>{data.ownAnswers ? 'Mettre à jour ma réponse' : 'Enregistrer ma réponse'}</Button>
          {!data.canManage && <Typography variant="caption" display="block" sx={{ mt: 1 }}>Vos réponses détaillées sont visibles par le créateur et les administrateurs du salon.</Typography>}
        </Box>}
        {data.spec.kind === 'availability' && <>
          <Typography variant="body2" sx={{ mb: 1 }}>Fuseau : {data.spec.timeZone}. Chaque participant choisit oui, peut-être ou non.</Typography>
          {data.results.slots[0] && data.app.responseCount > 0 && <Alert severity="info" sx={{ mb: 2 }}>
            Meilleur accord actuel : {formatSlot(data.results.slots[0].startsAt)} · {data.results.slots[0].yes} oui sur {data.app.responseCount} réponse(s).
            {data.results.slots[0].yes === data.app.responseCount ? ' Tous les répondants sont disponibles.' : ''}
          </Alert>}
          <Box component="form" onSubmit={(event) => { event.preventDefault(); void mutate(() => api.miniApps.respond(appId, answers), 'Disponibilités enregistrées.'); }}>
            <Box sx={{ display: 'flex', gap: 1, mb: 1, flexWrap: 'wrap' }}>
              <Button size="small" disabled={formDisabled} onClick={() => { dirty.current = true; setAnswers(Object.fromEntries(data.spec.slots!.map((s) => [s.id, 'yes']))); }}>Tout disponible</Button>
              <Button size="small" disabled={formDisabled} onClick={() => { dirty.current = true; setAnswers(Object.fromEntries(data.spec.slots!.map((s) => [s.id, 'no']))); }}>Tout indisponible</Button>
            </Box>
            {data.spec.slots!.map((slot) => {
              const result = data.results.slots.find((item) => item.id === slot.id)!;
              return <Box key={slot.id} sx={{ p: 1.5, mb: 1, border: '1px solid #dce6e5', borderRadius: 2, bgcolor: data.results.selectedSlot === slot.id ? '#e4f4ef' : undefined }}>
                <Typography sx={{ fontWeight: 650 }}>{formatSlot(slot.startsAt)} · {slot.durationMinutes} min {data.results.selectedSlot === slot.id ? '— Créneau retenu' : ''}</Typography>
                <FormControl disabled={formDisabled}><FormLabel sx={{ fontSize: '0.85rem', mt: 0.75 }}>Votre disponibilité</FormLabel>
                  <RadioGroup row aria-label={'Disponibilité pour ' + formatSlot(slot.startsAt)} value={answers[slot.id] ?? ''} onChange={(_, value) => change(slot.id, value)}>
                    <FormControlLabel value="yes" control={<Radio />} label="Oui" /><FormControlLabel value="maybe" control={<Radio />} label="Peut-être" /><FormControlLabel value="no" control={<Radio />} label="Non" />
                  </RadioGroup></FormControl>
                <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}><Typography variant="caption">{result.yes} oui · {result.maybe} peut-être · {result.no} non</Typography>
                  {data.canManage && <Button size="small" disabled={formDisabled} onClick={() => void mutate(() => api.miniApps.close(appId, slot.id), 'Créneau retenu. Vous pouvez préparer l’appel dans l’agenda.')}>Retenir ce créneau</Button>}
                </Box>
              </Box>;
            })}
            <Button type="submit" variant="contained" disabled={formDisabled}>{data.ownAnswers ? 'Mettre à jour mes disponibilités' : 'Enregistrer mes disponibilités'}</Button>
          </Box>
          {data.results.responses.length > 0 && <Box sx={{ mt: 2 }}><Typography sx={{ fontWeight: 700 }}>Votes des participants</Typography>
            {data.results.responses.map((r) => <Typography key={r.userId} variant="body2" sx={{ mt: 0.75 }}>{r.name} : {data.spec.slots!.map((s, i) => `créneau ${i + 1} ${r.answers[s.id] === 'yes' ? 'oui' : r.answers[s.id] === 'maybe' ? 'peut-être' : 'non'}`).join(' · ')}</Typography>)}
          </Box>}
          {data.canManage && data.results.selectedSlot && <Button sx={{ mt: 2 }} variant="outlined" disabled={busy} onClick={() => {
            setBusy(true); void api.miniApps.agenda(appId).then(onSchedule).catch((error) => setError(errorMessage(error))).finally(() => setBusy(false));
          }}>Préparer l’appel dans l’agenda</Button>}
        </>}
        {data.canManage && data.spec.kind === 'form' && data.results.responses.length > 0 && <Box sx={{ mt: 3 }}>
          <Typography component="h2" sx={{ fontSize: '1.1rem', fontWeight: 700 }}>Réponses recueillies</Typography>
          {data.results.responses.slice(0, responseLimit).map((r) => <Box key={r.userId} sx={{ py: 1.5, borderBottom: '1px solid #dce6e5' }}>
            <Typography sx={{ fontWeight: 650 }}>{r.name}</Typography>
            {data.spec.questions!.map((q) => <Typography key={q.id} variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{q.label} : {responseText(r.answers[q.id])}</Typography>)}
          </Box>)}
          {data.results.responses.length > responseLimit && <Button onClick={() => setResponseLimit((n) => n + 20)}>Afficher plus de réponses</Button>}
        </Box>}
        {data.canManage && <Box sx={{ mt: 3, pt: 2, borderTop: '1px solid #dce6e5' }}>
          <Typography sx={{ fontWeight: 700, mb: 1 }}>Gérer cette mini-app</Typography>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
            {['form', 'availability'].includes(data.spec.kind) && <Button disabled={busy} onClick={() => void download()}>Exporter les réponses CSV</Button>}
            {['form', 'availability'].includes(data.spec.kind) && data.app.state === 'active' && <Button disabled={busy} onClick={() => void mutate(() => api.miniApps.close(appId), 'Les réponses sont closes.')}>Clore les réponses</Button>}
            <TextField label="Prolonger de" select size="small" sx={{ minWidth: 140 }} value={ttlHours} disabled={busy} onChange={(event) => setTtlHours(Number(event.target.value))}>
              {!durations.some((item) => item.value === ttlHours) && <MenuItem value={ttlHours}>{ttlHours} heures</MenuItem>}
              {durations.map((item) => <MenuItem key={item.value} value={item.value}>{item.label}</MenuItem>)}
            </TextField><Button disabled={busy} onClick={() => void mutate(() => api.miniApps.renew(appId, ttlHours), 'Expiration mise à jour.')}>Prolonger</Button>
            <Button color="error" disabled={busy} onClick={() => setConfirmDelete(true)}>Supprimer l’app</Button>
          </Box>
          {confirmDelete && <Alert severity="warning" sx={{ mt: 2 }}>Supprimer définitivement le contenu et toutes les réponses ?
            <Box sx={{ mt: 1 }}><Button color="error" disabled={busy} onClick={() => {
              setBusy(true); void api.miniApps.delete(appId).then(() => { onSelect(undefined); void loadList().catch(() => {}); }).catch((error) => setError(errorMessage(error))).finally(() => setBusy(false));
            }}>Confirmer la suppression</Button><Button onClick={() => setConfirmDelete(false)}>Annuler</Button></Box>
          </Alert>}
        </Box>}
      </>}
    </DialogContent>
    <DialogActions><Typography variant="caption" sx={{ mr: 'auto', px: 1 }}>Accès réservé au salon · Une expiration efface le contenu et les réponses.</Typography><Button onClick={onClose}>Fermer</Button></DialogActions>
  </Dialog>;
}
