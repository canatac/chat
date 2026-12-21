import { useEffect, useState } from 'react';
import { IconButton, Popover } from '@mui/material';
import GraphicEqIcon from '@mui/icons-material/GraphicEq';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import CloseIcon from '@mui/icons-material/Close';
import { api } from '../api';
import type { CallInfo, CallStt, SttCounters } from '../types';
import type { ChatSocket } from '../ws';
import './stt-monitor.css';

function useStt(callId: number, recordingId: string | undefined, socket: ChatSocket | null) {
  const [data, setData] = useState<CallStt>();
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    let busy = false;
    let dirty = false;
    let follow = !!recordingId;
    // Un lot de micros peut déclencher de nombreuses réponses simultanées.
    // Ne jamais superposer deux lectures ni perdre le dernier changement.
    const schedule = () => {
      if (busy) { dirty = true; return; }
      timer ??= window.setTimeout(load, 250);
    };
    async function load() {
      timer = undefined;
      if (document.hidden) return;
      busy = true;
      try {
        const value = await api.calls.stt(callId, signal);
        follow = !!recordingId || !!value.usage;
        if (!signal.aborted) { setData(value); setOffline(false); }
      } catch {
        follow = true;
        if (!signal.aborted) { setData(undefined); setOffline(true); }
      } finally {
        busy = false;
        if (dirty && !signal.aborted) { dirty = false; schedule(); }
      }
    }
    const off = socket?.onMessage(event => {
      if (event.type === 'callSttChanged' && event.callId === callId) schedule();
    });
    const recovery = window.setInterval(() => { if (follow || !socket?.isOpen()) schedule(); }, 15000);
    document.addEventListener('visibilitychange', schedule);
    void load();
    return () => {
      controller.abort();
      off?.();
      window.clearTimeout(timer);
      window.clearInterval(recovery);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [callId, recordingId, socket]);
  // Au démarrage, ne jamais afficher le montant de la prise précédente.
  return { data: !recordingId || data?.usage?.recordingId === recordingId ? data : undefined, offline };
}

const decimal = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
function audio(c: SttCounters) {
  if (c.missingDuration) return 'Durée incomplète';
  const tenths = Math.round(c.seconds * 10);
  return (tenths >= 600 ? Math.floor(tenths / 600) + ' min ' : '') + decimal.format(tenths % 600 / 10) + ' s';
}
const volume = (bytes: number) => bytes >= 1048576 ? decimal.format(bytes / 1048576) + ' Mio' : decimal.format(bytes / 1024) + ' Kio';
const sends = (n: number) => n + (n > 1 ? ' envois' : ' envoi');

function Attempts({ count }: { count: SttCounters }) {
  return <>
    {count.running > 0 && <span className="stt-running">{count.running} en cours</span>}
    {count.failed > 0 && <span className="stt-error">{count.failed} échec{count.failed > 1 ? 's' : ''}</span>}
  </>;
}

export default function SttMonitor({ call, socket }: { call: CallInfo; socket: ChatSocket | null }) {
  const rec = call.recording;
  const { data, offline } = useStt(call.id, rec?.id, socket);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  if (!rec && !data?.usage?.total.sent && !offline) return null;
  const usage = data?.usage;
  if (!data || !usage || !data.configured) return <div className="stt-strip" role="status">
    {offline ? 'Suivi STT interrompu. Reconnexion…' : !data || !usage ? 'Connexion au suivi STT…' : 'Transcription STT non configurée'}
  </div>;

  const { total, streams } = usage;
  const waiting = rec?.mode === 'server' ? call.participants.filter(p => !streams.some(row => row.microphone === p.id)) : [];
  const cost = data.rateUsdPerMinute === null && !total.completed ? 'Tarif non renseigné'
    : total.costUsd === null ? total.costLabel : 'Coût estimé · ' + total.costLabel;
  return <>
    <button className="stt-strip" type="button" aria-expanded={!!anchor} aria-haspopup="dialog" onClick={e => setAnchor(e.currentTarget)}>
      <strong><GraphicEqIcon fontSize="small" /> Suivi STT</strong>
      {!rec && <span>Dernière prise</span>}
      {total.sent ? <>
        <span>{sends(total.sent)}</span>
        {total.completed > 0 && <span>{total.missingDuration ? 'Durée incomplète' : audio(total) + ' d’audio'}</span>}
        <Attempts count={total} />
      </> : <span>En attente du premier envoi</span>}
      <strong className="stt-price">{cost}</strong>
      <ExpandMoreIcon fontSize="small" />
    </button>
    <Popover open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)}
      container={document.fullscreenElement ?? document.body} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      transformOrigin={{ vertical: 'top', horizontal: 'center' }}
      slotProps={{ paper: { role: 'dialog', 'aria-label': 'Flux de transcription', sx: { borderRadius: 3 } } }}>
      <div className="stt-detail">
        <header><strong>Flux de transcription</strong>
          <IconButton size="small" aria-label="Fermer le suivi STT" onClick={() => setAnchor(null)}><CloseIcon fontSize="small" /></IconButton>
        </header>
        <div className="stt-row">
          <strong>{rec ? 'Prise en cours' : 'Dernière prise'}</strong>
          <strong>{cost}</strong>
          <small>{total.completed} sur {total.sent} transcrit{total.sent > 1 ? 's' : ''} · {volume(total.bytes)}
            {!total.missingDuration && ' · ' + audio(total) + ' d’audio cumulé'}</small>
        </div>
        {streams.map(row => <div key={row.microphone} className="stt-row">
          <strong>{row.name}</strong><span>{row.completed ? row.costLabel : '—'}</span>
          <small>{sends(row.sent)} · {volume(row.bytes)} · {audio(row)} · {row.completed} transcrit{row.completed > 1 ? 's' : ''}
            <Attempts count={row} /></small>
        </div>)}
        {waiting.map(p => <div key={p.id} className="stt-row"><strong>{p.name}</strong><span>Aucun envoi</span></div>)}
        <p>{data.rateUsdPerMinute === null ? 'Aucun tarif STT configuré.'
          : 'Tarif actuel de ' + data.rateUsdPerMinute.toLocaleString('fr-FR', { maximumFractionDigits: 8 }) + ' USD par minute audio.'}
          {' '}Les durées des micros s’additionnent, même quand les voix se chevauchent.</p>
        <p>Le volume inclut toutes les tentatives. Seuls les envois transcrits entrent dans le coût estimé, hors génération du compte rendu et minimums de facturation.</p>
      </div>
    </Popover>
  </>;
}
