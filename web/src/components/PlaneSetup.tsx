import { useEffect, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress } from '@mui/material';
import { api } from '../api';
import { memberLabel, type Setup } from '../plane';
import './plane.css';

export default function PlaneSetup({ close, saved }: { close: () => void; saved?: () => void }) {
  const [config, setConfig] = useState<Setup>();
  const [links, setLinks] = useState<Record<number, string>>({});
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  async function load() {
    setWorking(true); setError(''); setConfig(undefined);
    try {
      const result = await api.plane.setup();
      setConfig(result);
      setLinks(Object.fromEntries(result.users.flatMap(u => result.links[u.id] ? [[u.id, result.links[u.id]]] : [])));
    } catch (e) { setError((e as Error).message); } finally { setWorking(false); }
  }
  useEffect(() => { void load(); }, []);
  async function save() {
    if (!config) return;
    setWorking(true); setError('');
    try { await api.plane.map(config.version, links); saved?.(); close(); }
    catch (e) { setError((e as Error).message); } finally { setWorking(false); }
  }
  return <Dialog open fullWidth maxWidth="sm" onClose={working ? undefined : close} aria-labelledby="planeSetup">
    <DialogTitle id="planeSetup">Comptes du salon et de Plane</DialogTitle>
    <DialogContent dividers className="plane">
      {working && <LinearProgress />}
      {error && <Alert severity="error">{error}</Alert>}
      {config && <>
        <Alert severity="success">Lecture vérifiée · {config.project} ({config.identifier}) · {config.backlog.name} → {config.todo.name}</Alert>
        <p>{config.suspended ? 'Les écritures dans Plane sont suspendues.' : 'La création de tickets reste à tester sur un projet de recette.'}</p>
        <p>Associez chaque membre au bon compte du projet. Les personnes sans correspondance restent sélectionnables dans le brouillon.</p>
        {!config.unassigned && <Alert severity="warning">Responsable par défaut actif ou inconnu. Les créations sans responsable sont suspendues.</Alert>}
        {config.users.map(user => <label className="pl-map" key={user.id}>
          <span>{memberLabel(config.users, user)} <small>#{user.id}</small></span>
          <select value={links[user.id] ?? ''} disabled={working} onChange={e => {
            const next = { ...links };
            if (e.target.value) next[user.id] = e.target.value;
            else delete next[user.id];
            setLinks(next);
          }}>
            <option value="">Non relié</option>
            {links[user.id] && !config.members.some(m => m.id === links[user.id]) &&
              <option disabled value={links[user.id]}>Accès retiré · à corriger</option>}
            {config.members.map(m => <option value={m.id} key={m.id} disabled={links[user.id] !== m.id && Object.values(links).includes(m.id)}>
              {m.name} · {m.id.slice(0, 8)}
            </option>)}
          </select>
        </label>)}
      </>}
    </DialogContent>
    <DialogActions sx={{ flexWrap: 'wrap' }}>
      <Button disabled={working} onClick={close}>Fermer</Button>
      <Button disabled={working} onClick={load}>Tester la connexion</Button>
      <Button disabled={working || !config} onClick={save} variant="contained">Enregistrer les liens</Button>
    </DialogActions>
  </Dialog>;
}
