import { getAdminClient } from '../_lib/supabaseAdmin.js';
import { sendWebResponse, toWebRequest } from '../_lib/http.js';
import { rateLimit, readJson, requireAllowedOrigin } from '../_lib/security.js';
import { CHAT_MAX_BYTES, CHAT_TYPES, validChatFileContent } from '../_lib/chatFileValidation.js';

const BUCKET = 'studiodesk-chat-private';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const EXTENSIONS: Record<string, string[]> = {
  'image/jpeg': ['jpg','jpeg'], 'image/png': ['png'], 'image/webp': ['webp'],
  'application/pdf': ['pdf'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'text/plain': ['txt'],
};

export default async function handler(request: any, response: any) {
  response.setHeader('Cache-Control', 'no-store');
  const web = toWebRequest(request);
  const limited = rateLimit(web, 30);
  if (limited) return sendWebResponse(limited, response);
  const origin = requireAllowedOrigin(web);
  if (origin) return sendWebResponse(origin, response);
  if (request.method !== 'GET' && request.method !== 'POST') return response.status(405).json({ error: 'Método não permitido.' });
  try {
    const token = String(request.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const admin = getAdminClient();
    const { data: auth, error: authError } = await admin.auth.getUser(token);
    if (authError || !auth.user) return response.status(401).json({ error: 'Sessão inválida.' });

    const input: { attachmentId?: string; messageId?: string; path?: string; name?: string; mime?: string; size?: number } = request.method === 'POST'
      ? await readJson<{ messageId?: string; path?: string; name?: string; mime?: string; size?: number }>(web)
      : { attachmentId: String(request.query?.id || '') };
    const messageId = request.method === 'POST' ? String(input.messageId || '') : '';
    let attachment: { id: string; message_id: string; storage_path: string; file_name: string; mime_type: string; size_bytes: number } | null = null;
    if (request.method === 'GET') {
      const id = String(input.attachmentId || '');
      if (!new RegExp(`^${UUID}$`, 'i').test(id)) return response.status(400).json({ error: 'Anexo inválido.' });
      const result = await admin.from('chat_attachments').select('id,message_id,storage_path,file_name,mime_type,size_bytes').eq('id', id).maybeSingle();
      if (result.error) throw result.error;
      attachment = result.data;
      if (!attachment) return response.status(404).json({ error: 'Anexo indisponível.' });
    }
    const targetId = attachment?.message_id || messageId;
    if (!new RegExp(`^${UUID}$`, 'i').test(targetId)) return response.status(400).json({ error: 'Mensagem inválida.' });
    const { data: message, error: messageError } = await admin.from('chat_messages')
      .select('id,conversation_id,sender_id,deleted_at').eq('id', targetId).maybeSingle();
    if (messageError) throw messageError;
    if (!message || message.deleted_at) return response.status(404).json({ error: 'Mensagem indisponível.' });
    const { data: conversation, error: conversationError } = await admin.from('chat_conversations')
      .select('workspace_id').eq('id', message.conversation_id).single();
    if (conversationError) throw conversationError;
    const { data: profile } = await admin.from('profiles').select('workspace_id').eq('id', auth.user.id).maybeSingle();
    const { data: membership } = await admin.from('workspace_members').select('user_id')
      .eq('workspace_id', conversation.workspace_id).eq('user_id', auth.user.id).maybeSingle();
    const { data: participant } = await admin.from('chat_participants').select('user_id')
      .eq('conversation_id', message.conversation_id).eq('user_id', auth.user.id).maybeSingle();
    if (profile?.workspace_id !== conversation.workspace_id || !membership || !participant) {
      return response.status(403).json({ error: 'Acesso negado.' });
    }
    const { data: hidden, error: hiddenError } = await admin.from('chat_message_hides')
      .select('message_id').eq('message_id', message.id).eq('user_id', auth.user.id).maybeSingle();
    if (hiddenError) throw hiddenError;
    if (hidden) return response.status(404).json({ error: 'Mensagem indisponível.' });

    if (request.method === 'GET' && attachment) {
      const { data, error } = await admin.storage.from(BUCKET).createSignedUrl(attachment.storage_path, 60, {
        download: attachment.mime_type.startsWith('image/') ? undefined : attachment.file_name,
      });
      if (error) throw error;
      return response.status(200).json({ url: data.signedUrl });
    }

    if (message.sender_id !== auth.user.id) return response.status(403).json({ error: 'Somente o autor pode anexar.' });
    const path = String(input.path || '');
    const mime = String(input.mime || '');
    const size = Number(input.size);
    const name = String(input.name || '').trim();
    if (!CHAT_TYPES.has(mime) || !EXTENSIONS[mime]?.includes(name.toLowerCase().split('.').pop() || '') ||
      !Number.isInteger(size) || size < 1 || size > CHAT_MAX_BYTES || !name || name.length > 180 || /[\\/\x00-\x1f]/.test(name) ||
      !new RegExp(`^${UUID}/${UUID}/${UUID}/${UUID}$`, 'i').test(path) ||
      path.split('/')[0] !== conversation.workspace_id || path.split('/')[1] !== message.conversation_id || path.split('/')[2] !== message.id) {
      return response.status(400).json({ error: 'Anexo inválido.' });
    }
    const { data: existing, error: existingError } = await admin.from('chat_attachments')
      .select('id,message_id,storage_path,file_name,mime_type,size_bytes').eq('storage_path', path).maybeSingle();
    if (existingError) throw existingError;
    if (existing) {
      if (existing.message_id !== message.id) return response.status(409).json({ error: 'Anexo já vinculado.' });
      return response.status(200).json({ attachment: existing });
    }
    const { count, error: countError } = await admin.from('chat_attachments')
      .select('id', { head: true, count: 'exact' }).eq('message_id', message.id);
    if (countError) throw countError;
    if ((count || 0) >= 5) return response.status(409).json({ error: 'Limite de cinco anexos por mensagem.' });
    const { data: blob, error: downloadError } = await admin.storage.from(BUCKET).download(path);
    if (downloadError || !blob) return response.status(404).json({ error: 'Arquivo não encontrado.' });
    if (blob.size !== size || blob.size > CHAT_MAX_BYTES || !validChatFileContent(new Uint8Array(await blob.arrayBuffer()), mime)) {
      await admin.storage.from(BUCKET).remove([path]);
      return response.status(415).json({ error: 'Conteúdo, tipo ou tamanho do arquivo inválido.' });
    }
    const { data, error } = await admin.from('chat_attachments')
      .insert({ message_id: message.id, storage_path: path, file_name: name, mime_type: mime, size_bytes: size })
      .select('id,message_id,storage_path,file_name,mime_type,size_bytes').single();
    if (error) throw error;
    return response.status(201).json({ attachment: data });
  } catch (error) {
    console.error('chat attachment failed', error);
    return response.status(500).json({ error: 'Não foi possível validar o anexo.' });
  }
}
