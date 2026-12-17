import { Box, LinearProgress, Typography } from '@mui/material';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from '../api';
import { transcriptionProgress, type TranscriptionStatus } from '../transcription';
import type { ChatSocket } from '../ws';

type ActiveJob = TranscriptionStatus & { name: string };
const Active = createContext<ActiveJob[]>([]);

export function TranscriptionProvider({ socket, online, children }: { socket: ChatSocket | null; online: boolean; children: ReactNode }) {
  const [jobs, setJobs] = useState<ActiveJob[]>([]);
  useEffect(() => {
    let request: AbortController | undefined;
    let timer: number | undefined;
    function refresh() {
      request?.abort();
      window.clearTimeout(timer);
      request = new AbortController();
      const { signal } = request;
      void api.activeTranscriptions(signal).then(({ jobs: active }) => {
        if (signal.aborted) return;
        setJobs(active);
        // Une seule actualisation de secours par salon, jamais une par fichier.
        if (active.length) timer = window.setTimeout(refresh, 8000);
      }).catch(() => {
        if (!signal.aborted && online) timer = window.setTimeout(refresh, 15000);
      });
    }
    const unsubscribe = socket?.onMessage((event) => {
      if (event.type === 'transcriptionsChanged') refresh();
    });
    refresh();
    return () => { unsubscribe?.(); request?.abort(); window.clearTimeout(timer); };
  }, [socket, online]);
  return <Active.Provider value={jobs}>{children}</Active.Provider>;
}

export function useTranscriptions() { return useContext(Active); }

export function TranscriptionProgress({ job, name }: { job: TranscriptionStatus; name?: string }) {
  const { percent, stage, details } = transcriptionProgress(job);
  return (
    <Box sx={{ py: 1.1, minWidth: 0, width: '100%', color: '#183638' }}>
      {name && <Typography title={name} noWrap variant="body2" sx={{ fontWeight: 650 }}>{name}</Typography>}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 1 }}>
        <Typography variant="caption" sx={{ fontWeight: 600 }}>{stage}</Typography>
        {percent !== null && <Typography variant="caption" sx={{ fontWeight: 700 }}>{percent} %</Typography>}
      </Box>
      <LinearProgress aria-label={name ? 'Transcription de ' + name : 'Transcription audio'}
        aria-valuetext={[stage, details].filter(Boolean).join(' · ')}
        variant={percent === null ? 'indeterminate' : 'determinate'} value={percent ?? undefined}
        sx={{ height: 6, my: 0.6, borderRadius: 4, bgcolor: '#d2e7e4', '& .MuiLinearProgress-bar': { bgcolor: '#00796c' } }} />
      {details && <Typography role="status" component="div" variant="caption" sx={{ fontVariantNumeric: 'tabular-nums' }}>{details}</Typography>}
    </Box>
  );
}
