import { supabase } from './supabase';
import { callServerApi } from './serverApi';

export interface DirectAttachment {
  id: string;
  message_id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
}

export interface DirectConversation {
  id: string;
  workspace_id: string;
  user_low: string;
  user_high: string;
  last_message_at: string | null;
  last_body?: string;
}

export interface DirectMessage {
  id: string;
  conversation_id: string;
  sender_id: string;
  body: string;
  client_nonce: string;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
  attachments?: DirectAttachment[];
}

const COLUMNS = 'id,conversation_id,sender_id,body,client_nonce,created_at,edited_at,deleted_at';

export async function listDirectConversations() {
  if (!supabase) return [] as DirectConversation[];
  const { data, error } = await supabase.from('chat_conversations')
    .select('id,workspace_id,user_low,user_high,last_message_at')
    .order('last_message_at', { ascending: false, nullsFirst: false });
  if (error) throw error;
  return await Promise.all(((data ?? []) as DirectConversation[]).map(async conversation => {
    const latest = await supabase!.from('chat_messages').select('body,deleted_at')
      .eq('conversation_id', conversation.id).order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (latest.error) throw latest.error;
    return { ...conversation, last_body: latest.data?.deleted_at ? 'Mensagem excluída' : latest.data?.body || '' };
  }));
}

export async function loadDirectMessages(conversationId: string, before?: { created_at: string; id: string }) {
  if (!supabase) return [] as DirectMessage[];
  let query = supabase.from('chat_messages').select(COLUMNS).eq('conversation_id', conversationId)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(40);
  if (before) query = query.or(`created_at.lt.${before.created_at},and(created_at.eq.${before.created_at},id.lt.${before.id})`);
  const { data, error } = await query;
  if (error) throw error;
  const messages = ((data ?? []) as DirectMessage[]).reverse();
  if (!messages.length) return messages;
  const { data: attachments, error: attachmentError } = await supabase.from('chat_attachments')
    .select('id,message_id,file_name,mime_type,size_bytes').in('message_id', messages.map(message => message.id));
  if (attachmentError) throw attachmentError;
  return messages.map(message => ({ ...message, attachments: (attachments ?? []).filter(a => a.message_id === message.id) }));
}

export async function sendDirectMessage(recipient: string, body: string, nonce: string) {
  if (!supabase) throw new Error('Supabase indisponível.');
  const { data, error } = await supabase.rpc('send_direct_chat_message', {
    p_recipient: recipient, p_body: body, p_nonce: nonce,
  });
  if (error) throw error;
  return data as DirectMessage;
}

export async function editDirectMessage(id: string, body: string) {
  if (!supabase) throw new Error('Supabase indisponível.');
  const { data, error } = await supabase.rpc('edit_direct_chat_message', { p_message: id, p_body: body });
  if (error) throw error;
  return data as DirectMessage;
}

export async function deleteDirectMessage(id: string, forEveryone: boolean) {
  if (!supabase) throw new Error('Supabase indisponível.');
  const { error } = await supabase.rpc('delete_direct_chat_message', { p_message: id, p_for_everyone: forEveryone });
  if (error) throw error;
}

export async function markDirectChatRead(conversationId: string) {
  if (!supabase) return;
  const { error } = await supabase.rpc('mark_direct_chat_read', { p_conversation: conversationId });
  if (error) throw error;
}

export async function loadReadMessageIds(messageIds: string[]) {
  if (!supabase || !messageIds.length) return new Set<string>();
  const { data, error } = await supabase.from('chat_message_reads').select('message_id').in('message_id', messageIds);
  if (error) throw error;
  return new Set((data ?? []).map(row => row.message_id));
}

export async function loadDirectUnreadCounts() {
  if (!supabase) return {} as Record<string, number>;
  const { data, error } = await supabase.rpc('direct_chat_unread_counts');
  if (error) throw error;
  return Object.fromEntries((data ?? []).map((row: { conversation_id: string; unread_count: number }) =>
    [row.conversation_id, Number(row.unread_count)])) as Record<string, number>;
}

export const ALLOWED_CHAT_TYPES = new Set([
  'image/jpeg','image/png','image/webp','application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','text/plain',
]);
export const MAX_CHAT_FILE_BYTES = 15 * 1024 * 1024;
const pendingUploadPaths = new WeakMap<File, string>();
export function chatMimeForFile(file: File): string {
  if (ALLOWED_CHAT_TYPES.has(file.type)) return file.type;
  const extension = file.name.toLowerCase().split('.').pop();
  const fallback: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
    pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', txt: 'text/plain',
  };
  return fallback[extension || ''] || '';
}

export async function uploadDirectAttachment(message: DirectMessage, file: File): Promise<DirectAttachment> {
  if (!supabase) throw new Error('Supabase indisponível.');
  const mime = chatMimeForFile(file);
  if (!ALLOWED_CHAT_TYPES.has(mime) || file.size < 1 || file.size > MAX_CHAT_FILE_BYTES) {
    throw new Error('Arquivo deve ser JPG, PNG, WEBP, PDF, DOCX, XLSX ou TXT com até 15 MB.');
  }
  const { data: conversation, error } = await supabase.from('chat_conversations')
    .select('workspace_id').eq('id', message.conversation_id).single();
  if (error) throw error;
  let path = pendingUploadPaths.get(file);
  if (!path) {
    path = `${conversation.workspace_id}/${message.conversation_id}/${message.id}/${crypto.randomUUID()}`;
    pendingUploadPaths.set(file, path);
  }
  const { error: uploadError } = await supabase.storage.from('studiodesk-chat-private')
    .upload(path, file, { contentType: mime, upsert: false });
  if (uploadError && String((uploadError as { statusCode?: string }).statusCode) !== '409') throw uploadError;
  const result = await callServerApi<{ attachment: DirectAttachment }>('/api/storage/signed-url?chat=attachments', {
    method: 'POST', body: JSON.stringify({ messageId: message.id, path, name: file.name, mime, size: file.size }),
  });
  pendingUploadPaths.delete(file);
  return result.attachment;
}

export async function signedDirectAttachmentUrl(id: string) {
  const result = await callServerApi<{ url: string }>(`/api/storage/signed-url?chat=attachments&id=${encodeURIComponent(id)}`);
  return result.url;
}
