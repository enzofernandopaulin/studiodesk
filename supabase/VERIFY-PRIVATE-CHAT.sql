-- Executar após a migration, no SQL Editor. Apenas leitura.
select c.relname as tabela, c.relrowsecurity as rls_ativo,
  has_table_privilege('authenticated', c.oid, 'SELECT') as pode_ler,
  has_table_privilege('authenticated', c.oid, 'INSERT') as insert_direto,
  has_table_privilege('authenticated', c.oid, 'UPDATE') as update_direto,
  has_table_privilege('authenticated', c.oid, 'DELETE') as delete_direto
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname in (
  'chat_conversations','chat_participants','chat_messages','chat_attachments',
  'chat_message_reads','chat_message_hides') order by c.relname;

select tablename, policyname, cmd from pg_policies where schemaname='public'
  and tablename like 'chat_%' order by tablename,policyname;

select policyname, cmd from pg_policies where schemaname='storage' and tablename='objects'
  and policyname in ('chat_private_object_insert','chat_private_object_select');

select id, public, file_size_limit, allowed_mime_types from storage.buckets
  where id='studiodesk-chat-private';

select tablename from pg_publication_tables where pubname='supabase_realtime'
  and schemaname='public' and tablename in ('chat_messages','chat_message_reads');

-- O histórico geral deve permanecer intacto. Compare a contagem de antes da migration.
select count(*) as mensagens_canal_geral from public.workspace_chat_messages;
