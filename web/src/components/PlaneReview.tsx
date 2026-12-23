import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import RefreshIcon from '@mui/icons-material/Refresh';
import { api, ApiError } from '../api';
import { destinations, editable, memberLabel, normalized, problem, sameTicket,
  type Action, type Cycle, type Destination, type Options, type Review, type Submission } from '../plane';
import PlaneSetup from './PlaneSetup';
import './plane.css';

const period = (c: Cycle) => c.name + ' · ' + c.start.split('-').reverse().join('/') + ' – ' + c.end.split('-').reverse().join('/');
const selected = (a: Action) => editable(a) && !['skip', 'hold'].includes(a.destination);

function CycleForm({ callId, opts, close, created }: {
  callId: number; opts: Options; close: () => void; created: (id: string) => void;
}) {
  const [name, setName] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  async function create() {
    setSending(true);
    try { created((await api.plane.createCycle(callId, { name, start, end })).id); }
    catch (e) { setError((e as Error).message); }
    finally { setSending(false); }
  }
  return <Dialog open fullWidth maxWidth="xs" onClose={sending ? undefined : close} aria-labelledby="createCycle">
    <DialogTitle id="createCycle">Nouveau cycle Plane</DialogTitle>
    <DialogContent className="plane" dividers>
      <p>La création est immédiate dans <b>{opts.project}</b>. Les tickets seront publiés séparément.</p>
      <label>Nom du cycle<input maxLength={100} value={name} onChange={e => setName(e.target.value)} /></label>
      <div className="pl-cycles">
        <label>Début<input type="date" min={opts.today} value={start} onChange={e => setStart(e.target.value)} /></label>
        <label>Fin<input type="date" min={start || opts.today} value={end} onChange={e => setEnd(e.target.value)} /></label>
      </div>
      <small>Fuseau du projet · {opts.zone}</small>
      {error && <Alert severity="warning">{error} Actualisez les cycles avant de réessayer.</Alert>}
    </DialogContent>
    <DialogActions>
      <Button disabled={sending} onClick={close}>Annuler</Button>
      <Button variant="contained" disabled={sending || !!error || !name.trim() || start < opts.today || end < start} onClick={create}>Créer dans Plane</Button>
    </DialogActions>
  </Dialog>;
}

export default function PlaneReview({ callId, close }: { callId: number; close: () => void }) {
  const [review, setReview] = useState<Review>();
  const [opts, setOpts] = useState<Options>();
  const [cycleId, setCycle] = useState('');
  const [error, setError] = useState('');
  const [offline, setOffline] = useState('');
  const [note, setNote] = useState('');
  const [dirty, setDirty] = useState(false);
  const [working, setWorking] = useState(false);
  const [sheet, setSheet] = useState<'setup' | 'cycle' | 'preview'>();
  const [planning, setPlanning] = useState<Action>();
  const [consent, setConsent] = useState(false);
  const [distinct, setDistinct] = useState(false);
  const [checked, setChecked] = useState<number[]>([]);
  const latest = useRef(0);
  const batch = useRef('');
  const top = useRef<HTMLDivElement>(null);
  const waiting = !!((review?.busy && !review.suspended) || review?.scanning);
  const disabled = working || waiting;
  const rows = review?.actions ?? [];
  const users = review?.users ?? [];
  const cycle = opts?.cycles.find(c => c.id === cycleId);
  const todo = rows.filter(a => selected(a) && a.destination === 'todo');
  const backlog = rows.filter(a => selected(a) && a.destination === 'backlog');
  const linking = rows.filter(a => selected(a) && a.destination === 'link');
  const count = backlog.length + todo.length + linking.length;
  const needsCheck = rows.some(a => selected(a) && a.destination !== 'link' && (sameTicket(a, opts) ||
    rows.some(b => b.code && normalized(a.title) === normalized(b.title))));
  const issues = opts ? rows.map(a => problem(a, opts, cycle, users)) : [];
  function ownerName(a: Action) {
    const m = users.find(x => x.id === a.owner);
    return m ? memberLabel(users, m) : a.owner ? 'Membre retiré' : 'Non attribué';
  }
  function showError(reason: unknown) {
    if (reason instanceof ApiError && [401, 403, 404].includes(reason.status)) { setReview(undefined); setOpts(undefined); }
    setError((reason as Error).message); setSheet(undefined); setPlanning(undefined);
    top.current?.scrollTo(0, 0);
  }
  function loadReview(r: Review) {
    setReview(r); setDirty(false); setChecked([]);
    batch.current = '';
  }
  async function options(preferred?: string) {
    const seq = ++latest.current;
    setOffline('');
    try {
      const o = await api.plane.options(callId);
      if (latest.current !== seq) return;
      setOpts(o);
      const future = o.cycles.filter(c => c.start > o.today);
      setCycle(previous => preferred || previous || (future.length === 1 ? future[0].id : ''));
    } catch (e) {
      if (latest.current === seq) { setOpts(undefined); setOffline((e as Error).message); }
    }
  }
  async function reload() {
    if (dirty && !window.confirm('Abandonner les modifications non enregistrées et recharger la revue ?')) return;
    setWorking(true); setError(''); setNote('');
    try {
      const r = await api.plane.read(callId);
      loadReview(r); setCycle(r.cycle ?? '');
      if (r.edit) await options(r.cycle ?? undefined);
    } catch (e) { showError(e); }
    finally { setWorking(false); }
  }
  useEffect(() => { void reload(); }, [callId]);
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    const timer = setTimeout(() => {
      void api.plane.read(callId).then(r => { if (!stopped) loadReview(r); }).catch(e => { if (!stopped) showError(e); });
    }, 1400);
    return () => { stopped = true; clearTimeout(timer); };
  }, [waiting, callId, review]);
  function edit(changes: (a: Action, i: number) => Action) {
    if (!review) return;
    setReview({ ...review, actions: rows.map(changes) });
    setDirty(true); setNote(''); setError(''); batch.current = '';
  }
  function patch(index: number, change: Partial<Action>) {
    edit((a, i) => i === index ? { ...a, ...change } : a);
  }
  function add() {
    if (!review) return;
    const a: Action = { title: '', destination: 'hold', due: null, owner: null, status: 'draft', link: '' };
    setReview({ ...review, actions: [...rows, a] });
    setDirty(true); batch.current = '';
    requestAnimationFrame(() => top.current?.querySelector<HTMLInputElement>('#planeTitle' + rows.length)?.focus());
  }
  async function plan() {
    if (!review || !planning?.id || !planning.owner || !opts || !cycle || disabled || dirty) return;
    setWorking(true); setError('');
    try {
      loadReview(await api.plane.plan(callId, { id: planning.id, owner: planning.owner, cycle: cycle.id,
        consent: true, revision: review.revision, mappingVersion: opts.mappingVersion }));
      setPlanning(undefined);
      setNote('Planification du ticket existant en cours.');
    } catch (e) { showError(e); }
    finally { setWorking(false); }
  }
  async function save(publish: boolean) {
    if (!review || working) return;
    if (!batch.current) batch.current = crypto.randomUUID();
    const payload: Submission = { revision: review.revision, batchId: batch.current, cycle: cycleId || null, publish,
      mappingVersion: opts?.mappingVersion ?? 0, consent, reviewedDuplicates: distinct,
      rows: rows.filter(editable).map(({ id, title, owner, due, link, destination }) =>
        ({ id, title, owner, due, link, destination })) };
    setWorking(true); setError(''); setNote('');
    try {
      const r = await api.plane.save(callId, payload);
      setSheet(undefined); loadReview(r);
      setNote(publish ? 'Lot validé. Vous pouvez fermer cette fenêtre et revenir au suivi.' : 'Brouillon enregistré pour cette réunion.');
    } catch (e) { showError(e); }
    finally { setWorking(false); }
  }
  async function run(retry?: string) {
    if (!review || disabled || dirty) return;
    if (!retry && !window.confirm('Examiner les transcriptions restantes avec le modèle configuré ? Cette analyse peut être facturée. Aucun audio ne sera renvoyé.')) return;
    setError(''); setWorking(true);
    setNote(retry ? 'Vérification de la dernière étape…' : 'Recherche d’actions dans la transcription…');
    try {
      const r = await (retry ? api.plane.retry(callId, review.revision, retry) : api.plane.scan(callId, review.revision));
      loadReview(r);
      setNote(retry ? 'Reprise demandée.' : (r.actions.length - rows.length) + ' proposition(s) ajoutée(s). Relisez les extraits.');
    } catch (e) { setNote(''); showError(e); }
    finally { setWorking(false); }
  }
  function dismiss() {
    if (!dirty || window.confirm('Fermer sans enregistrer vos modifications ?')) close();
  }
  const busyLabel = review?.scanning ? 'Analyse en cours' : 'Publication en cours';
  return <>
    <Dialog open maxWidth="lg" fullWidth onClose={dismiss} aria-labelledby="planeTitle"
      sx={{ '& .MuiDialog-paper': { m: { xs: 0.75, sm: 3 }, width: '100%', maxHeight: '96dvh' } }}>
      <DialogTitle id="planeTitle" className="pl-heading">
        <small>Appel n° {callId} · {review?.title || 'Chatroom'}</small>
        Actions de la réunion
      </DialogTitle>
      {disabled && <LinearProgress aria-label={busyLabel} />}
      <DialogContent ref={top} dividers className="plane">
        {error && <Alert severity="error">{error}</Alert>}
        {note && <Alert severity="info">{note}</Alert>}
        {offline && <Alert severity="warning">{offline} Vous pouvez conserver un brouillon.</Alert>}
        {review?.warning && <Alert severity="warning">{review.warning}</Alert>}
        {review?.suspended && <Alert severity="info">Écritures dans Plane suspendues. Les tickets en attente seront repris à la réactivation.</Alert>}
        {!review && !working && <Button onClick={reload}>Réessayer</Button>}
        {review && <>
          <div className="pl-bar">
            <div>
              <strong>{opts ? opts.project + ' · ' + opts.identifier : 'Revue du salon'}</strong>
              <div><small>{users.length} membres · {rows.length} actions · {rows.filter(a => a.status === 'done').length} traitées</small></div>
            </div>
            <div className="pl-tools">
              {review.admin && <Button size="small" disabled={disabled} onClick={() => setSheet('setup')}>Relier les comptes</Button>}
              {review.canScan && <Button size="small" disabled={disabled || dirty} onClick={() => run()}>Compléter depuis la transcription</Button>}
              <Button size="small" startIcon={<RefreshIcon />} disabled={working} onClick={reload}>Actualiser</Button>
            </div>
          </div>
          {!review.edit && <Alert severity="info">Lecture seule. La publication est réservée aux responsables autorisés du salon.</Alert>}
          {waiting && <div role="status">{busyLabel} · {rows.filter(a => a.status === 'queued').length} action(s) en attente</div>}
          {opts && review.edit && <div className="pl-bar pl-target">
            <label>Cycle cible · {opts.zone}
              <select value={cycle?.id || ''} disabled={disabled} onChange={e => { setCycle(e.target.value); setDirty(true); batch.current = ''; }}>
                <option value="">Choisir un cycle</option>
                {opts.cycles.map(c => <option value={c.id} key={c.id}>{period(c)}</option>)}
              </select>
            </label>
            {review.admin && !review.suspended && <Button startIcon={<AddIcon />} size="small" disabled={disabled} onClick={() => setSheet('cycle')}>Nouveau cycle</Button>}
            <div className="pl-counts"><span>{backlog.length} au backlog</span><span>{todo.length} à faire</span><span>{linking.length} à relier</span></div>
          </div>}
          {review.edit && !waiting && <div className="pl-tools">
            <Button size="small" disabled={disabled || !rows.some(editable)} onClick={() => setChecked(checked.length ? [] : rows.flatMap((a, i) => editable(a) ? [i] : []))}>
              {checked.length ? 'Désélectionner' : 'Tout sélectionner'}
            </Button>
            {checked.length > 0 && (['backlog', 'todo', 'hold'] as const).map(d => <Button key={d} size="small" disabled={disabled}
              onClick={() => { edit((a, i) => checked.includes(i) ? { ...a, destination: d } : a); setChecked([]); }}>
              {destinations[d]} ({checked.length})
            </Button>)}
          </div>}
          {!rows.length && <p>Aucune action identifiée pour l’instant. Les propositions apparaissent après analyse du compte rendu. Vous pouvez aussi ajouter une action.</p>}
          {rows.map((a, i) => {
            const changeable = review.edit && editable(a);
            const similar = sameTicket(a, opts);
            return <section key={a.id ?? 'new-' + i} className={'pl-action ' + a.status} aria-label={'Action ' + (i + 1)}>
              <div className="pl-main">
                {changeable && <input type="checkbox" aria-label={'Sélectionner l’action ' + (i + 1)} disabled={disabled} checked={checked.includes(i)}
                  onChange={e => setChecked(e.target.checked ? [...checked, i] : checked.filter(x => x !== i))} />}
                <div>
                  {changeable ? <label>Action {i + 1}
                    <textarea id={'planeTitle' + i} rows={2} maxLength={400} value={a.title} disabled={disabled || a.missing}
                      onChange={e => patch(i, { title: e.target.value })} /></label> : <strong>{a.title}</strong>}
                  {a.source && <details><summary>Voir la source · {a.source.label} {a.source.at ? new Date(a.source.at).toLocaleTimeString('fr-FR') : ''}</summary>
                    <blockquote>{a.source.text}</blockquote></details>}
                  {!a.id && <Button size="small" disabled={disabled} onClick={() => {
                    setReview({ ...review, actions: rows.filter((_, n) => n !== i) });
                    setChecked([]); batch.current = ''; setDirty(true);
                  }}>Retirer cette ligne</Button>}
                </div>
              </div>
              {changeable ? <>
                <label>Responsable
                  <select value={a.owner ?? ''} disabled={disabled || ['link','skip'].includes(a.destination)} onChange={e => patch(i, { owner: Number(e.target.value) || null })}>
                    <option value="">Non attribué</option>
                    {a.owner && !users.some(m => m.id === a.owner) && <option value={a.owner} disabled>Membre retiré</option>}
                    {users.map(m => <option key={m.id} value={m.id}>{memberLabel(users, m)}{opts && !opts.mapped.includes(m.id) ? ' · à relier' : ''}</option>)}
                  </select>
                </label>
                <label>Destination
                  <select value={a.destination} disabled={disabled} onChange={e => patch(i, { destination: e.target.value as Destination })}>
                    {Object.entries(destinations).map(([v, name]) => <option key={v} value={v}>{name}</option>)}
                  </select>
                </label>
                {a.destination === 'link' ? <label>Ticket existant
                  <input value={a.link} placeholder={(opts?.identifier ?? 'PROJ') + '-12'} disabled={disabled} list="pl-recent"
                    onChange={e => patch(i, { link: e.target.value.toUpperCase() })} maxLength={80} />
                </label> : <label>Échéance
                  <input type="date" disabled={disabled || a.destination === 'skip'} value={a.due ?? ''} onChange={e => patch(i, { due: e.target.value || null })} />
                </label>}
                {similar && !['link','skip'].includes(a.destination) && <div className="pl-line">Même titre dans Plane · {similar.code}
                  <Button size="small" disabled={disabled} onClick={() => patch(i, { destination: 'link', link: similar.code })}>Relier ce ticket</Button></div>}
                {issues[i] && <small className="pl-line pl-warn">{issues[i]}</small>}
              </> : <>
                <span>{a.destination === 'link' ? 'Ticket inchangé' : ownerName(a)}</span>
                <strong>{a.step || destinations[a.destination]}</strong>
                {a.url && <a target="_blank" rel="noopener noreferrer" href={a.url}>{a.code} ↗</a>}
                {review.edit && !review.suspended && a.status === 'done' && a.destination === 'backlog' && opts &&
                  <div className="pl-line"><Button disabled={disabled || dirty} onClick={() => setPlanning(a)}>Planifier ce ticket</Button>
                    {dirty && <small>Enregistrez d’abord le brouillon.</small>}</div>}
              </>}
              {a.status === 'error' && <div className="pl-line pl-warn" role="alert">
                {a.error || 'Publication interrompue.'} {a.retryAfter && 'Reprise à partir de ' + new Date(a.retryAfter).toLocaleTimeString('fr-FR')}
                {review.edit && !review.suspended && <Button disabled={disabled || dirty} onClick={() => run(a.id)}>Reprendre cette action</Button>}
              </div>}
            </section>;
          })}
          <datalist id="pl-recent">{opts?.tickets.map(t => <option value={t.code} key={t.code}>{t.title}</option>)}</datalist>
          {review.edit && <Button disabled={disabled || rows.length >= 100} startIcon={<AddIcon />} onClick={add}>Ajouter une action</Button>}
        </>}
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5 }}>
        <Button onClick={dismiss}>Fermer</Button>
        {review?.edit && <>
          <Button disabled={disabled || !dirty || rows.some(a => !a.title.trim())} onClick={() => save(false)}>Enregistrer le brouillon</Button>
          <Button variant="contained" disabled={disabled || review.suspended || !opts || !count || issues.some(Boolean) || rows.some(a => !a.title.trim())}
            onClick={() => { setConsent(false); setDistinct(false); setSheet('preview'); }}>Vérifier le lot ({count})</Button>
        </>}
      </DialogActions>
    </Dialog>
    {sheet === 'setup' && <PlaneSetup close={() => setSheet(undefined)} saved={() => { void options(); }} />}
    {planning && opts && <Dialog open fullWidth maxWidth="xs" onClose={working ? undefined : () => setPlanning(undefined)} aria-labelledby="planTicket">
      <DialogTitle id="planTicket">Planifier {planning.code}</DialogTitle>
      <DialogContent dividers className="plane">
        <strong>{planning.title}</strong>
        <p>Le ticket du projet {opts.project} sera placé dans le cycle choisi et passera à « À faire ».</p>
        <label>Cycle
          <select value={cycle?.id || ''} disabled={disabled} onChange={e => setCycle(e.target.value)}>
            <option value="">Choisir un cycle</option>
            {opts.cycles.map(c => <option value={c.id} key={c.id}>{period(c)}</option>)}
          </select>
        </label>
        <label>Responsable
          <select disabled={disabled || !!rows.find(a => a.id === planning.id)?.owner} value={planning.owner ?? ''}
            onChange={e => setPlanning({ ...planning, owner: Number(e.target.value) || null })}>
            <option value="">Choisir un membre</option>
            {users.map(m => <option key={m.id} value={m.id} disabled={!opts.mapped.includes(m.id)}>
              {memberLabel(users, m)}{opts.mapped.includes(m.id) ? '' : ' · à relier'}
            </option>)}
          </select>
        </label>
        {planning.due && <p>Échéance du ticket · {planning.due}</p>}
        {cycle && planning.due && (planning.due < cycle.start || planning.due > cycle.end) &&
          <Alert severity="warning">Choisissez un cycle qui inclut cette échéance.</Alert>}
      </DialogContent>
      <DialogActions>
        <Button disabled={disabled} onClick={() => setPlanning(undefined)}>Annuler</Button>
        <Button variant="contained" disabled={disabled || !cycle || !planning.owner || !opts.mapped.includes(planning.owner)
          || !!(planning.due && (planning.due < cycle.start || planning.due > cycle.end))} onClick={plan}>Confirmer la planification</Button>
      </DialogActions>
    </Dialog>}
    {sheet === 'cycle' && opts && <CycleForm callId={callId} opts={opts} close={() => { setSheet(undefined); void options(); }}
      created={id => { setSheet(undefined); setDirty(true); void options(id); }} />}
    {sheet === 'preview' && opts && <Dialog open fullWidth maxWidth="sm" onClose={working ? undefined : () => setSheet(undefined)} aria-labelledby="plConfirm">
      <DialogTitle id="plConfirm">Confirmer la publication</DialogTitle>
      <DialogContent className="plane" dividers>
        <Alert severity="info">Les membres du projet {opts.project} verront les nouveaux tickets. Les extraits et le compte rendu restent dans la chatroom.</Alert>
        {!opts.canBrowse && <p>Reliez votre propre compte pour afficher les suggestions de tickets existants.</p>}
        {todo.length > 0 && cycle && <p><b>À faire · {period(cycle)}</b></p>}
        {rows.filter(selected).map((a, i) => <div key={i} className="pl-check">
          <strong>{a.title}</strong>
          <div>{a.destination === 'link' ? 'Relier ' + a.link + ' sans le modifier' :
            [destinations[a.destination], ownerName(a), a.due].filter(Boolean).join(' · ')}</div>
        </div>)}
        {needsCheck && <label className="pl-agree"><input type="checkbox" checked={distinct} onChange={e => setDistinct(e.target.checked)} />
          J’ai comparé les titres identiques et je confirme les créations distinctes.</label>}
        <label className="pl-agree"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
          Je confirme les actions, les attributions et le partage avec ce projet.</label>
      </DialogContent>
      <DialogActions>
        <Button disabled={working} onClick={() => setSheet(undefined)}>Retour</Button>
        <Button disabled={working || !consent || (needsCheck && !distinct)} onClick={() => save(true)} variant="contained">
          {backlog.length + todo.length ? 'Publier dans Plane' : 'Relier les tickets'}
        </Button>
      </DialogActions>
    </Dialog>}
  </>;
}
