import CloseIcon from '@mui/icons-material/Close';
import { Box, Button, IconButton, Typography } from '@mui/material';
import { useEffect, useRef, useState } from 'react';
import type { Message, MessageFile, User } from '../types';
import type { ChatSocket } from '../ws';
import useMessageActivity from '../useMessageActivity';
import ChatComposer from './ChatComposer';
import MessageRow from './MessageRow';

interface Props {
  visible: boolean;
  messages: Message[];
  users: User[];
  user: User;
  socket: ChatSocket | null;
  typing: string[];
  assistantResponding: boolean;
  onPublished: (message: Message) => void;
  onTyping: (active: boolean) => void;
  onClose: () => void;
  onOpenMiniApp?: (id: string) => void;
  onCalendar?: (messageId: number) => void;
}

export default function CallChatPanel(props: Props) {
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const [newMessages, setNewMessages] = useState(false);
  const [documentRequest, setDocumentRequest] = useState<{ nonce: number; file: MessageFile; command: 'ask' | 'resume' }>();
  // Le fil principal gère déjà le compteur et le titre de l’onglet.
  const { receipts } = useMessageActivity(props.socket, props.socket?.isOpen() ?? false, props.messages, props.user.id, list, props.visible, { manageUnread: false });
  const bottom = () => { if (list.current) list.current.scrollTop = list.current.scrollHeight; atEnd.current = true; setNewMessages(false); };
  useEffect(() => {
    if (props.visible && atEnd.current) bottom();
    else if (props.visible) setNewMessages(true);
  }, [props.messages.length, props.messages[props.messages.length - 1]?.id, props.visible]);

  return <Box component="aside" aria-label="Chat pendant l’appel" sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, minWidth: 0, bgcolor: '#f4f8f8' }}>
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1.5, py: 0.75, borderBottom: '1px solid #dce6e5' }}>
      <Typography component="h2" sx={{ flex: 1, fontWeight: 700, fontSize: '1rem' }}>Discussion du salon</Typography>
      <IconButton aria-label="Rétracter le chat" onClick={props.onClose}><CloseIcon /></IconButton>
    </Box>
    <Typography variant="caption" sx={{ px: 1.5, py: 0.75 }}>Tapez @ pour choisir un membre ou @assistant. Vos réponses précisent le compte rendu.</Typography>
    <Box ref={list} role="log" aria-label="Messages de l’appel" onScroll={() => {
      const el = list.current!; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      if (atEnd.current) setNewMessages(false);
    }} sx={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', px: 1, pb: 1, overscrollBehavior: 'contain' }}>
      {props.messages.slice(-80).map((message) => <MessageRow key={message.id} message={message}
        sender={props.users.find((u) => u.id === message.user.id) ?? message.user} own={message.user.id === props.user.id}
        groupStart highlighted={false} receipt={receipts.get(message.id)}
        onOpenMiniApp={props.onOpenMiniApp}
        onCalendar={props.onCalendar}
        onUseFile={(file, command) => setDocumentRequest((previous) => ({ nonce: (previous?.nonce ?? 0) + 1, file, command }))} />)}
    </Box>
    {newMessages && <Button size="small" onClick={bottom}>Voir les nouveaux messages</Button>}
    <ChatComposer members={props.users} ownId={props.user.id} onPublished={props.onPublished} onTyping={props.onTyping}
      typing={props.typing} assistantResponding={props.assistantResponding} onAgenda={() => {}} documentRequest={documentRequest} />
  </Box>;
}
