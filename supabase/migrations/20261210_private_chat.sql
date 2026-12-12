-- Conversas privadas coexistem com workspace_chat_messages. Nenhum dado legado é alterado.
begin;

create table if not exists public.chat_conversations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null default 'direct' check (kind = 'direct'),
  user_low uuid not null references auth.users(id) on delete cascade,
  user_high uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  last_message_at timestamptz,
  check (user_low < user_high),
  unique (workspace_id, user_low, user_high)
);
create index if not exists chat_conversations_recent_idx on public.chat_conversations(workspace_id,last_message_at desc nulls last);

create table if not exists public.chat_participants (
  conversation_id uuid not null references public.chat_conversations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (conversation_id,user_id)
);
create index if not exists chat_participants_user_idx on public.chat_participants(user_id,conversation_id);

create or replace function public.chat_assert_direct_pair()
returns trigger language plpgsql set search_path=public,pg_temp as $$
declare v_id uuid; v_low uuid; v_high uuid;
begin
  if tg_table_name='chat_conversations' then
    if tg_op='DELETE' then v_id:=old.id; else v_id:=new.id; end if;
  else
    if tg_op='DELETE' then v_id:=old.conversation_id; else v_id:=new.conversation_id; end if;
  end if;
  select user_low,user_high into v_low,v_high from public.chat_conversations where id=v_id;
  if not found then return null; end if;
  if (select count(*) from public.chat_participants where conversation_id=v_id)<>2
    or not exists (select 1 from public.chat_participants where conversation_id=v_id and user_id=v_low)
    or not exists (select 1 from public.chat_participants where conversation_id=v_id and user_id=v_high)
    then raise exception 'Conversa individual exige exatamente dois participantes'; end if;
  return null;
end; $$;
create constraint trigger chat_pair_on_conversation after insert or update on public.chat_conversations
  deferrable initially deferred for each row execute function public.chat_assert_direct_pair();
create constraint trigger chat_pair_on_participants after insert or update or delete on public.chat_participants
  deferrable initially deferred for each row execute function public.chat_assert_direct_pair();
revoke all on function public.chat_assert_direct_pair() from public,anon,authenticated;

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.chat_conversations(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 10000),
  client_nonce uuid not null,
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  deleted_at timestamptz,
  unique (conversation_id,sender_id,client_nonce)
);
create index if not exists chat_messages_page_idx on public.chat_messages(conversation_id,created_at desc,id desc);
create index if not exists chat_messages_sender_rate_idx on public.chat_messages(sender_id,created_at desc);

create table if not exists public.chat_attachments (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.chat_messages(id) on delete cascade,
  storage_path text not null unique,
  file_name text not null,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes between 1 and 15728640),
  created_at timestamptz not null default now(),
  check (mime_type in ('image/jpeg','image/png','image/webp','application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','text/plain'))
);

create table if not exists public.chat_message_reads (
  message_id uuid not null references public.chat_messages(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key (message_id,user_id)
);

create table if not exists public.chat_message_hides (
  message_id uuid not null references public.chat_messages(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  hidden_at timestamptz not null default now(),
  primary key (message_id,user_id)
);

-- SECURITY DEFINER evita recursão nas políticas, mas sempre usa auth.uid().
create or replace function public.chat_can_access(p_conversation uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.chat_conversations c
    join public.chat_participants p on p.conversation_id=c.id and p.user_id=auth.uid()
    join public.workspace_members w on w.workspace_id=c.workspace_id and w.user_id=auth.uid()
    join public.profiles profile on profile.id=auth.uid() and profile.workspace_id=c.workspace_id
    where c.id=p_conversation
  );
$$;
revoke all on function public.chat_can_access(uuid) from public,anon;
grant execute on function public.chat_can_access(uuid) to authenticated;

alter table public.chat_conversations enable row level security;
alter table public.chat_participants enable row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_attachments enable row level security;
alter table public.chat_message_reads enable row level security;
alter table public.chat_message_hides enable row level security;

create policy chat_conversations_read on public.chat_conversations for select to authenticated
  using (public.chat_can_access(id));
create policy chat_participants_read on public.chat_participants for select to authenticated
  using (public.chat_can_access(conversation_id));
create policy chat_messages_read on public.chat_messages for select to authenticated
  using (public.chat_can_access(conversation_id) and not exists (
    select 1 from public.chat_message_hides h where h.message_id=id and h.user_id=auth.uid()));
create policy chat_attachments_read on public.chat_attachments for select to authenticated
  using (exists (select 1 from public.chat_messages m where m.id=message_id and m.deleted_at is null));
create policy chat_reads_read on public.chat_message_reads for select to authenticated
  using (public.chat_can_access((select conversation_id from public.chat_messages where id=message_id)));
create policy chat_hides_read on public.chat_message_hides for select to authenticated using (user_id=auth.uid());

-- Bucket independente: políticas amplas do bucket de arquivos do workspace
-- nunca concedem acesso aos anexos de conversas privadas.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('studiodesk-chat-private','studiodesk-chat-private',false,15728640,
  array['image/jpeg','image/png','image/webp','application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','text/plain'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,
  allowed_mime_types=excluded.allowed_mime_types;

create or replace function public.chat_can_upload_object(p_path text)
returns boolean language sql stable security definer set search_path=public,storage,pg_temp as $$
  select exists (
    select 1 from public.chat_messages m join public.chat_conversations c on c.id=m.conversation_id
    where p_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}$'
      and split_part(p_path,'/',1)=c.workspace_id::text
      and split_part(p_path,'/',2)=c.id::text
      and split_part(p_path,'/',3)=m.id::text
      and m.sender_id=auth.uid() and m.deleted_at is null
      and public.chat_can_access(c.id)
      and (select count(*) from storage.objects o where o.bucket_id='studiodesk-chat-private'
        and o.name like c.workspace_id::text||'/'||c.id::text||'/'||m.id::text||'/%') < 5
  );
$$;
revoke all on function public.chat_can_upload_object(text) from public,anon;
grant execute on function public.chat_can_upload_object(text) to authenticated;

create policy chat_private_object_insert on storage.objects for insert to authenticated
  with check (bucket_id='studiodesk-chat-private' and public.chat_can_upload_object(name));
create policy chat_private_object_select on storage.objects for select to authenticated
  using (bucket_id='studiodesk-chat-private' and exists (
    select 1 from public.chat_attachments a join public.chat_messages m on m.id=a.message_id
    where a.storage_path=name and m.deleted_at is null and public.chat_can_access(m.conversation_id)
      and not exists (select 1 from public.chat_message_hides h
        where h.message_id=m.id and h.user_id=auth.uid())));

-- Apenas RPCs validadas escrevem. Não conceder INSERT/UPDATE/DELETE às tabelas.
revoke all on public.chat_conversations,public.chat_participants,public.chat_messages,
  public.chat_attachments,public.chat_message_reads,public.chat_message_hides from anon,authenticated;
grant select on public.chat_conversations,public.chat_participants,public.chat_messages,
  public.chat_attachments,public.chat_message_reads,public.chat_message_hides to authenticated;

create or replace function public.send_direct_chat_message(p_recipient uuid,p_body text,p_nonce uuid)
returns public.chat_messages language plpgsql security definer set search_path=public,pg_temp as $$
declare v_sender uuid := auth.uid(); v_workspace uuid; v_low uuid; v_high uuid;
  v_conversation uuid; v_result public.chat_messages;
begin
  if v_sender is null then raise exception 'Sessão inválida'; end if;
  if p_recipient is null or p_recipient=v_sender or p_nonce is null or char_length(trim(coalesce(p_body,''))) not between 1 and 10000 then
    raise exception 'Mensagem ou destinatário inválido';
  end if;
  select p.workspace_id into v_workspace from public.profiles p
    join public.workspace_members w on w.workspace_id=p.workspace_id and w.user_id=p.id where p.id=v_sender;
  if v_workspace is null or not exists (select 1 from public.workspace_members w where w.workspace_id=v_workspace and w.user_id=p_recipient)
    then raise exception 'Destinatário fora do seu workspace'; end if;
  v_low:=least(v_sender,p_recipient); v_high:=greatest(v_sender,p_recipient);
  insert into public.chat_conversations(workspace_id,user_low,user_high)
    values(v_workspace,v_low,v_high) on conflict (workspace_id,user_low,user_high) do nothing returning id into v_conversation;
  if v_conversation is null then
    select id into v_conversation from public.chat_conversations where workspace_id=v_workspace and user_low=v_low and user_high=v_high;
  end if;
  insert into public.chat_participants(conversation_id,user_id) values(v_conversation,v_low),(v_conversation,v_high)
    on conflict do nothing;
  select * into v_result from public.chat_messages
    where conversation_id=v_conversation and sender_id=v_sender and client_nonce=p_nonce;
  if v_result.id is not null then return v_result; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_sender::text,0));
  if (select count(*) from public.chat_messages where sender_id=v_sender and created_at>now()-interval '1 minute') >= 30 then
    raise exception 'Limite de mensagens por minuto atingido';
  end if;
  insert into public.chat_messages(conversation_id,sender_id,body,client_nonce)
    values(v_conversation,v_sender,trim(p_body),p_nonce)
    on conflict (conversation_id,sender_id,client_nonce) do nothing returning * into v_result;
  if v_result.id is null then
    select * into v_result from public.chat_messages
      where conversation_id=v_conversation and sender_id=v_sender and client_nonce=p_nonce;
  end if;
  update public.chat_conversations set last_message_at=greatest(coalesce(last_message_at,v_result.created_at),v_result.created_at)
    where id=v_conversation;
  return v_result;
end; $$;

create or replace function public.edit_direct_chat_message(p_message uuid,p_body text)
returns public.chat_messages language plpgsql security definer set search_path=public,pg_temp as $$
declare v_message public.chat_messages;
begin
  if char_length(trim(coalesce(p_body,''))) not between 1 and 10000 then raise exception 'Mensagem inválida'; end if;
  update public.chat_messages set body=trim(p_body),edited_at=now() where id=p_message and sender_id=auth.uid()
    and deleted_at is null and public.chat_can_access(conversation_id) returning * into v_message;
  if not found then raise exception 'Mensagem indisponível'; end if;
  return v_message;
end; $$;

create or replace function public.delete_direct_chat_message(p_message uuid,p_for_everyone boolean default false)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare v_message public.chat_messages;
begin
  select * into v_message from public.chat_messages where id=p_message;
  if not found or not public.chat_can_access(v_message.conversation_id) then raise exception 'Mensagem indisponível'; end if;
  if p_for_everyone then
    if v_message.sender_id <> auth.uid() then raise exception 'Só o autor pode excluir para todos'; end if;
    update public.chat_messages set body='Mensagem excluída',deleted_at=coalesce(deleted_at,now()) where id=p_message;
  else
    insert into public.chat_message_hides(message_id,user_id) values(p_message,auth.uid()) on conflict do nothing;
  end if;
end; $$;

create or replace function public.mark_direct_chat_read(p_conversation uuid)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if not public.chat_can_access(p_conversation) then raise exception 'Conversa indisponível'; end if;
  insert into public.chat_message_reads(message_id,user_id)
    select id,auth.uid() from public.chat_messages where conversation_id=p_conversation and sender_id<>auth.uid()
    on conflict do nothing;
end; $$;

create or replace function public.direct_chat_unread_counts()
returns table(conversation_id uuid, unread_count bigint)
language sql stable security definer set search_path=public,pg_temp as $$
  select c.id, count(m.id)
  from public.chat_conversations c
  join public.chat_participants p on p.conversation_id=c.id and p.user_id=auth.uid()
  left join public.chat_messages m on m.conversation_id=c.id and m.sender_id<>auth.uid()
    and m.deleted_at is null and not exists (
      select 1 from public.chat_message_reads r where r.message_id=m.id and r.user_id=auth.uid())
    and not exists (select 1 from public.chat_message_hides h where h.message_id=m.id and h.user_id=auth.uid())
  where public.chat_can_access(c.id)
  group by c.id;
$$;

revoke all on function public.send_direct_chat_message(uuid,text,uuid),public.edit_direct_chat_message(uuid,text),
  public.delete_direct_chat_message(uuid,boolean),public.mark_direct_chat_read(uuid) from public,anon;
grant execute on function public.send_direct_chat_message(uuid,text,uuid),public.edit_direct_chat_message(uuid,text),
  public.delete_direct_chat_message(uuid,boolean),public.mark_direct_chat_read(uuid) to authenticated;
revoke all on function public.direct_chat_unread_counts() from public,anon;
grant execute on function public.direct_chat_unread_counts() to authenticated;

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='chat_messages') then
    alter publication supabase_realtime add table public.chat_messages;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='chat_message_reads') then
    alter publication supabase_realtime add table public.chat_message_reads;
  end if;
end $$;
commit;
