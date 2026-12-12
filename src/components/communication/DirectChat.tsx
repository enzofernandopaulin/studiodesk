import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, FileText, Loader2, MessageCircle, Paperclip, Pencil, Search, Send, Trash2, Users, X } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { supabase } from '../../lib/supabase';
import {
  deleteDirectMessage, editDirectMessage, listDirectConversations, loadDirectMessages,
  loadDirectUnreadCounts, markDirectChatRead, sendDirectMessage, uploadDirectAttachment,
  signedDirectAttachmentUrl, loadReadMessageIds, chatMimeForFile, ALLOWED_CHAT_TYPES, MAX_CHAT_FILE_BYTES,
  type DirectConversation, type DirectMessage,
} from '../../lib/directChatRepository';

const initials = (value: string) => value.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();
const time = (value: string) => new Date(value).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

export const DirectChat: React.FC = () => {
  const { user, team, addToast } = useApp();
  const [conversations, setConversations] = useState<DirectConversation[]>([]);
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [selectedUser, setSelectedUser] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [messages, setMessages] = useState<DirectMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasOlder, setHasOlder] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [sendError, setSendError] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [uploadProgress, setUploadProgress] = useState('');
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({});
  const [readIds, setReadIds] = useState<Set<string>>(new Set());
  const [mobileOpen, setMobileOpen] = useState(false);
  const nonceRef = useRef(crypto.randomUUID());
  const bottomRef = useRef<HTMLDivElement>(null);
  const currentRecipientRef = useRef<string | null>(null);
  const refreshTimerRef = useRef<number | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const members = useMemo(() => team.filter(member => member.status === 'ativo' && member.userId && member.userId !== user.id), [team, user.id]);
  const conversationFor = useCallback((recipient: string) => conversations.find(c =>
    (c.user_low === user.id && c.user_high === recipient) || (c.user_high === user.id && c.user_low === recipient)), [conversations, user.id]);
  const selectedMember = members.find(member => member.userId === selectedUser);
  const active = selectedUser ? conversationFor(selectedUser) : undefined;

  const refreshList = useCallback(async () => {
    try {
      const [items, counts] = await Promise.all([listDirectConversations(), loadDirectUnreadCounts()]);
      setConversations(items);
      setUnread(counts);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível carregar as conversas.');
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshMessages = useCallback(async (conversationId: string, recipient: string) => {
    setLoadingMessages(true);
    try {
      const page = await loadDirectMessages(conversationId);
      if (currentRecipientRef.current !== recipient) return;
      setMessages(page);
      setReadIds(await loadReadMessageIds(page.filter(item => item.sender_id === user.id).map(item => item.id)));
      setHasOlder(page.length === 40);
      await markDirectChatRead(conversationId);
      setUnread(previous => ({ ...previous, [conversationId]: 0 }));
      requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ block: 'end' }));
    } catch (cause) {
      addToast('error', 'Conversa não carregada', cause instanceof Error ? cause.message : 'Tente novamente.');
    } finally {
      setLoadingMessages(false);
    }
  }, [addToast, user.id]);

  useEffect(() => { void refreshList(); }, [refreshList]);
  useEffect(() => {
    currentRecipientRef.current = selectedUser;
    setMessages([]);
    setHasOlder(false);
    if (active && selectedUser) void refreshMessages(active.id, selectedUser);
  }, [selectedUser, active?.id, refreshMessages]);

  useEffect(() => {
    if (!supabase) return;
    const schedule = () => {
      if (refreshTimerRef.current !== null) return;
      refreshTimerRef.current = window.setTimeout(() => {
        refreshTimerRef.current = null;
        void refreshList();
        if (active && selectedUser) void refreshMessages(active.id, selectedUser);
      }, 350);
    };
    const channel = supabase.channel(`direct-chat:${user.id}:${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_messages' }, schedule)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_message_reads' }, schedule)
      .subscribe();
    return () => {
      if (refreshTimerRef.current !== null) window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
      void supabase?.removeChannel(channel);
    };
  }, [user.id, active?.id, selectedUser, refreshList, refreshMessages]);

  const orderedMembers = useMemo(() => members.filter(member =>
    `${member.name} ${member.role}`.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => (conversationFor(b.userId!)?.last_message_at || '').localeCompare(conversationFor(a.userId!)?.last_message_at || '')
      || a.name.localeCompare(b.name)), [members, search, conversationFor]);

  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedUser || (!draft.trim() && !files.length) || sending) return;
    setSending(true);
    setSendError('');
    try {
      const message = editing
        ? await editDirectMessage(editing, draft)
        : await sendDirectMessage(selectedUser, draft.trim() || '📎 Arquivos', nonceRef.current);
      for (const [index, file] of files.entries()) {
        setUploadProgress(`Validando anexo ${index + 1} de ${files.length}...`);
        await uploadDirectAttachment(message, file);
        setFiles(previous => previous.filter(item => item !== file));
      }
      setUploadProgress('');
      nonceRef.current = crypto.randomUUID();
      setEditing(null);
      setDraft('');
      setMessages(previous => [...previous.filter(item => item.id !== message.id), message]
        .sort((a, b) => a.created_at.localeCompare(b.created_at)));
      await refreshList();
      if (currentRecipientRef.current === selectedUser) await refreshMessages(message.conversation_id, selectedUser);
      requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ block: 'end' }));
    } catch (cause) {
      setUploadProgress('');
      setSendError('O envio falhou. Verifique a conexão e tente novamente.');
      addToast('error', 'Mensagem não enviada', cause instanceof Error ? cause.message : 'Tente novamente.');
    } finally {
      setSending(false);
    }
  };

  const chooseFiles = (event: React.ChangeEvent<HTMLInputElement>) => {
    const additions = Array.from(event.target.files ?? []) as File[];
    event.target.value = '';
    if (files.length + additions.length > 5 || additions.some(file => !ALLOWED_CHAT_TYPES.has(chatMimeForFile(file)) ||
      file.size < 1 || file.size > MAX_CHAT_FILE_BYTES)) {
      addToast('error', 'Anexo não permitido', 'Até cinco arquivos por mensagem, 15 MB cada: JPG, PNG, WEBP, PDF, DOCX, XLSX ou TXT.');
      return;
    }
    setFiles(previous => [...previous, ...additions]);
  };

  const openAttachment = async (id: string, image: boolean) => {
    try {
      const url = await signedDirectAttachmentUrl(id);
      if (image) setImageUrls(previous => ({ ...previous, [id]: url }));
      else window.open(url, '_blank', 'noopener,noreferrer');
    } catch (cause) {
      addToast('error', 'Arquivo indisponível', cause instanceof Error ? cause.message : 'Tente novamente.');
    }
  };

  const remove = async (message: DirectMessage, forEveryone: boolean) => {
    try {
      await deleteDirectMessage(message.id, forEveryone);
      if (active && selectedUser) await refreshMessages(active.id, selectedUser);
    } catch (cause) {
      addToast('error', 'Não foi possível excluir', cause instanceof Error ? cause.message : 'Tente novamente.');
    }
  };

  const older = async () => {
    if (!active || !messages.length || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await loadDirectMessages(active.id, messages[0]);
      setHasOlder(page.length === 40);
      setMessages(previous => [...page.filter(item => !previous.some(existing => existing.id === item.id)), ...previous]);
    } catch (cause) {
      addToast('error', 'Histórico indisponível', cause instanceof Error ? cause.message : 'Tente novamente.');
    } finally { setLoadingOlder(false); }
  };

  return <div className="mx-auto max-w-7xl p-3 sm:p-8">
    <div className="mb-4"><h2 className="text-2xl font-black text-[#111111]">Conversas privadas</h2>
      <p className="text-sm text-[#6B7280]">Somente você e a pessoa escolhida podem ler esta conversa.</p></div>
    <div className="grid h-[calc(100dvh-180px)] min-h-[340px] overflow-hidden rounded-2xl border border-[#DDE3E8] bg-white md:h-[min(75vh,780px)] md:min-h-[460px] md:grid-cols-[320px_minmax(0,1fr)]">
      <aside className={`${mobileOpen ? 'hidden' : 'flex'} flex-col border-r border-[#DDE3E8] md:flex`}>
        <div className="border-b border-[#DDE3E8] p-4"><button onClick={() => { setMobileOpen(false); setSearch(''); searchRef.current?.focus(); }} className="mb-3 w-full rounded-xl bg-[#111111] px-3 py-2 text-sm font-bold text-white">Nova conversa</button><label className="relative block"><Search className="absolute left-3 top-3 h-4 w-4 text-[#6B7280]" />
          <input ref={searchRef} value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar pessoas" aria-label="Buscar pessoas" className="w-full rounded-xl bg-[#F5F7F9] py-2.5 pl-9 pr-3 text-sm outline-none" /></label></div>
        <div className="flex-1 overflow-y-auto">{loading ? <p className="p-4 text-sm">Carregando equipe...</p> : error ? <div className="p-4 text-sm text-rose-700">{error}<button onClick={() => void refreshList()} className="ml-2 underline">Tentar novamente</button></div> : orderedMembers.length ? orderedMembers.map(member => {
          const conversation = conversationFor(member.userId!);
          const count = conversation ? unread[conversation.id] || 0 : 0;
          return <button key={member.userId} onClick={() => { setSelectedUser(member.userId!); setMobileOpen(true); setEditing(null); setDraft(''); }} className={`flex w-full items-center gap-3 border-b border-[#F5F7F9] p-4 text-left hover:bg-[#F5F7F9] ${selectedUser === member.userId ? 'bg-[#eaf3f8]' : ''}`}>
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#2F6F9C] font-bold text-white">{initials(member.name)}</span>
            <span className="min-w-0 flex-1"><strong className="block truncate text-sm">{member.name}</strong><span className="block truncate text-xs text-[#6B7280]">{conversation?.last_body || member.role}</span></span>
            <span className="text-right">{conversation?.last_message_at && <span className="block text-xs text-[#6B7280]">{time(conversation.last_message_at)}</span>}{count > 0 && <span className="inline-block rounded-full bg-[#2F6F9C] px-1.5 text-xs text-white">{count}</span>}</span>
          </button>;
        }) : <p className="p-5 text-sm text-[#6B7280]">Nenhuma pessoa encontrada.</p>}</div>
      </aside>
      <section className={`${mobileOpen ? 'flex' : 'hidden'} min-w-0 flex-col md:flex`}>
        {selectedMember ? <><header className="flex items-center gap-3 border-b border-[#DDE3E8] p-3 sm:p-4">
          <button onClick={() => setMobileOpen(false)} className="rounded-lg p-2 md:hidden" aria-label="Voltar para conversas"><ArrowLeft className="h-5 w-5" /></button>
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#2F6F9C] text-sm font-bold text-white">{initials(selectedMember.name)}</span>
          <div><strong className="text-sm">{selectedMember.name}</strong><p className="text-xs text-[#6B7280]">{selectedMember.role}</p></div></header>
          <div className="min-h-0 flex-1 overflow-y-auto p-4" aria-live="polite">
            {hasOlder && <button onClick={() => void older()} disabled={loadingOlder} className="mx-auto mb-4 block text-xs text-[#2F6F9C] underline">Carregar mensagens anteriores</button>}
            {loadingMessages && <Loader2 className="mx-auto h-5 w-5 animate-spin" />}
            {!loadingMessages && !messages.length && <p className="py-16 text-center text-sm text-[#6B7280]">Envie a primeira mensagem para iniciar a conversa.</p>}
            <div className="space-y-3">{messages.map(message => <div key={message.id} className={`flex ${message.sender_id === user.id ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[85%] rounded-2xl px-4 py-2 text-sm sm:max-w-[70%] ${message.sender_id === user.id ? 'bg-[#111111] text-white' : 'bg-[#F5F7F9] text-[#111111]'}`}>
                <p className="whitespace-pre-wrap break-words">{message.body}</p>
                {!!message.attachments?.length && !message.deleted_at && <div className="mt-2 space-y-2">{message.attachments.map(attachment => <div key={attachment.id} className="rounded-lg border border-current/20 p-2">
                  {imageUrls[attachment.id] && <img src={imageUrls[attachment.id]} alt={attachment.file_name} className="mb-2 max-h-64 max-w-full rounded object-contain" />}
                  <button type="button" className="flex max-w-full items-center gap-2 text-left text-xs underline" onClick={() => void openAttachment(attachment.id, attachment.mime_type.startsWith('image/'))}>
                    <FileText className="h-4 w-4 shrink-0" /><span className="truncate">{attachment.file_name} ({Math.ceil(attachment.size_bytes / 1024)} KB)</span>
                  </button>
                </div>)}</div>}
                <div className="mt-1 flex items-center justify-end gap-2 text-[10px] opacity-70"><span>{message.edited_at && !message.deleted_at ? 'editada · ' : ''}{time(message.created_at)}{message.sender_id === user.id ? (readIds.has(message.id) ? ' · Lida' : ' · Entregue') : ''}</span>
                  {!message.deleted_at && <>{message.sender_id === user.id && <button title="Editar" aria-label="Editar mensagem" onClick={() => { setEditing(message.id); setDraft(message.body); setFiles([]); }}><Pencil className="h-3 w-3" /></button>}
                    <button title="Excluir para mim" aria-label="Excluir para mim" onClick={() => void remove(message, false)}><Trash2 className="h-3 w-3" /></button>
                    {message.sender_id === user.id && <button title="Excluir para todos" aria-label="Excluir para todos" onClick={() => void remove(message, true)}>Todos</button>}</>}
                </div></div></div>)}</div><div ref={bottomRef} />
          </div>
          <form onSubmit={send} className="border-t border-[#DDE3E8] bg-white p-3">
            {editing && <div className="mb-2 flex justify-between text-xs text-[#2F6F9C]">Editando mensagem <button type="button" onClick={() => { setEditing(null); setDraft(''); }}>Cancelar</button></div>}
            {!!files.length && <div className="mb-2 flex flex-wrap gap-2">{files.map((file, index) => <span key={`${file.name}-${index}`} className="flex max-w-full items-center gap-1 rounded-lg bg-[#F5F7F9] px-2 py-1 text-xs"><span className="max-w-40 truncate">{file.name}</span><button type="button" aria-label={`Remover ${file.name}`} onClick={() => setFiles(previous => previous.filter((_, i) => i !== index))}><X className="h-3 w-3" /></button></span>)}</div>}
            {uploadProgress && <p role="status" className="mb-2 text-xs text-[#2F6F9C]">{uploadProgress}</p>}
            {sendError && <p role="alert" className="mb-2 text-xs text-rose-700">{sendError} <button type="submit" disabled={sending} className="underline">Tentar novamente</button></p>}
            <div className="flex items-end gap-2"><textarea value={draft} onChange={event => { setDraft(event.target.value); if (!editing) nonceRef.current = crypto.randomUUID(); }} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(event); } }} maxLength={10000} rows={1} placeholder="Escreva uma mensagem..." className="max-h-28 min-h-11 flex-1 resize-none rounded-xl bg-[#F5F7F9] px-3 py-3 text-sm outline-none" />
              {!editing && <label className="cursor-pointer rounded-xl p-3 text-[#2F6F9C]" title="Anexar arquivos"><Paperclip className="h-5 w-5" /><input type="file" multiple accept=".jpg,.jpeg,.png,.webp,.pdf,.docx,.xlsx,.txt" className="sr-only" onChange={chooseFiles} /></label>}
              <button type="submit" disabled={sending || (!draft.trim() && !files.length)} className="rounded-xl bg-[#111111] p-3 text-white disabled:opacity-40" aria-label="Enviar mensagem">{sending ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}</button></div>
          </form></> : <div className="hidden flex-1 flex-col items-center justify-center text-center text-[#6B7280] md:flex"><MessageCircle className="mb-3 h-10 w-10" /><p>Selecione uma pessoa para iniciar uma conversa.</p><Users className="mt-3 h-5 w-5" /></div>}
      </section>
    </div>
  </div>;
};
