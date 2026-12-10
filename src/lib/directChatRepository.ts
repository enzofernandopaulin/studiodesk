import { supabase } from './supabase';

export interface DirectConversation {
  id: string;
  workspace_id: string;
  user_low: string;
  user_high: string;
  last_message_at: string | null;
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
}

const COLUMNS = 'id,conversation_id,sender_id,body,client_nonce,created_at,edited_at,deleted_at';

export async function listDirectConversations() {
  if (!supabase) return [] as DirectConversation[];
  const { data, error } = await supabase.from('chat_conversations')
    .select('id,workspace_id,user_low,user_high,last_message_at')
    .order('last_message_at', { ascending: false, nullsFirst: false });
  if (error) throw error;
  return (data ?? []) as DirectConversation[];
}

export async function loadDirectMessages(conversationId: string, before?: { created_at: string; id: string }) {
  if (!supabase) return [] as DirectMessage[];
  let query = supabase.from('chat_messages').select(COLUMNS).eq('conversation_id', conversationId)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(40);
  if (before) query = query.or(`created_at.lt.${before.created_at},and(created_at.eq.${before.created_at},id.lt.${before.id})`);
  const { data, error } = await query;
  if (error) throw error;
  return ((data ?? []) as DirectMessage[]).reverse();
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

export async function loadDirectUnreadCounts() {
  if (!supabase) return {} as Record<string, number>;
  const { data, error } = await supabase.rpc('direct_chat_unread_counts');
  if (error) throw error;
  return Object.fromEntries((data ?? []).map((row: { conversation_id: string; unread_count: number }) =>
    [row.conversation_id, Number(row.unread_count)])) as Record<string, number>;
}
