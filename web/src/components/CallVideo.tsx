import FitScreenIcon from '@mui/icons-material/FitScreen';
import OpenInFullIcon from '@mui/icons-material/OpenInFull';
import ZoomInIcon from '@mui/icons-material/ZoomIn';
import ZoomOutIcon from '@mui/icons-material/ZoomOut';
import { Box, Button, IconButton, Tooltip, Typography } from '@mui/material';
import { useEffect, useRef, useState } from 'react';

export default function CallVideo({ stream, label, large = false, onExpand }: { stream: MediaStream; label: string; large?: boolean; onExpand?: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    const node = video.current;
    if (!node) return;
    node.srcObject = stream;
    setZoom(1); setPaused(false);
    void node.play().catch(() => { if (node.srcObject === stream && node.paused) setPaused(true); });
    return () => { node.srcObject = null; };
  }, [stream]);
  const reset = () => { setZoom(1); viewport.current?.scrollTo({ top: 0, left: 0 }); };
  return <Box sx={{ display: 'flex', flexDirection: 'column', height: large ? '100%' : 'auto', minHeight: 0, minWidth: 0, border: '1px solid #dce6e5', borderRadius: 2, overflow: 'hidden', bgcolor: '#111827' }}>
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, px: 1, minHeight: 40, bgcolor: '#fff', flexShrink: 0, flexWrap: 'wrap' }}>
      <Typography variant="caption" sx={{ flex: 1, minWidth: 100, fontWeight: 650 }}>{label}</Typography>
      <Tooltip title="Dézoomer"><span><IconButton size="small" aria-label={'Dézoomer ' + label} disabled={zoom <= 0.5} onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}><ZoomOutIcon /></IconButton></span></Tooltip>
      <Typography variant="caption" aria-live="polite" sx={{ minWidth: 38, textAlign: 'center' }}>{Math.round(zoom * 100)} %</Typography>
      <Tooltip title="Zoomer"><span><IconButton size="small" aria-label={'Zoomer ' + label} disabled={zoom >= 3} onClick={() => setZoom((z) => Math.min(3, z + 0.25))}><ZoomInIcon /></IconButton></span></Tooltip>
      <Tooltip title="Ajuster à la fenêtre"><IconButton size="small" aria-label={'Ajuster ' + label} onClick={reset}><FitScreenIcon /></IconButton></Tooltip>
      {onExpand && <Tooltip title="Agrandir"><IconButton size="small" aria-label={'Agrandir ' + label} onClick={onExpand}><OpenInFullIcon /></IconButton></Tooltip>}
    </Box>
    <Box ref={viewport} tabIndex={0} aria-label={'Vue de ' + label} sx={{ position: 'relative', overflow: 'auto', flex: large ? 1 : undefined, minHeight: large ? 160 : undefined, height: large ? undefined : 180, bgcolor: '#111827' }}>
      {paused && <Button onClick={() => void video.current?.play().catch(() => setPaused(true))} sx={{ color: 'white' }}>Relancer la vidéo</Button>}
      <video ref={video} autoPlay playsInline muted onPlaying={() => setPaused(false)} aria-label={label} style={{ display: 'block', width: `${zoom * 100}%`, height: `${zoom * 100}%`, maxWidth: 'none', objectFit: 'contain', margin: zoom < 1 ? 'auto' : undefined }} />
    </Box>
  </Box>;
}
