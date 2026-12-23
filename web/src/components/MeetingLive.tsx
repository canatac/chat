import PlaneActions from './PlaneActions';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button, Checkbox, FormControlLabel, IconButton, TextField } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import FormatQuoteIcon from '@mui/icons-material/FormatQuote';
import AutoAwesomeOutlinedIcon from '@mui/icons-material/AutoAwesomeOutlined';
import GraphicEqIcon from '@mui/icons-material/GraphicEq';
import SubtitlesOutlinedIcon from '@mui/icons-material/SubtitlesOutlined';
import { api, ApiError } from '../api';
import MarkdownContent from './MarkdownContent';
import type { MeetingArtifact, LiveAction, LiveDecision, LiveEdit, LiveMeeting } from '../types';
import type { ChatSocket } from '../ws';
import './meeting-live.css';

interface Props {
  callId: number;
  recording: boolean;
  socket: ChatSocket | null;
  name: string;
  onRead: (file: MeetingArtifact) => void;
  onClose: () => void;
}

const time = (ms: number) => new Date(ms).toLocaleTimeString('fr-FR');

// La socket ne contient aucun extrait. Regrouper les alertes concurrentes et
// rattraper une reconnexion, y compris si aucun nouveau passage n'arrive.
function useLive(callId: number, socket: ChatSocket | null, recording: boolean) {
  const [data, setData] = useState<LiveMeeting>();
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let pending = false;
    let again = false;
    const load = async () => {
      if (pending) { again = true; return; }
      pending = true;
      try {
        const value = await api.calls.live(callId, signal);
        if (!signal.aborted) { setData(value); setError(''); }
      } catch (e) {
        if (signal.aborted) return;
        if (e instanceof ApiError && [401, 403, 404].includes(e.status)) {
          setData(undefined); setError(e.message);
        } else setError('Direct interrompu. Reconnexion en cours…');
      } finally {
        pending = false;
        if (!signal.aborted && again) { again = false; void load(); }
      }
    };
    const off = socket?.onMessage(event => {
      if ((event.type === 'callLiveChanged' && event.callId === callId) || event.type === 'docsChanged') void load();
    });
    const resume = () => { if (!document.hidden) void load(); };
    const timer = window.setInterval(resume, 15_000);
    document.addEventListener('visibilitychange', resume);
    void load();
    return () => { controller.abort(); off?.(); window.clearInterval(timer); document.removeEventListener('visibilitychange', resume); };
  }, [callId, socket, revision, recording]);
  return { data, error, reload: () => refresh(v => v + 1) };
}

function Report({ file, onRead }: Pick<Props, 'onRead'> & { file: MeetingArtifact }) {
  const [text, setText] = useState<string>();
  useEffect(() => {
    const request = new AbortController();
    void api.downloadFile(file.id, request.signal).then(blob => blob.text()).then(value => {
      if (!request.signal.aborted) setText(value);
    }).catch(() => { if (!request.signal.aborted) setText(''); });
    return () => request.abort();
  }, [file.id]);
  return <>
    <Button size="small" onClick={() => onRead(file)}>Ouvrir le compte rendu</Button>
    {text ? <MarkdownContent content={text} report /> :
      <p role="status">{text === undefined ? 'Chargement…' : 'Lecture impossible. Vérifiez le document.'}</p>}
  </>;
}

function notesStatus(data: LiveMeeting, recording: boolean) {
  if (!data.llm) return 'Modèle de compte rendu non configuré.';
  if (!data.enabled) return recording || data.draft.revision ? 'Assistant automatique désactivé.' : 'Le brouillon commencera avec l’enregistrement.';
  if (data.status === 'blocked') return 'Contrôle LinGuard en attente. Le brouillon précédent est conservé.';
  if (data.status === 'error') return 'Mise à jour impossible. Le dernier brouillon est conservé.';
  if (data.status === 'updating') return 'Mise à jour du compte rendu…';
  if (!recording) return 'Prise arrêtée. Suivez la finalisation dans les notifications.';
  if (!data.draft.revision) return 'L’assistant attend suffisamment de contexte pour proposer une synthèse.';
  return '';
}

export default function MeetingLive({ callId, socket, recording, name, onClose, onRead }: Props) {
  const { data, error, reload } = useLive(callId, socket, recording);
  const [tab, setTab] = useState<'speech' | 'notes'>('speech');
  const [selected, setSelected] = useState('');
  const [edit, setEdit] = useState<LiveEdit>();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const passages = data?.passages ?? [];
  const draft = data?.draft;
  const last = passages[passages.length - 1];
  const transcript = !recording && data?.documents.find(file => file.kind === 'transcript');
  const report = !recording && data?.documents.find(file => file.kind === 'report');
  useLayoutEffect(() => {
    if (edit) form.current?.scrollIntoView({ block: 'nearest' });
  }, [edit?.section, edit?.index]);
  useEffect(() => { if (!recording) setEdit(undefined); }, [recording]);
  const status = data && notesStatus(data, recording);
  const bottom = () => {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight;
    follow.current = true;
    setSelected('');
  };
  useLayoutEffect(() => {
    if (follow.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [last?.id, last?.text, data?.stats.transcribed, tab]);

  const jump = (id: string) => {
    follow.current = false;
    setTab('speech'); setSelected(id);
    requestAnimationFrame(() => {
      const row = feed.current?.querySelector<HTMLElement>('[data-passage="' + id + '"]');
      row?.scrollIntoView({ block: 'center', behavior: 'instant' });
      row?.focus({ preventScroll: true });
    });
  };

  const save = async () => {
    if (!edit || saving) return;
    setSaving(true); setSaveError('');
    try {
      await api.calls.editLive(callId, edit);
      setEdit(undefined); reload();
    } catch (e) {
      setSaveError(e instanceof ApiError ? e.message : 'Enregistrement impossible. Réessayez.');
      reload();
    } finally { setSaving(false); }
  };

  const item = (row: LiveDecision | LiveAction, index: number) => {
    const action = 'action' in row;
    const text = action ? row.action : row.texte;
    const quote = passages.find(p => p.id === row.source);
    const section = action ? 'actions' : 'decisions';
    return <article className="live-item" key={section + index}>
      <div className="live-line">
        <span className={row.confirme ? 'live-ok' : 'live-review'}>{row.confirme ? action ? 'Confirmée' : 'Décidé' : action ? 'À attribuer' : 'Proposition'}</span>
        {row.editedBy && <small>Validé par {row.editedBy}</small>}
        {recording && <IconButton size="small" aria-label={'Corriger ' + text} title="Corriger et protéger cette note" onClick={() => {
          setSaveError('');
          setEdit({ revision: draft!.revision, section, index, text,
            ...(action ? { claim: name === row.responsable, deadline: row.echeance ?? '' } : {}) });
        }}><EditOutlinedIcon fontSize="small" /></IconButton>}
      </div>
      <strong>{text}</strong>
      {action && <p>{row.responsable ?? 'Responsable à confirmer'}{row.echeance && ' · ' + row.echeance}</p>}
      {quote?.text && <button className="live-source" type="button" aria-pressed={selected === quote.id}
        title="Afficher le passage d’origine" onClick={() => jump(quote.id)}>
        <FormatQuoteIcon fontSize="small" />{quote.author && quote.author + ' · '}{time(quote.at)}
      </button>}
    </article>;
  };

  return <section className="meeting-live" aria-label="Réunion en direct" data-tab={tab}>
    <header>
      <GraphicEqIcon /><strong>Réunion en direct</strong>
      <small>{recording ? 'REC' : 'Hors REC'}</small>
      <IconButton size="small" color="inherit" aria-label="Rétracter le direct" onClick={onClose}><CloseIcon /></IconButton>
    </header>
    {error && <Alert severity="warning" action={<Button onClick={reload}>Réessayer</Button>}>{error}</Alert>}
    {!data && !error && <p role="status">Connexion au direct…</p>}
    {data && draft && <>
      <nav aria-label="Affichage du direct">
        <button type="button" aria-pressed={tab === 'speech'} onClick={() => setTab('speech')}>Transcription</button>
        <button type="button" aria-pressed={tab === 'notes'} onClick={() => setTab('notes')}>Compte rendu{!report && draft.revision > 0 && ' · v' + draft.revision}</button>
      </nav>
      <div className="live-columns">
        <section className="live-speech">
          <div className="live-line">
            <SubtitlesOutlinedIcon fontSize="small"/><strong>Transcription</strong>
            {selected ? <button className="live-source" onClick={bottom}>Fin du fil</button>
              : data.stt && <small>{data.stats.transcribed} / {data.stats.segments} segment{data.stats.segments === 1 ? '' : 's'}</small>}
          </div>
          {transcript && <Button size="small" onClick={() => onRead(transcript)}>Lire la transcription complète</Button>}
          {!data.stt ? <Alert severity="info">Transcription vocale non configurée sur le serveur.</Alert>
            : data.stats.failed > 0 && <Alert severity="warning">{data.stats.failed} segment(s) en échec. Reprise à la fin de la prise.</Alert>}
          <div ref={feed} className="live-scroll" role="log" aria-label="Transcription de la réunion" onScroll={() => {
            const node = feed.current!;
            follow.current = !selected && node.scrollHeight - node.clientHeight - node.scrollTop < 50;
          }}>
            {!passages.length && data.stt && <p>{recording ? 'En attente des premiers mots…' : 'Lancez l’enregistrement pour afficher la transcription.'}</p>}
            {data.stats.segments > passages.filter(p => !p.author).length && <small>Passages récents et extraits cités. Le texte complet est conservé pour la fin de la prise.</small>}
            {passages.map(p => <article key={p.id} data-passage={p.id} tabIndex={-1}
              className={'live-passage' + (p.id === selected ? ' selected' : '')}>
              <small><time>{time(p.at)}</time> · {p.author ? p.author + ' · Chat' : p.microphones ? 'Pistes micro' : 'Audio mixé'}</small>
              {p.microphones && p.text && !p.failed ? p.text.split('\n').map((line, i) => {
                const speaker = /^\[Micro · ([^\]]+)\] (.*)$/u.exec(line);
                return speaker
                  ? <p key={i}><strong className="live-mic" title="Compte du micro utilisé">{speaker[1]}</strong> {speaker[2]}</p>
                  : <p key={i}>{line}</p>;
              }) : <p>{p.failed ? 'Transcription à reprendre' : p.text === null ? data.stt ? 'Transcription en cours…' : 'Audio reçu' : p.text || 'Aucune parole reconnue'}</p>}
            </article>)}
          </div>
        </section>
        <section className="live-notes">
          <div className="live-line">
            <AutoAwesomeOutlinedIcon fontSize="small" /><strong>Compte rendu</strong>
            <small aria-live="polite">{report ? "Rapport de la prise" : draft.revision ? 'Brouillon · v' + draft.revision + ' · ' + time(draft.updatedAt) : 'Brouillon'}</small>
          </div>
          <div className="live-scroll">
            {!recording && <PlaneActions callId={callId} />}
            {report ? <Report key={report.id} file={report} onRead={onRead} /> : <>
              {status && <p role="status">{status}</p>}
              {edit && recording && <form ref={form} onSubmit={event => { event.preventDefault(); void save(); }}>
                <TextField autoFocus fullWidth multiline size="small" label="Correction" value={edit.text}
                  inputProps={{ maxLength: 400 }} onChange={event => setEdit({ ...edit, text: event.target.value })} />
                {edit.section === 'actions' && <>
                  <TextField size="small" fullWidth label="Échéance" value={edit.deadline} inputProps={{ maxLength: 100 }}
                    onChange={event => setEdit({ ...edit, deadline: event.target.value })} />
                  <FormControlLabel control={<Checkbox checked={edit.claim} onChange={(_, claim) => setEdit({ ...edit, claim })} />}
                    label="Je prends cette action" />
                  {!edit.claim && <small>Le responsable restera à confirmer.</small>}
                </>}
              <small>Votre validation sera visible par les participants et protégée des révisions de l’IA.</small>
              {saveError && <Alert severity="warning">{saveError}</Alert>}
              <div><Button size="small" type="submit" variant="contained" disabled={!edit.text.trim() || saving}>Valider</Button>
                <Button size="small" disabled={saving} onClick={() => setEdit(undefined)}>Annuler</Button></div>
            </form>}
            {draft.synthese && <p className="live-summary">{draft.synthese}</p>}
            {!!draft.decisions.length && <><h4>Décisions</h4>{draft.decisions.map(item)}</>}
            {!!draft.actions.length && <><h4>Actions à suivre</h4>{draft.actions.map(item)}</>}
            {data.question && <><h4>À clarifier</h4><p>{data.question}</p><small>Répondez à @assistant dans le chat du salon.</small></>}
            </>}
          </div>
        </section>
      </div>
    </>}
  </section>;
}
