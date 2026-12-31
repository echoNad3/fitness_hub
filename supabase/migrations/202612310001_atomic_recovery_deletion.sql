begin;
-- Apply to an existing recovery_snapshots.sql installation before releasing the client.
-- Serialize account writes before any snapshot row locks, including upserts and rotation.
-- A row lock alone cannot guard a missing ID against a simultaneous offline upload.
create or replace function public.lock_recovery_account_writes()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('recovery:' || auth.uid()::text, 0));
  return null;
end;
$$;
revoke all on function public.lock_recovery_account_writes() from public, anon, authenticated;
drop trigger if exists lock_recovery_account_before_write on public.app_recovery_snapshots;
create trigger lock_recovery_account_before_write
before insert or update or delete on public.app_recovery_snapshots
for each statement execute function public.lock_recovery_account_writes();

-- Only this operation and the existing protected retention trigger may record deletions.
-- Stale clients must refresh before retrying their queued removals.
revoke delete, truncate on public.app_recovery_snapshots from public, anon, authenticated;
revoke insert, update, delete, truncate on public.app_recovery_deletions from public, anon, authenticated;
drop policy if exists "Users delete their recovery copies" on public.app_recovery_snapshots;
drop policy if exists "Users create their recovery deletions" on public.app_recovery_deletions;
drop policy if exists "Users update their recovery deletions" on public.app_recovery_deletions;

create or replace function public.delete_recovery_copy_if_unchanged(
  p_user_id uuid, p_id text, p_expected jsonb
) returns boolean language plpgsql security definer set search_path = ''
as $$
declare
  current_copy public.app_recovery_snapshots%rowtype;
begin
  if p_user_id is null or auth.uid() is distinct from p_user_id then
    raise insufficient_privilege using message = 'permission denied for this recovery account';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('recovery:' || p_user_id::text, 0));
  select * into current_copy from public.app_recovery_snapshots
    where user_id = p_user_id and id = p_id for update;

  if found then
    -- Compare the entire verified JSONB, including older copies with nullable retention.
    if p_expected is null
       or p_expected->>'id' is distinct from p_id
       or (p_expected->>'created_at')::timestamptz is distinct from current_copy.created_at
       or p_expected->>'reason' is distinct from current_copy.reason
       or p_expected->>'data_hash' is distinct from current_copy.data_hash
       or p_expected->>'retention' is distinct from current_copy.retention
       or p_expected->'data' is distinct from current_copy.data then
      return false;
    end if;
    delete from public.app_recovery_snapshots where user_id = p_user_id and id = p_id;
    if not found then return false; end if;
  elsif p_expected is not null then
    -- A repeated request can arrive after the previous commit or after automatic rotation.
    return exists (select 1 from public.app_recovery_deletions where user_id = p_user_id and id = p_id);
  end if;

  -- Explicitly removed before first upload, or just deleted above. Keep the first timestamp.
  insert into public.app_recovery_deletions (user_id, id) values (p_user_id, p_id)
    on conflict (user_id, id) do nothing;
  return true;
end;
$$;
revoke all on function public.delete_recovery_copy_if_unchanged(uuid, text, jsonb) from public, anon;
grant execute on function public.delete_recovery_copy_if_unchanged(uuid, text, jsonb) to authenticated;
commit;
