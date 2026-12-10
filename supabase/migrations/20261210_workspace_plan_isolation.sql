-- O plano pertence ao workspace ativo. Alterar o perfil não deve alterar
-- outros workspaces do mesmo proprietário.
begin;
drop trigger if exists sync_owner_workspace_plan on public.profiles;
drop function if exists public.sync_owner_workspace_plan();
commit;
