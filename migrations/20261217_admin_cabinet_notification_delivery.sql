-- Allow students to read only cabinet notifications explicitly published for them.
create policy "students read their published cabinet notifications"
  on public.notification_campaign_recipients for select to authenticated
  using (
    profile_id = (select auth.uid())
    and channel = 'cabinet'
    and status = 'sent'
  );
