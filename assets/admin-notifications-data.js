/* Admin notification campaign draft adapter. It never dispatches messages. */
(function (root) {
  'use strict';

  const ALLOWED_CHANNELS = new Set(['cabinet']);
  const MAX_RECIPIENTS = 500;

  function requireValue(value, label, max) {
    const clean = String(value ?? '').trim();
    if (!clean) throw new Error('Заполните тему и текст сообщения.');
    if (clean.length > max) throw new Error(`${label} must be ${max} characters or fewer.`);
    return clean;
  }

  function createRepository(client, userId) {
    if (!client?.from || !userId) throw new Error('An authenticated admin session is required.');

    async function loadAddressBook() {
      const profilesResult = await client.from('profiles')
        .select('id,full_name,role,level,format,student_status')
        .eq('role', 'student').eq('student_status', 'active').order('full_name');
      if (profilesResult.error) throw profilesResult.error;
      const profiles = (profilesResult.data || []).filter(row => row.role === 'student' && row.student_status === 'active');
      return profiles.map(row => ({
        id: row.id,
        name: String(row.full_name || '').trim() || 'Без имени',
        role: row.role,
        level: row.level || '',
        format: row.format || ''
      }));
    }

    async function listCampaigns(limit = 50) {
      const { data, error } = await client.from('notification_campaigns')
        .select('id,title,body,template_key,audience,channels,status,created_at,updated_at,created_by')
        .in('status', ['draft', 'sent']).order('updated_at', { ascending: false }).limit(limit);
      if (error) throw error;
      const campaigns = data || [];
      if (!campaigns.length) return campaigns;
      const recipientsResult = await client.from('notification_campaign_recipients')
        .select('campaign_id,profile_id,channel,status')
        .in('campaign_id', campaigns.map(campaign => campaign.id))
        .eq('channel', 'cabinet').eq('status', 'sent');
      if (recipientsResult.error) throw recipientsResult.error;
      const counts = new Map();
      (recipientsResult.data || []).forEach(row => counts.set(row.campaign_id, (counts.get(row.campaign_id) || 0) + 1));
      return campaigns.map(campaign => ({ ...campaign, recipient_count: counts.get(campaign.id) || 0 }));
    }

    async function saveDraft(input) {
      const title = requireValue(input.title, 'Title', 180);
      const body = requireValue(input.body, 'Message', 10000);
      const ids = [...new Set((Array.isArray(input.profileIds) ? input.profileIds : []).map(String))];
      if (ids.length > MAX_RECIPIENTS) throw new Error(`A draft can include at most ${MAX_RECIPIENTS} selected profiles.`);
      const channels = [...new Set((Array.isArray(input.channels) ? input.channels : []).filter(value => ALLOWED_CHANNELS.has(value)))];
      const values = {
        title,
        body,
        template_key: input.templateKey || null,
        audience: { profile_ids: ids },
        channels
      };
      if (input.id) {
        const { data, error } = await client.from('notification_campaigns').update({ ...values, updated_at: new Date().toISOString() })
          .eq('id', input.id).eq('status', 'draft').select('id,title,body,template_key,audience,channels,status,created_at,updated_at').maybeSingle();
        if (error) throw error;
        if (!data) throw new Error('This draft no longer exists or is no longer editable. Refresh the page.');
        return data;
      }
      const { data, error } = await client.from('notification_campaigns').insert(values)
        .select('id,title,body,template_key,audience,channels,status,created_at,updated_at').single();
      if (error) throw error;
      return data;
    }

    async function deleteDraft(id) {
      const { data, error } = await client.from('notification_campaigns').delete()
        .eq('id', id).eq('status', 'draft').select('id').maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('This draft no longer exists or cannot be deleted. Refresh the page.');
      return true;
    }

    async function publishDraft(id) {
      const { data, error } = await client.rpc('admin_publish_notification_campaign', { p_campaign_id: id });
      if (error) throw error;
      if (!data?.campaign_id || data.status !== 'sent') throw new Error('The cabinet notification was not published. Refresh and try again.');
      return data;
    }

    return Object.freeze({ loadAddressBook, listCampaigns, saveDraft, deleteDraft, publishDraft });
  }

  root.YORK_NOTIFICATIONS_DATA = Object.freeze({ createRepository });
})(typeof window !== 'undefined' ? window : globalThis);
