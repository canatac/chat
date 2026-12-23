import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { Button, LinearProgress } from '@mui/material';
import ChecklistRoundedIcon from '@mui/icons-material/ChecklistRounded';
import { api } from '../api';
import type { ChatSocket } from '../ws';
import type { Notice } from '../plane';

const Review = lazy(() => import('./PlaneReview'));
const Setup = lazy(() => import('./PlaneSetup'));
const Plane = createContext<((callId: number | 'setup') => void) | null>(null);

export function usePlaneNotices(socket: ChatSocket | null, online: boolean) {
  const show = useContext(Plane);
  const [items, setItems] = useState<Notice[]>([]);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision(n => n + 1), []);
  useEffect(() => {
    if (!show) return;
    let timer: number | undefined;
    const unsubscribe = socket?.onMessage(event => {
      if (['planeChanged', 'agendaChanged', 'membersChanged'].includes(event.type) && !timer) {
        timer = window.setTimeout(() => { timer = undefined; reload(); }, 180);
      }
    });
    return () => { unsubscribe?.(); window.clearTimeout(timer); };
  }, [socket, reload, show]);
  useEffect(() => {
    if (!show) return;
    const c = new AbortController();
    void api.plane.notices(c.signal).then(result => { if (!c.signal.aborted) setItems(result); })
      .catch(() => { if (!c.signal.aborted) setItems([]); });
    return () => c.abort();
  }, [show, online, revision]);
  const unread = items.filter(item => !item.seen);
  const readable = unread.filter(item => !item.waiting);
  async function read(rows: Notice[]) {
    if (!rows.length) return;
    try { await api.plane.seen(rows); } finally { reload(); }
  }
  return { items, count: unread.length, readable, reload, read: (rows: Notice[]) => void read(rows).catch(() => {}),
    open: (item: Notice) => show?.(item.callId) };
}
export type PlaneFeed = ReturnType<typeof usePlaneNotices>;

export function PlaneProvider({ children, room }: { children: ReactNode; room: number | null }) {
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState<number | 'setup'>();
  useEffect(() => {
    if (!room) return;
    const c = new AbortController();
    void api.plane.status(c.signal).then(result => { if (!c.signal.aborted) setEnabled(result.enabled); }).catch(() => {});
    return () => c.abort();
  }, [room]);
  return <Plane.Provider value={enabled ? setOpen : null}>
    {children}
    <Suspense fallback={<LinearProgress />}>
      {open === 'setup' ? <Setup close={() => setOpen(undefined)} /> :
        open && <Review callId={open} close={() => setOpen(undefined)} />}
    </Suspense>
  </Plane.Provider>;
}

export default function PlaneActions({ callId }: { callId?: number | 'setup' | null }) {
  const show = useContext(Plane);
  if (!show || !callId) return null;
  return <Button size="small" sx={{ textTransform: 'none' }} startIcon={<ChecklistRoundedIcon />} onClick={() => show(callId)}>
    {callId === 'setup' ? 'Plane · Tester et relier les comptes' : 'Actions de la réunion · Plane'}
  </Button>;
}
