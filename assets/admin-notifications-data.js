/* Admin notification drafts and explicit publication. */
(function (root) {
  'use strict';

  const ALLOWED_CHANNELS = new Set(['cabinet', 'telegram']);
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
      const counts = new Map();
      const published = campaigns.filter(campaign => campaign.status === 'sent').map(campaign => campaign.id);
      if (published.length) {
        const pageSize = 500;
        for (let offset = 0; ; offset += pageSize) {
          const { data: recipients, error: recipientError } = await client.from('notification_campaign_recipients')
            .select('campaign_id,channel,status').in('campaign_id', published)
            .order('id').range(offset, offset + pageSize - 1);
          if (recipientError) throw recipientError;
          for (const row of recipients || []) {
            if (!counts.has(row.campaign_id)) counts.set(row.campaign_id, { cabinet: 0, telegram: 0 });
            if (row.channel === 'cabinet' && row.status === 'sent') counts.get(row.campaign_id).cabinet++;
            if (row.channel === 'telegram') counts.get(row.campaign_id).telegram++;
          }
          if ((recipients || []).length < pageSize) break;
        }
      }
      return campaigns.map(campaign => {
        const totals = counts.get(campaign.id);
        return { ...campaign, cabinet_count: totals?.cabinet || 0, telegram_count: totals?.telegram || 0 };
      });
    }

    async function loadTelegramAudience() {
      const { data, error } = await client.rpc('admin_notification_telegram_audience');
      if (error) {
        if (['PGRST202', '42883'].includes(error.code)) return { available: false, profileIds: [] };
        throw error;
      }
      return { available: data?.available === true, profileIds: Array.isArray(data?.profile_ids) ? data.profile_ids : [] };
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
      if (!data?.campaign_id || data.status !== 'sent') throw new Error('Рассылка не опубликована. Обновите страницу и попробуйте ещё раз.');
      return data;
    }

    return Object.freeze({ loadAddressBook, loadTelegramAudience, listCampaigns, saveDraft, deleteDraft, publishDraft });
  }

  root.YORK_NOTIFICATIONS_DATA = Object.freeze({ createRepository });
})(typeof window !== 'undefined' ? window : globalThis);
