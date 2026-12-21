import GraphicEqIcon from '@mui/icons-material/GraphicEq';
import SttMonitor from './SttMonitor';
import MeetingLive from './MeetingLive';
import ChatOutlinedIcon from '@mui/icons-material/ChatOutlined';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import FullscreenExitIcon from '@mui/icons-material/FullscreenExit';
import CallEndIcon from '@mui/icons-material/CallEnd';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import GroupOutlinedIcon from '@mui/icons-material/GroupOutlined';
import MicIcon from '@mui/icons-material/Mic';
import MicOffIcon from '@mui/icons-material/MicOff';
import PhoneIcon from '@mui/icons-material/Phone';
import ScreenShareIcon from '@mui/icons-material/ScreenShare';
import SoundIcon from '@mui/icons-material/VolumeUp';
import StopIcon from '@mui/icons-material/Stop';
import StopScreenShareIcon from '@mui/icons-material/StopScreenShare';
import VideocamIcon from '@mui/icons-material/Videocam';
import VideocamOffIcon from '@mui/icons-material/VideocamOff';
import {
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Switch,
  IconButton,
  Link,
  Snackbar,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { useCallback, useEffect, useRef, useState, useMemo, type ReactNode } from 'react';
import { api } from '../api';
import type { CallInfo, Meeting, MeetingArtifact, User } from '../types';
import { CallSession, loadIceServers, type VideoSource } from '../webrtc';
import type { ChatSocket } from '../ws';
import CallVideo from './CallVideo';
import { RecordingUpload, type RecordingProgress } from '../recordingUpload';
import MeetingParticipantsDialog from './MeetingParticipantsDialog';
import { CallAudioPlayback, type PeerAudioIssue } from '../callAudioPlayback';
import { callCapabilities, mediaError as normalizeMediaError, requireCallSupport } from '../callCapabilities';
import RemoteCallAudio from './RemoteCallAudio';
import RecentRecordings from './RecentRecordings';

interface Props {
  open: boolean;
  onClose: () => void;
  user: User;
  users: User[];
  socket: ChatSocket | null;
  call: CallInfo | null;
  requestedMeeting?: Meeting;
  agendaRevision: number;
  onRead: (file: MeetingArtifact) => void;
  onCallChange: (call: CallInfo | null) => void;
  bell: ReactNode;
  chat: (visible: boolean, onRetract: () => void) => ReactNode;
}

interface PeerAudio {
  peerId: number;
  stream: MediaStream;
}

interface PeerVideo {
  source?: VideoSource;
  peerId: number;
  track: MediaStreamTrack;
  key: string;
  stream: MediaStream;
}

type RecStatus = 'idle' | 'recording' | 'uploading' | 'done' | 'error';

export default function CallDialog({ open, onClose, user, users, socket, call, requestedMeeting, agendaRevision, onRead, onCallChange, bell, chat }: Props) {
  const [title, setTitle] = useState('');
  const [joined, setJoined] = useState(false);
  const [muted, setMuted] = useState(false);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [videoStream, setVideoStream] = useState<MediaStream | null>(null);
  const [capturing, setCapturing] = useState<VideoSource | null>(null);
  const sharing = !!screenStream;
  const camera = !!videoStream;
  const [peerAudios, setPeerAudios] = useState<PeerAudio[]>([]);
  const [peerVideos, setPeerVideos] = useState<PeerVideo[]>([]);
  const [peerStates, setPeerStates] = useState<Record<number, string>>({});
  const [audioIssues, setAudioIssues] = useState<PeerAudioIssue[]>([]);
  const [playback] = useState(() => new CallAudioPlayback(setAudioIssues));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [audioCheck, setAudioCheck] = useState<string | null>(null);
  const [recStatus, setRecStatus] = useState<RecStatus>('idle');
  const [meetingDetails, setMeetingDetails] = useState<Meeting>();
  const [managingParticipants, setManagingParticipants] = useState(false);
  const [chatOpen, setChatOpen] = useState(() => window.innerWidth >= 900);
  const desktop = useMediaQuery('(min-width:900px)');
  const [liveOpen, setLiveOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // null suit le premier écran reçu. La mosaïque reste un choix explicite.
  const [focusedVideo, setFocusedVideo] = useState<string | null>(null);
  const [previewShare, setPreviewShare] = useState(false);
  const [recordingProgress, setRecordingProgress] = useState<RecordingProgress>({ saved: 0, queuedBytes: 0, transcribed: 0 });
  const paper = useRef<HTMLDivElement>(null);
  const wasNativeFullscreen = useRef(false);
  const uploadRef = useRef<RecordingUpload | null>(null);
  const startedTakeRef = useRef<string | null>(null);
  const sessionRef = useRef<CallSession | null>(null);
  const joining = useRef<{ callId: number; signals: { from: number; data: unknown }[] } | null>(null);
  const localRecordingIdRef = useRef<string | null>(null);
  const removalVersion = useRef(0);

  const rec = call?.recording ?? null;
  const serverTake = rec?.mode === 'server' ? rec.id : null;
  const [micIssue, setMicIssue] = useState<string | null>(null);
  const [micRetry, setMicRetry] = useState(0);
  const missing = serverTake ? call?.participants.filter(p => !rec?.microphones?.includes(p.id)) ?? [] : [];
  useEffect(() => {
    setMicIssue(null);
    const session = sessionRef.current;
    if (joined && serverTake && session && session.callId === call?.id) {
      setNote(null);
      setRecStatus('idle');
      return session.relay(serverTake, setMicIssue);
    }
  }, [joined, call?.id, serverTake, micRetry]);
  const meetingId = requestedMeeting?.id ?? call?.meetingId;
  const meeting = meetingDetails?.id === meetingId ? meetingDetails : requestedMeeting;
  const report = meeting?.artifacts.find(({ kind }) => kind === 'report');
  const differentCall = !!(requestedMeeting && call && requestedMeeting.id !== call.meetingId);
  const visibleCall = differentCall ? null : call;
  const canUse = !meetingId || meeting?.canEnter;

  useEffect(() => {
    if (!uploadRef.current || recStatus === 'idle' || recStatus === 'done') return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [recStatus]);

  useEffect(() => {
    if (!open || !meetingId) return;
    const request = new AbortController();
    void api.agenda.get(meetingId, request.signal).then(({ meeting }) => {
      if (!request.signal.aborted) setMeetingDetails(meeting);
    }).catch(() => {});
    return () => request.abort();
  }, [open, meetingId, agendaRevision]);

  const enterSession = useCallback(
    (callInfo: CallInfo, stream: MediaStream) => {
      if (!socket) return;
      const session = new CallSession(socket, user.id, callInfo.id, {
        onAudioTrack: (peerId, _track, stream) =>
          setPeerAudios((prev) => [...prev.filter((p) => p.peerId !== peerId), { peerId, stream }]),
        onLocalVideo: (source, stream) => {
          if (sessionRef.current !== session) return;
          if (source === 'screen') { setScreenStream(stream); setPreviewShare(false); }
          else setVideoStream(stream);
        },
        onVideoTrack: (peerId, track, stream, source) =>
          setPeerVideos((previous) => {
            const key = peerId + '-' + track.id;
            const old = previous.find((item) => item.key === key);
            if (old?.stream === stream && old.source === source) return previous;
            const next = { peerId, track, key, stream, source };
            return old ? previous.map((item) => item === old ? next : item) : [...previous, next];
          }),
        onVideoRemoved: (peerId, track) =>
          setPeerVideos((prev) => prev.filter((p) => p.peerId !== peerId || p.track !== track)),
        onPeerRemoved: (peerId) => {
          setPeerAudios((prev) => prev.filter((p) => p.peerId !== peerId));
          setPeerVideos((prev) => prev.filter((p) => p.peerId !== peerId));
          setPeerStates((prev) => {
            const next = { ...prev };
            delete next[peerId];
            return next;
          });
        },
        onPeerState: (peerId, state) =>
          setPeerStates((prev) => ({ ...prev, [peerId]: state })),
      });
      session.attachLocalStream(stream);
      sessionRef.current = session;
      setJoined(true);
      session.syncPeers(callInfo.participants);
      if (joining.current?.callId === callInfo.id) {
        for (const { from, data } of joining.current.signals) {
          if (session.hasPeer(from)) void session.handleSignal(from, data);
        }
      }
    },
    [socket, user.id],
  );

  const startOrJoin = useCallback(
    async (isStart: boolean) => {
      if (!socket || differentCall || !canUse) return;
      setBusy(true);
      setError(null);
      const version = removalVersion.current;
      let stream: MediaStream | undefined;
      try {
        requireCallSupport();
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        await loadIceServers();
        // Le serveur peut diffuser la présence avant que la réponse HTTP de join n'arrive.
        joining.current = !isStart && call ? { callId: call.id, signals: [] } : null;
        const result = isStart ? await api.calls.start(meeting?.title ?? title.trim(), meetingId ?? undefined)
          : await api.calls.join(call?.id, meetingId ?? undefined);
        if (version !== removalVersion.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        onCallChange(result.call);
        enterSession(result.call, stream);
      } catch (err) {
        stream?.getTracks().forEach((track) => track.stop());
        setError(normalizeMediaError(err).message);
      } finally {
        joining.current = null;
        setBusy(false);
      }
    },
    [socket, differentCall, canUse, meeting, meetingId, title, call?.id, enterSession, onCallChange],
  );

  const completeUpload = useCallback(async (upload: RecordingUpload) => {
    setRecStatus('uploading');
    setError(null);
    try {
      const result = await upload.finish();
      setRecStatus('done'); setError(null);
      setNote(result.transcriptPending
        ? 'Audio sauvegardé. Retrouvez la transcription dans les documents dès la fin du traitement. Vous pouvez aussi demander un compte rendu depuis l’enregistrement.'
        : 'Audio sauvegardé dans les documents. Configurer le STT pour obtenir la transcription.');
    } catch (error) {
      setRecStatus('error');
      setError(error instanceof Error && !(error instanceof TypeError) ? error.message : 'Envoi interrompu. Gardez cet onglet ouvert et réessayez.');
    }
  }, []);

  const finalizeRecording = useCallback((session: CallSession) => {
    if (!localRecordingIdRef.current || !session.isRecording()) return false;
    localRecordingIdRef.current = null;
    const upload = uploadRef.current;
    setRecStatus('uploading');
    session.stopRecordingWith(() => { if (upload) void completeUpload(upload); });
    return true;
  }, [completeUpload]);

  const closeSession = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    sessionRef.current = null;
    const sending = finalizeRecording(session);
    session.leave();
    playback.clear();
    setJoined(false);
    setLiveOpen(false);
    setMuted(false);
    setPeerAudios([]);
    setPeerVideos([]);
    setPeerStates({});
    setAudioCheck(null);
    setScreenStream(null); setVideoStream(null); setCapturing(null);
    setFocusedVideo(null);
    if (paper.current && document.fullscreenElement === paper.current) void document.exitFullscreen().catch(() => {});
    setExpanded(false);
    if (!sending) setRecStatus((status) => ['uploading', 'error', 'done'].includes(status) ? status : 'idle');
  }, [finalizeRecording, playback]);

  useEffect(() => {
    return socket?.onMessage((event) => {
      const session = sessionRef.current;
      if (event.type === 'callTranscript' && event.recordingId && event.recordingId === uploadRef.current?.recordingId
        && typeof event.transcribed === 'number' && typeof event.failed === 'number') {
        uploadRef.current.updateTranscript(event.transcribed, event.failed);
      } else if (event.type === 'callParticipantRemoved') {
        removalVersion.current++;
        if (session?.callId === event.callId || !session) {
          closeSession();
          setError('Tu as été retiré de l’appel.');
        }
      } else if (session && event.type === 'signal' && typeof event.from === 'number'
        && (event.callId == null || event.callId === session.callId)) {
        void session.handleSignal(event.from, event.data);
      } else if (!session && event.type === 'signal' && typeof event.from === 'number' && joining.current
        && event.callId === joining.current.callId && joining.current.signals.length < 128) {
        joining.current.signals.push({ from: event.from, data: event.data });
      }
    });
  }, [socket, closeSession]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!session || !joined) return;
    if (!call || session.callId !== call.id || !call.participants.some(({ id }) => id === user.id)) {
      closeSession();
      return;
    }
    session.syncPeers(call.participants);
  }, [call, joined, user.id, closeSession]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!session || !joined || call?.id !== session.callId) return;
    const recNow = call.recording;
    if (!recNow) {
      finalizeRecording(session);
    } else if (recNow.mode !== 'server' && recNow.startedBy.id === user.id && startedTakeRef.current !== recNow.id) {
      try {
        startedTakeRef.current = recNow.id;
        const upload = new RecordingUpload(session.callId, recNow.id, setRecordingProgress, (message) => {
          setError(message); setRecStatus('error');
          if (session.isRecording()) {
            finalizeRecording(session);
            void api.calls.recordingStop(session.callId, recNow.id).then(({ call }) => onCallChange(call)).catch(() => {});
          }
        });
        uploadRef.current = upload;
        setRecordingProgress({ saved: 0, queuedBytes: 0, transcribed: 0 });
        session.startRecording((blob) => upload.push(blob), recNow.segmentSeconds);
        localRecordingIdRef.current = recNow.id;
        setNote(null); setRecStatus('recording');
      } catch (err) {
        uploadRef.current = null;
        setError(err instanceof Error ? err.message : 'Enregistrement impossible.');
        setRecStatus('error');
        void api.calls.recordingStop(session.callId, recNow.id).then(({ call }) => onCallChange(call)).catch(() => {});
      }
    }
  }, [call, joined, user.id, finalizeRecording, onCallChange]);

  useEffect(() => {
    return () => {
      if (sessionRef.current) { finalizeRecording(sessionRef.current); sessionRef.current.leave(); }
      sessionRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!joined) return;
    const activate = () => playback.retryInterrupted();
    const returned = () => { if (document.visibilityState === 'visible') activate(); };
    window.addEventListener('click', activate, true); window.addEventListener('keydown', activate, true);
    document.addEventListener('visibilitychange', returned);
    return () => { window.removeEventListener('click', activate, true); window.removeEventListener('keydown', activate, true); document.removeEventListener('visibilitychange', returned); };
  }, [joined, playback]);

  const leave = async () => {
    const id = sessionRef.current?.callId ?? call?.id;
    closeSession();
    try {
      const r = await api.calls.leave(id);
      onCallChange(r.call);
    } catch {
      // ignore
    }
  };

  const endCall = async () => {
    closeSession();
    try {
      await api.calls.end(visibleCall?.id);
      onCallChange(null);
    } catch {
      // ignore
    }
  };

  const toggleMute = () => {
    const next = !muted;
    sessionRef.current?.setMuted(next);
    setMuted(next);
  };

  const toggleVideo = async (source: VideoSource) => {
    const session = sessionRef.current;
    if (!session) return;
    setError(null);
    if (source === 'screen' ? sharing : camera) { session.stopVideo(source); return; }
    if (capturing) return;
    setCapturing(source);
    try { await session.startVideo(source); }
    catch (err) {
      if (sessionRef.current !== session) return;
      if (source === 'screen' && err instanceof DOMException) {
        setError(err.name === 'NotAllowedError' || err.name === 'AbortError'
          ? 'Partage d’écran annulé ou refusé. Pour réessayer, sélectionnez un écran ou une fenêtre et autorisez le partage.'
          : 'Impossible de capturer cet écran. Vérifiez les autorisations de partage du navigateur et du système.');
      } else setError(normalizeMediaError(err).message);
    } finally { if (sessionRef.current === session) setCapturing(null); }
  };

  const toggleRecord = () => {
    if (!call) return;
    setError(null);
    if (rec) {
      api.calls
        .recordingStop(call.id, rec.id)
        .then((r) => onCallChange(r.call))
        .catch((e) => setError(e instanceof Error ? e.message : 'Erreur'));
    } else {
      if (uploadRef.current && ['uploading', 'error'].includes(recStatus)) { setError('Terminer ou réessayer l’envoi de la prise précédente avant un nouvel enregistrement.'); return; }
      if (typeof AudioWorkletNode === 'undefined' && typeof MediaRecorder === 'undefined') {
        setError('L’enregistrement audio n’est pas disponible dans ce navigateur. Utilise une version récente de Safari, Chrome, Edge ou Firefox.');
        return;
      }
      api.calls
        .recordingStart(call.id)
        .then((r) => onCallChange(r.call))
        .catch((e) => setError(e instanceof Error ? e.message : 'Erreur'));
    }
  };


  const videos = useMemo(() => [
    ...(camera && videoStream ? [{ key: 'local-camera', stream: videoStream, label: 'Votre caméra' }] : []),
    ...(sharing && previewShare && screenStream ? [{ key: 'local-screen', stream: screenStream, label: 'Votre écran partagé' }] : []),
    ...peerVideos.filter((video) => video.track.readyState !== 'ended').map((video) => ({ key: video.key, stream: video.stream, remoteScreen: video.source === 'screen',
      label: (video.source === 'screen' ? 'Écran de ' : video.source === 'camera' ? 'Caméra de ' : 'Vidéo de ') + (users.find((member) => member.id === video.peerId)?.name ?? video.peerId) })),
  ], [camera, videoStream, sharing, screenStream, previewShare, peerVideos, users]);
  const remoteScreens = videos.filter((v) => 'remoteScreen' in v && v.remoteScreen);
  const selectedVideo = focusedVideo === 'mosaic' ? undefined
    : videos.find((v) => v.key === focusedVideo) ?? remoteScreens[0];
  const previousSelection = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (focusedVideo === 'mosaic' ? !remoteScreens.length : focusedVideo && focusedVideo !== selectedVideo?.key) {
      setFocusedVideo(null);
    }
    if (previousSelection.current && !selectedVideo && focusedVideo !== 'mosaic') {
      if (paper.current && document.fullscreenElement === paper.current) void document.exitFullscreen().catch(() => {});
      setExpanded(false);
    }
    previousSelection.current = selectedVideo?.key;
  }, [focusedVideo, selectedVideo?.key, remoteScreens.length]);

  useEffect(() => {
    const changed = () => {
      const native = document.fullscreenElement === paper.current;
      if (wasNativeFullscreen.current && !native) setExpanded(false);
      wasNativeFullscreen.current = native;
    };
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  const toggleFullscreen = async () => {
    if (expanded) {
      if (paper.current && document.fullscreenElement === paper.current) await document.exitFullscreen().catch(() => {});
      setExpanded(false);
    } else {
      setExpanded(true);
      // L'appel direct depuis le clic conserve l'activation requise du navigateur.
      await paper.current?.requestFullscreen?.().catch(() => {});
    }
  };
  const closeDialog = () => {
    if (paper.current && document.fullscreenElement === paper.current) void document.exitFullscreen().catch(() => {});
    setExpanded(false); onClose();
  };

  // En audio le direct occupe la place libre sous les commandes. Avec la
  // vidéo, il partage le volet latéral avec le chat, sans masquer le flux.
  const sidePanel = !desktop || sharing || videos.length > 0;
  const showLive = joined && liveOpen && !!visibleCall;
  const showChat = joined && chatOpen && (!showLive || !sidePanel);
  useEffect(() => {
    if (joined && rec && desktop && !sidePanel) setLiveOpen(true);
  }, [joined, rec?.id]);

  const recChip = () => {
    if (rec) {
      if (serverTake) return <Tooltip title={'Enregistrement sur le serveur lancé par ' + rec.startedBy.name}>
        <Chip size="small" role="status" color="error"
          label={`REC serveur · ${rec.microphones?.length ?? 0}/${call?.participants.length} micros${muted ? ' · Muet' : ''}`} />
      </Tooltip>;
      const current = rec.id === uploadRef.current?.recordingId;
      const { saved, transcribed, failed } = recordingProgress;
      const status = current && saved ? ' · ' + saved + (saved === 1 ? ' segment' : ' segments')
        + (transcribed ? ' · ' + transcribed + (transcribed === 1 ? ' transcrit' : ' transcrits') : '')
        + (failed ? ' · ' + failed + ' à reprendre' : '') : '';
      return <Chip size="small" color="error" label={'REC — ' + rec.startedBy.name + status} />;
    }
    if (recStatus === 'uploading') return <Chip size="small" color="warning" label="Envoi en cours…" />;
    if (recStatus === 'done') return <Chip size="small" color="success" label="Déposé ✓" />;
    if (recStatus === 'error') return <Chip size="small" color="error" label="Échec" />;
    return null;
  };

  return (
    <>
    {!open && uploadRef.current && (recStatus === 'uploading' || recStatus === 'error') && (
      <Snackbar open>
        <Alert severity={recStatus === 'uploading' ? 'info' : 'error'}
          action={recStatus === 'error' && <Button color="inherit" onClick={() => void completeUpload(uploadRef.current!)}>Réessayer</Button>}>
          {recStatus === 'uploading' ? 'Enregistrement en cours de sauvegarde. Gardez cet onglet ouvert.'
            : 'Échec de l’envoi audio. Gardez cet onglet ouvert et réessayez.'}
        </Alert>
      </Snackbar>
    )}
    {peerAudios.map((pa) => <RemoteCallAudio key={pa.peerId} peerId={pa.peerId} stream={pa.stream} playback={playback} />)}
    <Dialog open={open} onClose={closeDialog} fullWidth maxWidth={joined ? "xl" : "md"} fullScreen={expanded} keepMounted
      slotProps={{ paper: { ref: paper, sx: { m: expanded ? 0 : { xs: 1, sm: 3 }, width: expanded ? '100%' : { xs: 'calc(100% - 16px)', sm: '100%' }, height: joined ? expanded ? '100dvh' : 'calc(100dvh - 48px)' : undefined, maxHeight: expanded ? '100dvh' : undefined } } }}>
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, overflowWrap: 'anywhere' }}>
        <PhoneIcon color="primary" sx={{ display: { xs: joined ? "none" : "block", sm: "block" } }} />
        <Typography component="span" noWrap title={visibleCall?.title} sx={{ flex: 1, minWidth: 0, fontWeight: 700 }}>{visibleCall ? `Appel en cours${visibleCall.title ? ` — ${visibleCall.title}` : ''}` : meeting?.title ?? "Appel d'équipe"}</Typography>
        {open && bell}
        {joined && <>
          <Button size="small" variant={showLive ? 'contained' : 'outlined'} startIcon={<GraphicEqIcon />}
            aria-label="Réunion en direct" aria-expanded={showLive} aria-controls="call-live"
            sx={{ textTransform: 'none', minHeight: 36 }} onClick={() => setLiveOpen(value => !value)}>Direct</Button>
          <Tooltip title={showChat ? 'Rétracter le chat' : 'Afficher le chat'}><IconButton aria-label={showChat ? 'Rétracter le chat' : 'Afficher le chat'} aria-expanded={showChat} aria-controls="call-discussion" onClick={() => {
            if (sidePanel) setLiveOpen(false);
            setChatOpen(!showChat);
          }}><ChatOutlinedIcon /></IconButton></Tooltip>
          <Tooltip title={expanded ? 'Quitter le plein écran' : 'Plein écran'}><IconButton aria-label={expanded ? 'Quitter le plein écran' : 'Plein écran'} onClick={() => void toggleFullscreen()}>{expanded ? <FullscreenExitIcon /> : <FullscreenIcon />}</IconButton></Tooltip>
        </>}
      </DialogTitle>
      {open && joined && visibleCall && <SttMonitor key={visibleCall.id} call={visibleCall} socket={socket} />}
      <DialogContent dividers sx={{ p: 0, display: 'grid', position: 'relative', minHeight: 0,
        gridTemplateColumns: !desktop ? 'minmax(0, 1fr)' : showLive && sidePanel ? 'minmax(0, 1fr) clamp(360px, 42%, 650px)'
          : showChat ? 'minmax(0, 1fr) 380px' : 'minmax(0, 1fr)',
        gridTemplateRows: showLive && !sidePanel ? 'auto minmax(0, 1fr)' : 'minmax(0, 1fr)' }}>
      <Box sx={{ p: { xs: 1, sm: 2 }, overflowY: 'auto', minWidth: 0, minHeight: 0,
        maxHeight: showLive && !sidePanel ? '36dvh' : undefined, display: 'flex', flexDirection: 'column' }}>
        {visibleCall && serverTake && !joined && <Alert severity="info" sx={{ mb: 1 }}>
          Enregistrement en cours. En rejoignant l’appel, votre micro sera enregistré séparément sous votre nom.
        </Alert>}
        {joined && serverTake && (micIssue || missing.length > 0) && <Alert severity="warning" sx={{ mb: 1 }}
          action={micIssue ? <Button color="inherit" size="small" onClick={() => {
            sessionRef.current?.resumeMicrophone();
            setMicRetry(n => n + 1);
          }}>Activer ma piste</Button> : undefined}>
          {micIssue || `Piste en attente de ${missing.map(p => p.name).join(', ')}. ${(rec?.microphones?.length ?? 0) >= (rec?.microphoneLimit ?? Infinity)
            ? 'Limite de micros atteinte.' : 'Si cela persiste, vérifiez le micro et la connexion de ces participants.'}`}
        </Alert>}
        {joined && rec && !serverTake && <Alert severity="info" sx={{ mb: 1 }}>
          Enregistrement dans le navigateur de {rec.startedBy.name}. Son onglet doit rester ouvert jusqu’au dépôt.
        </Alert>}
        {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}
        {recStatus === 'uploading' && <Alert severity="info" role="status" sx={{ mb: 1 }}>
          Sauvegarde de l’enregistrement en cours. Gardez cet onglet ouvert jusqu’à la confirmation.
        </Alert>}
        {recStatus === 'error' && uploadRef.current && <Button onClick={() => void completeUpload(uploadRef.current!)}>Réessayer l’envoi de l’enregistrement</Button>}
        {note && <Alert severity="success" sx={{ mb: 1 }}>{note}</Alert>}
        {meeting && (
          <Box sx={{ mb: 2 }}>
            <Typography variant="body2">Durée prévue · {meeting.durationMinutes} min</Typography>
            {meeting.agenda && <Typography sx={{ mt: 0.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{meeting.agenda}</Typography>}
            {report && <Link component="button" type="button" sx={{ mt: 0.75 }} onClick={() => onRead(report)}>Lire le compte rendu</Link>}
            {meeting.canManageParticipants && (
              <Box sx={{ mt: 0.75 }}><Button startIcon={<GroupOutlinedIcon />} sx={{ minHeight: 44 }}
                onClick={() => setManagingParticipants(true)}>Gérer les participants</Button></Box>
            )}
          </Box>
        )}
        {differentCall && <Alert severity="info">Un autre appel est déjà en cours dans ce salon.</Alert>}
        {!differentCall && meeting && !meeting.canEnter && <Alert severity="info">Cet appel est réservé aux participants invités.</Alert>}
        {!differentCall && audioIssues.length > 0 && joined && (
          <Alert
            severity="warning"
            sx={{ mb: 1 }}
            action={
              <Button color="inherit" size="small" startIcon={<SoundIcon />} onClick={() => void playback.resumeAll()}>
                Activer le son
              </Button>
            }
          >
            {audioIssues.some((item) => item.issue === 'blocked') ? 'Le navigateur bloque la lecture sonore. Clique sur « Activer le son ».' : 'La lecture du son a été interrompue. Clique sur « Activer le son » pour la reprendre.'}
          </Alert>
        )}
        {!call && canUse && (
          <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, gap: 1, alignItems: { xs: 'stretch', sm: 'center' } }}>
            {!meeting && <TextField
              size="small"
              fullWidth
              label="Titre de l'appel (optionnel)"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />}
            <Button variant="contained" startIcon={<PhoneIcon />} onClick={() => void startOrJoin(true)} disabled={busy}>
              Démarrer l'appel
            </Button>
          </Box>
        )}
        {visibleCall && (
          <>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mb: 2, alignItems: 'center' }}>
              {visibleCall.participants.map((p) => (
                <Chip
                  key={p.id}
                  avatar={<Avatar>{p.name.slice(0, 1).toUpperCase()}</Avatar>}
                  label={p.name}
                  color={p.id === visibleCall.startedBy.id ? 'primary' : 'default'}
                  size="small"
                />
              ))}
              {Object.entries(peerStates)
                .filter(([, st]) => st === 'failed' || st === 'disconnected')
                .map(([peerId, st]) => (
                  <Chip key={`st-${peerId}`} size="small" color="warning" label={`pair ${peerId}: ${st}`} />
                ))}
            </Box>
            {!joined && canUse && (
              <Button variant="contained" startIcon={<PhoneIcon />} onClick={() => void startOrJoin(false)} disabled={busy}>
                Rejoindre l'appel
              </Button>
            )}
            {joined && (
              <>
                {sharing && <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, mb: 1 }}>
                  <Typography variant="body2">Vous partagez votre écran.</Typography>
                  <Button size="small" onClick={() => setPreviewShare((shown) => !shown)}>
                    {previewShare ? 'Masquer mon aperçu' : 'Afficher mon aperçu'}
                  </Button>
                </Box>}
                {selectedVideo ? <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 260, mb: 1 }}>
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                    {(videos.length > 1 || focusedVideo !== null) && <Button size="small" onClick={() => setFocusedVideo('mosaic')}>Retour à la mosaïque</Button>}
                    {remoteScreens.filter((v) => v.key !== selectedVideo.key).map((v) =>
                      <Button key={v.key} size="small" onClick={() => setFocusedVideo(v.key)}>Voir {v.label}</Button>)}
                  </Box>
                  <CallVideo key={selectedVideo.key} stream={selectedVideo.stream} label={selectedVideo.label} large />
                </Box> : <Box sx={{ display: showLive && !sidePanel ? 'none' : 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))', gap: 1, mb: 2 }}>
                  {videos.map((video) => <CallVideo key={video.key} stream={video.stream} label={video.label} onExpand={() => setFocusedVideo(video.key)} />)}
                  {!videos.length && <Alert severity="info">{sharing
                    ? 'Aperçu masqué pour éviter de répéter la fenêtre partagée. Les participants voient toujours votre écran.'
                    : 'Appel audio en cours. Le chat reste disponible à droite.'}</Alert>}
                </Box>}
                <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
                  <Button size="small" startIcon={<SoundIcon />} onClick={() => {
                    const session = sessionRef.current;
                    if (!session) return;
                    void session.audioDiagnostics().then((result) => {
                      if (sessionRef.current !== session) return;
                      setAudioCheck(audioIssues.length ? 'La lecture du son est bloquée ou interrompue : clique sur « Activer le son ».'
                        : !result.peers ? 'Aucun autre participant n’a encore rejoint la liaison audio.'
                        : !result.connected ? 'La liaison audio réseau n’est pas établie. Vérifie ta connexion ; si cela persiste, l’administrateur doit vérifier le relais réseau de l’appel.'
                        : !result.measured ? 'Le navigateur ne fournit pas le diagnostic de réception. Vérifie le volume et la sortie audio dans les réglages du système.'
                        : result.receivedBytes > 0 ? 'Des données audio ont été reçues. Si tu n’entends rien, vérifie le volume, le son de l’onglet et la sortie audio choisie dans les réglages du système.'
                        : 'La connexion est établie, mais aucune donnée audio n’a encore été reçue. Vérifie le microphone de ton interlocuteur.');
                    });
                  }}>Vérifier le son</Button>
                  <Tooltip title={muted ? 'Activer le micro' : 'Couper le micro'}>
                    <IconButton color={muted ? 'error' : 'primary'} onClick={toggleMute}>
                      {muted ? <MicOffIcon /> : <MicIcon />}
                    </IconButton>
                  </Tooltip>
                  <Tooltip title={camera ? 'Éteindre la caméra' : 'Activer la caméra'}>
                    <IconButton color={camera ? 'error' : 'primary'} disabled={!camera && !!capturing} onClick={() => void toggleVideo('camera')}>
                      {camera ? <VideocamOffIcon /> : <VideocamIcon />}
                    </IconButton>
                  </Tooltip>
                  <Tooltip title={!callCapabilities().screen ? 'Partage d’écran indisponible dans ce navigateur' : sharing ? "Arrêter le partage d'écran" : 'Partager mon écran'}>
                    <span><IconButton aria-label={sharing ? "Arrêter le partage d'écran" : 'Partager mon écran'}
                      disabled={!sharing && (!callCapabilities().screen || !!capturing)} color={sharing ? 'error' : 'primary'} onClick={() => void toggleVideo('screen')}>
                      {sharing ? <StopScreenShareIcon /> : <ScreenShareIcon />}
                    </IconButton></span>
                  </Tooltip>
                  <Tooltip title={rec ? "Arrêter l'enregistrement (partagé)" : "Enregistrer l'appel (partagé)"}>
                    <IconButton color={rec ? 'error' : 'primary'} onClick={toggleRecord}>
                      {rec ? <StopIcon /> : <FiberManualRecordIcon />}
                    </IconButton>
                  </Tooltip>
                  {recChip()}
                  <FormControlLabel sx={{ ml: 0 }} label="Assistant automatique" control={<Switch size="small" checked={Boolean(call?.assistantEnabled)} onChange={(_, checked) => {
                    if (call) void api.calls.assistant(call.id, checked).then(({ call }) => onCallChange(call)).catch((error) => setError(error instanceof Error ? error.message : 'Assistant indisponible.'));
                  }} />} />
                </Box>
                {audioCheck && <Alert severity="info" sx={{ mt: 1 }} onClose={() => setAudioCheck(null)}>{audioCheck}</Alert>}
              </>
            )}
          </>
        )}
        {open && !call && !joined && recStatus !== 'uploading' && <RecentRecordings socket={socket} meetingId={requestedMeeting?.id} />}
      </Box>
      {showLive && visibleCall && <Box id="call-live" sx={{ minWidth: 0, minHeight: 0, bgcolor: 'white',
        p: { xs: 0, md: 1 }, position: desktop ? 'relative' : 'absolute', inset: 0, zIndex: 3,
        gridRow: sidePanel ? 1 : 2, gridColumn: desktop && sidePanel ? 2 : 1 }}>
        {open && <MeetingLive key={visibleCall.id} callId={visibleCall.id} recording={!!rec} socket={socket}
          name={user.name} onRead={onRead} onClose={() => setLiveOpen(false)} />}
      </Box>}
      <Box id="call-discussion" sx={{ gridRow: '1 / -1', gridColumn: desktop ? 2 : 1, display: showChat ? 'block' : 'none', position: { xs: 'absolute', md: 'relative' }, insetBlock: 0, right: 0, width: { xs: 'min(100%, 420px)', md: 'auto' }, height: '100%', minHeight: 0, minWidth: 0, zIndex: 2, borderLeft: '1px solid #dce6e5', boxShadow: { xs: '-8px 0 24px #0002', md: 'none' } }}>
        {chat(open && showChat, () => setChatOpen(false))}
      </Box>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap' }}>
        {visibleCall && joined && (
          <Button color="warning" onClick={() => void leave()}>
            Quitter l'appel
          </Button>
        )}
        {visibleCall && canUse && (
          <Button color="error" startIcon={<CallEndIcon />} onClick={() => void endCall()}>
            Terminer l'appel
          </Button>
        )}
        <Button onClick={closeDialog}>Fermer</Button>
      </DialogActions>
    </Dialog>
    {open && managingParticipants && meeting && (
      <MeetingParticipantsDialog key={meeting.id} meeting={meeting} users={users}
        canInviteContacts={user.role === 'admin' || user.role === 'superadmin'}
        onChanged={setMeetingDetails} onClose={() => setManagingParticipants(false)} />
    )}
    </>
  );
}
